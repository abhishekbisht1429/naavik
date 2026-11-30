/** A session, opened: its canvas (what runs, in what order, and from
 * which files), a component's dialog to change it (a shared value for
 * this session only, or for every session sharing it), and the Changes
 * window to review the edit, see each affected session's check, and save
 * it -- every file it writes at once, or none. */

import { Alert, Badge, Button, Center, Code, Group, List, Loader, Modal, Radio, Stack, Switch, Text, Title } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useCallback, useMemo, useState } from "react";

import { useDomain, useDomainChange, useDomainPost } from "../../api/hooks";
import type { Model } from "../../api/models";
import { CHANGES } from "../../app/windows";
import { useDebounced } from "../../ui/debounce";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { AnchorLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { useToolWindowContent } from "../../ui/ToolWindowFrame";
import { useCatalog } from "../configs/catalog";
import { Form } from "../configs/Form";
import { addressOf, changeText, type Override, type Path, withOverride, withoutOverride } from "../configs/session";
import { useUnsavedChanges } from "../../ui/unsaved";
import { OperationAction } from "../operations/OperationAction";
import { type CanvasNode, canvasLayout, GROUP_TITLES, sessionsSharing } from "./canvas";

const SessionCanvas = lazy(() => import("./SessionCanvas"));

/** How long typing settles before the edit is planned (and checked) again. */
export const PLAN_AFTER_MS = 400;

type ConfigView = Model<"ConfigView">;
export type Scope = "this_session" | "shared";

function under(address: string, entry: string): boolean {
  return address === entry || address.startsWith(`${entry}.`) || address.startsWith(`${entry}[`);
}

/** The scope a change has: its component's choice (this session, unless asked). */
export function scopeOf(scopes: Record<string, Scope>, address: string): Scope {
  const entry = Object.keys(scopes)
    .filter((each) => under(address, each))
    .sort((a, b) => b.length - a.length)[0];
  return entry === undefined ? "this_session" : scopes[entry]!;
}

function ComponentDialog({
  node,
  view,
  current,
  files,
  catalog,
  overrides,
  scopes,
  problems,
  onOverride,
  onReset,
  onScope,
  onClose,
}: {
  node: CanvasNode;
  view: ConfigView;
  current: Pick<ConfigView, "session" | "components">;
  files: Model<"ConfigFileGraphView"> | undefined;
  catalog: ReturnType<typeof useCatalog>["catalog"];
  overrides: Override[];
  scopes: Record<string, Scope>;
  problems: Model<"ErrorProblem">[];
  onOverride: (override: Override) => void;
  onReset: (address: string) => void;
  onScope: (entry: string, scope: Scope) => void;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<Path>(node.entry ?? []);
  const entry = node.entry ? addressOf(node.entry) : null;
  const sharing = node.origin && files ? sessionsSharing(files, node.origin, view.path) : [];
  return (
    <Modal opened onClose={onClose} size="xl" overlayProps={{ blur: 3 }} title={<Title order={4}>{node.label}</Title>}>
      <Stack>
        <Group gap="xs">
          {node.group && (
            <Badge variant="light" tt="none">
              {GROUP_TITLES[node.group]}
            </Badge>
          )}
          {node.component && (
            <Text size="xs" c="dimmed" ff="monospace">
              {node.component}
            </Text>
          )}
          {node.origin && (
            <Text size="xs" c="dimmed">
              from {node.origin}
            </Text>
          )}
        </Group>
        {node.keysUnknown && (
          <Text size="xs" c="dimmed">
            What it reads and writes is known only once it is built: {node.keysUnknown}
          </Text>
        )}
        {node.group === "shared" && entry && (
          <Radio.Group
            label="A change here applies to"
            value={scopes[entry] ?? "this_session"}
            onChange={(value) => onScope(entry, value as Scope)}
          >
            <Stack gap={4} mt={4}>
              <Radio value="this_session" label="This session only" />
              <Radio value="shared" label={`All ${sharing.length + 1} sessions sharing ${node.origin}`} />
              {(scopes[entry] ?? "this_session") === "shared" && sharing.length > 0 && (
                <Text size="xs" c="dimmed" ff="monospace" pl="lg">
                  {sharing.join(", ")}
                </Text>
              )}
            </Stack>
          </Radio.Group>
        )}
        {node.entry === undefined ? (
          <Text size="sm" c="dimmed">
            A framework default: activated by what the session has, not written in it.
          </Text>
        ) : (
          <Form
            session={current.session}
            base={view.session}
            baseFile={view.path}
            components={current.components}
            catalog={catalog}
            problems={problems}
            overrides={overrides}
            selected={selected}
            onSelect={setSelected}
            onOverride={onOverride}
            onReset={onReset}
          />
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Done
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function Review({
  overrides,
  scopes,
  plan,
  waiting,
  refused,
  saving,
  saveError,
  onSave,
  onDiscard,
  onReset,
}: {
  overrides: Override[];
  scopes: Record<string, Scope>;
  plan: Model<"SessionEditPlanView"> | undefined;
  waiting: boolean;
  refused: { message: string } | null;
  saving: boolean;
  saveError: Parameters<typeof ErrorPanel>[0]["error"] | null;
  onSave: () => void;
  onDiscard: () => void;
  onReset: (address: string) => void;
}) {
  const [source, setSource] = useState(false);
  return (
    <Stack gap="sm">
      <List size="sm" spacing={6} aria-label="The changes">
        {overrides.map((override, index) => {
          const placed = plan?.placed.find((item) => item.change === index);
          const shared = scopeOf(scopes, override.path) === "shared";
          return (
            <List.Item key={override.path}>
              <Group gap={6} wrap="nowrap" justify="space-between">
                <Text size="sm">
                  <Code>{override.path}</Code> {changeText(override)}
                  <Text span size="xs" c="dimmed">
                    {" "}
                    · {shared ? `${(placed?.shared_with.length ?? 0) + 1} sessions` : "this session"}
                  </Text>
                </Text>
                <Button size="compact-xs" variant="subtle" onClick={() => onReset(override.path)} aria-label={`Undo ${override.path}`}>
                  undo
                </Button>
              </Group>
            </List.Item>
          );
        })}
      </List>
      {refused && (
        <Alert color="red" title="This edit cannot be saved">
          {refused.message}
        </Alert>
      )}
      {waiting && (
        <Group gap="xs">
          <Loader size="xs" />
          <Text size="xs" c="dimmed">
            checking every session it reaches
          </Text>
        </Group>
      )}
      {plan && !waiting && (
        <Stack gap={4} aria-label="Checks">
          {plan.problems.map((problem, index) => (
            <Text key={index} size="sm" c="red">
              {problem.message}
            </Text>
          ))}
          {plan.checks.map((check) => (
            <Text key={check.session} size="sm" c={check.problems.length ? "red" : "teal"}>
              {check.session}: {check.problems.length ? check.problems.join("; ") : "checks"}
            </Text>
          ))}
        </Stack>
      )}
      {saveError && <ErrorPanel error={saveError} title="Nothing was saved" />}
      <Group justify="space-between">
        <Switch size="xs" label="Show source" checked={source} onChange={(event) => setSource(event.currentTarget.checked)} />
        <Group gap="xs">
          <Button size="xs" variant="default" onClick={onDiscard}>
            Discard
          </Button>
          <Button size="xs" onClick={onSave} loading={saving} disabled={waiting || !plan?.saveable}>
            Save
          </Button>
        </Group>
      </Group>
      {source &&
        plan?.would_write.map((file) => (
          <Stack key={file.path} gap={2}>
            <Text size="xs" ff="monospace" c="dimmed">
              {file.path}
            </Text>
            <Code block>{file.text}</Code>
          </Stack>
        ))}
    </Stack>
  );
}

function Session({ view, onSaved }: { view: ConfigView; onSaved: () => void }) {
  const [overrides, setOverrides] = useState<Override[]>([]);
  const [scopes, setScopes] = useState<Record<string, Scope>>({});
  const [open, setOpen] = useState<CanvasNode | null>(null);
  const graph = useDomain("/api/v1/sessions/{path}/execution-graph", { params: { path: { path: view.path } } });
  const files = useDomain("/api/v1/config-graph", {});
  const { catalog } = useCatalog(view.session);
  const queries = useQueryClient();

  const sources = useMemo(() => view.sources.map(({ path, sha256 }) => ({ path, sha256 })), [view]);
  const edit = useMemo(() => ({ base_file: view.path, sources, overrides }), [view, sources, overrides]);
  const request = useMemo(
    () => ({
      session_file: view.path,
      sources,
      changes: overrides.map((override) => ({ override, scope: scopeOf(scopes, override.path) })),
    }),
    [view, sources, overrides, scopes],
  );
  const settledEdit = useDebounced(edit, PLAN_AFTER_MS);
  const settledRequest = useDebounced(request, PLAN_AFTER_MS);
  const editing = overrides.length > 0 && settledEdit.overrides.length > 0;
  const resolved = useDomainPost("/api/v1/configs/resolve", editing ? settledEdit : null);
  const planned = useDomainPost("/api/v1/session-edits/plan", settledRequest.changes.length > 0 ? settledRequest : null);
  const save = useDomainChange("/api/v1/session-edits");
  const current = editing && resolved.data ? resolved.data : view;

  const onOverride = useCallback((override: Override) => setOverrides((items) => withOverride(items, override)), []);
  const onReset = useCallback((address: string) => setOverrides((items) => withoutOverride(items, address)), []);
  const discard = () => {
    setOverrides([]);
    setScopes({});
  };
  const onSave = () =>
    save.mutate(request, {
      onSuccess: () => {
        discard();
        void queries.invalidateQueries({ queryKey: ["/api/v1/config-graph"] });
        void queries.invalidateQueries({ queryKey: ["/api/v1/sessions/{path}/execution-graph"] });
        onSaved();
      },
    });

  const layout = useMemo(
    () =>
      graph.data
        ? canvasLayout({
            graph: graph.data,
            base: view.session,
            sessionFile: view.path,
            components: view.components,
            files: files.data,
            changed: overrides.map((override) => override.path),
          })
        : null,
    [graph.data, view, files.data, overrides],
  );
  const waiting = request !== settledRequest || planned.isFetching;
  useToolWindowContent(
    CHANGES,
    overrides.length === 0 ? undefined : (
      <Review
        overrides={overrides}
        scopes={scopes}
        plan={planned.error ? undefined : planned.data}
        waiting={waiting}
        refused={planned.error}
        saving={save.isPending}
        saveError={save.error}
        onSave={onSave}
        onDiscard={discard}
        onReset={onReset}
      />
    ),
  );
  const problems = [...(planned.data?.problems ?? []), ...(planned.error?.problems ?? [])];
  // An edit not saved yet: leaving the page, or closing its tab, asks first.
  const leaving = useUnsavedChanges(overrides.length > 0);

  // One thin bar: which session, launching it, and where else it opens.
  const bar = (
    <>
      <Title order={5} style={{ whiteSpace: "nowrap" }}>
        {view.path.replace(/^.*\//, "").replace(/\.ya?ml$/, "")}
      </Title>
      <Text size="xs" c="dimmed" ff="monospace" truncate>
        {view.path}
      </Text>
      {graph.data && (
        <Badge size="sm" variant="light" tt="none">
          {graph.data.session_type}
        </Badge>
      )}
      <OperationAction kind="launch" request={{ edit }} label="Launch" variant="filled" size="compact-xs"
        disabled={problems.length > 0 || Boolean(graph.error)} />
      <AnchorLink to="/mission-files/new" search={{ from: view.path }} size="xs" style={{ whiteSpace: "nowrap" }}>
        New mission from it
      </AnchorLink>
      <AnchorLink to="/configs/$" params={{ _splat: view.path }} size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>
        Edit as fields
      </AnchorLink>
    </>
  );

  return (
    <Stack h="100%" gap={4}>
      {leaving}
      {graph.error ? (
        <>
          <Group gap="sm">{bar}</Group>
          <ErrorPanel error={graph.error} title="What this session runs cannot be worked out" />
        </>
      ) : layout === null ? (
        <Center p="xl">
          <Loader size="sm" />
        </Center>
      ) : (
        <Suspense
          fallback={
            <Center p="xl">
              <Loader size="sm" />
            </Center>
          }
        >
          <SessionCanvas session={view.path} nodes={layout.nodes} edges={layout.edges} onOpen={setOpen} bar={bar} />
        </Suspense>
      )}
      {open && (
        <ComponentDialog
          node={open}
          view={view}
          current={current}
          files={files.data}
          catalog={catalog}
          overrides={overrides}
          scopes={scopes}
          problems={problems}
          onOverride={onOverride}
          onReset={onReset}
          onScope={(entry, scope) => setScopes((items) => ({ ...items, [entry]: scope }))}
          onClose={() => setOpen(null)}
        />
      )}
    </Stack>
  );
}

export function SessionPage({ file }: { file: string }) {
  const view = useDomain("/api/v1/configs/{path}", { params: { path: { path: file } } }, { refetchOnWindowFocus: false });
  return <Loading query={view}>{(data) => <Session view={data} onSaved={() => void view.refetch()} />}</Loading>;
}
