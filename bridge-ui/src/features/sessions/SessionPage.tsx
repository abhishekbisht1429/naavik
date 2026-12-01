/** A session, opened: its canvas (what runs, in what order, and from
 * which files), a component's dialog to change it (a shared value for
 * this session only, or for every session sharing it; its entry shared in
 * the campaign or across campaigns, or a shared one kept in this session
 * alone), and the Changes
 * window to review the edit, see each affected session's check, and save
 * it -- every file it writes at once, or none. */

import { ActionIcon, Alert, Badge, Button, Center, Code, Group, List, Loader, Modal, Radio, Stack, Switch, Text, Title, Tooltip } from "@mantine/core";
import { IconForms, IconPencil, IconRocket } from "@tabler/icons-react";
import { useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useCallback, useMemo, useState } from "react";

import { useDomain, useDomainChange, useDomainPost } from "../../api/hooks";
import type { Model } from "../../api/models";
import { CHANGES } from "../../app/windows";
import { useDebounced } from "../../ui/debounce";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { ActionIconLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { useToolWindowContent } from "../../ui/ToolWindowFrame";
import { AddComponent } from "../configs/AddComponent";
import { useCatalog } from "../configs/catalog";
import { Form } from "../configs/Form";
import { addressOf, changeText, type Override, type Path, withOverride, withoutOverride } from "../configs/session";
import { useUnsavedChanges } from "../../ui/unsaved";
import { OperationAction } from "../operations/OperationAction";
import { type CanvasNode, canvasLayout, GROUP_TITLES, sessionsSharing } from "./canvas";
import { connectionOf, type EditAction, entryRemoved, roleBindingOf, roleSlots, roleUnbound } from "./editing";
import { FILE_QUERIES } from "./SessionList";

const SessionCanvas = lazy(() => import("./SessionCanvas"));

/** How long typing settles before the edit is planned (and checked) again. */
export const PLAN_AFTER_MS = 400;

type ConfigView = Model<"ConfigView">;
export type Scope = "this_session" | "shared";
/** A component's entry moved: into a shared fragment, or back into the session's own file. */
export type Move = Model<"ShareComponentView"> | Model<"KeepInThisSessionView">;

/** What `move` does, in words. */
export function moveText(move: Move): string {
  if (move.kind === "keep_in_this_session") return "kept in this session alone";
  return move.level === "campaign" ? "shared in its campaign" : "shared across campaigns";
}

/** A component's entry: shared from this session's file, or kept here when it is shared. */
function Sharing({ group, entry, move, onMove, onUndo }: {
  group: CanvasNode["group"];
  entry: string;
  move: Move | undefined;
  onMove: (move: Move) => void;
  onUndo: () => void;
}) {
  if (move)
    return (
      <Group gap="xs">
        <Text size="sm">
          <Code>{entry}</Code> {moveText(move)} when saved
        </Text>
        <Button size="compact-xs" variant="subtle" onClick={onUndo}>
          undo
        </Button>
      </Group>
    );
  if (group === "own")
    return (
      <Group gap="xs">
        <Button size="compact-xs" variant="light" onClick={() => onMove({ kind: "share_component", entry, level: "campaign" })}>
          Share in campaign
        </Button>
        <Button size="compact-xs" variant="light" onClick={() => onMove({ kind: "share_component", entry, level: "repository" })}>
          Share across campaigns
        </Button>
      </Group>
    );
  if (group === "shared")
    return (
      <Group gap="xs">
        <Button size="compact-xs" variant="light" onClick={() => onMove({ kind: "keep_in_this_session", entry })}>
          Keep in this session
        </Button>
      </Group>
    );
  return null;
}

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
  moves,
  onOverride,
  onReset,
  onScope,
  onMove,
  onUndoMove,
  onRemove,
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
  moves: Move[];
  onOverride: (override: Override) => void;
  onReset: (address: string) => void;
  onScope: (entry: string, scope: Scope) => void;
  onMove: (move: Move) => void;
  onUndoMove: (entry: string) => void;
  /** Edit mode: take the component's entry out of the session. */
  onRemove?: () => void;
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
        {entry && (
          <Sharing group={node.group} entry={entry} move={moves.find((move) => move.entry === entry)}
            onMove={onMove} onUndo={() => onUndoMove(entry)} />
        )}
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
        <Group justify={onRemove ? "space-between" : "flex-end"}>
          {onRemove && (
            <Button variant="light" color="red" onClick={onRemove}>
              Remove from the session
            </Button>
          )}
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
  moves,
  scopes,
  plan,
  waiting,
  refused,
  saving,
  saveError,
  onSave,
  onDiscard,
  onReset,
  onUndoMove,
}: {
  overrides: Override[];
  moves: Move[];
  scopes: Record<string, Scope>;
  plan: Model<"SessionEditPlanView"> | undefined;
  waiting: boolean;
  refused: { message: string } | null;
  saving: boolean;
  saveError: Parameters<typeof ErrorPanel>[0]["error"] | null;
  onSave: () => void;
  onDiscard: () => void;
  onReset: (address: string) => void;
  onUndoMove: (entry: string) => void;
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
        {moves.map((move) => (
          <List.Item key={`move ${move.entry}`}>
            <Group gap={6} wrap="nowrap" justify="space-between">
              <Text size="sm">
                <Code>{move.entry}</Code> {moveText(move)}
              </Text>
              <Button size="compact-xs" variant="subtle" onClick={() => onUndoMove(move.entry)} aria-label={`Undo moving ${move.entry}`}>
                undo
              </Button>
            </Group>
          </List.Item>
        ))}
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
  const [moves, setMoves] = useState<Move[]>([]);
  // Edit mode: components added, wired, removed, roles bound, on the canvas.
  const [editMode, setEditMode] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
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
      // The overrides first: a placed change's index is its override's.
      changes: [...overrides.map((override) => ({ override, scope: scopeOf(scopes, override.path) })), ...moves],
    }),
    [view, sources, overrides, scopes, moves],
  );
  const settledEdit = useDebounced(edit, PLAN_AFTER_MS);
  const settledRequest = useDebounced(request, PLAN_AFTER_MS);
  const editing = overrides.length > 0 && settledEdit.overrides.length > 0;
  const resolved = useDomainPost("/api/v1/configs/resolve", editing ? settledEdit : null);
  const planned = useDomainPost("/api/v1/session-edits/plan", settledRequest.changes.length > 0 ? settledRequest : null);
  const save = useDomainChange("/api/v1/session-edits");
  const current = editing && resolved.data ? resolved.data : view;
  // The graph of the session the edit makes (the saved one's while the edit does not apply).
  const edited = useDomainPost("/api/v1/session-edits/execution-graph", editing ? settledEdit : null);
  const drawnGraph = editing && edited.data && resolved.data ? edited.data : graph.data;
  const drawnFrom = drawnGraph === graph.data ? view : current;

  const onOverride = useCallback((override: Override) => setOverrides((items) => withOverride(items, override)), []);
  const onReset = useCallback((address: string) => setOverrides((items) => withoutOverride(items, address)), []);
  const onMove = useCallback((move: Move) => setMoves((items) => [...items.filter((item) => item.entry !== move.entry), move]), []);
  const apply = (action: EditAction) => {
    if ("override" in action) onOverride(action.override);
    else if ("reset" in action) onReset(action.reset);
    else setRefusal(action.refused);
  };
  const onUndoMove = useCallback((entry: string) => setMoves((items) => items.filter((item) => item.entry !== entry)), []);
  const pending = overrides.length + moves.length;
  const discard = () => {
    setOverrides([]);
    setScopes({});
    setMoves([]);
  };
  const onSave = () =>
    save.mutate(request, {
      onSuccess: () => {
        discard();
        for (const key of FILE_QUERIES) void queries.invalidateQueries({ queryKey: [key] });
        void queries.invalidateQueries({ queryKey: ["/api/v1/sessions/{path}/execution-graph"] });
        onSaved();
      },
    });

  const layout = useMemo(
    () =>
      drawnGraph
        ? canvasLayout({
            graph: drawnGraph,
            base: drawnFrom.session,
            sessionFile: view.path,
            components: drawnFrom.components,
            files: files.data,
            changed: overrides.map((override) => override.path),
          })
        : null,
    [drawnGraph, drawnFrom, view.path, files.data, overrides],
  );
  const waiting = request !== settledRequest || planned.isFetching;
  useToolWindowContent(
    CHANGES,
    pending === 0 ? undefined : (
      <Review
        overrides={overrides}
        moves={moves}
        scopes={scopes}
        plan={planned.error ? undefined : planned.data}
        waiting={waiting}
        refused={planned.error}
        saving={save.isPending}
        saveError={save.error}
        onSave={onSave}
        onDiscard={discard}
        onReset={onReset}
        onUndoMove={onUndoMove}
      />
    ),
  );
  const problems = [...(planned.data?.problems ?? []), ...(planned.error?.problems ?? [])];
  // An edit not saved yet: leaving the page, or closing its tab, asks first.
  const leaving = useUnsavedChanges(pending > 0);

  // One thin bar: which session, launching it, and (icons, named on hover) where else it opens.
  const bar = (
    <>
      <Title order={5} style={{ whiteSpace: "nowrap" }}>
        {view.path.replace(/^.*\//, "").replace(/\.ya?ml$/, "")}
      </Title>
      <Tooltip label={view.path} openDelay={300}>
        <Text size="xs" c="dimmed" ff="monospace" truncate style={{ minWidth: 40 }}>
          {view.path}
        </Text>
      </Tooltip>
      {graph.data && (
        <Badge size="sm" variant="light" tt="none">
          {graph.data.session_type}
        </Badge>
      )}
      <OperationAction kind="launch" request={{ edit }} label="Launch" variant="filled" size="compact-xs"
        disabled={problems.length > 0 || Boolean(graph.error)} />
      <Tooltip label={editMode ? "Stop editing the canvas" : "Edit the canvas: add, wire and remove components"}>
        <ActionIcon size="sm" variant={editMode ? "filled" : "subtle"} aria-label="Edit the canvas" aria-pressed={editMode}
          onClick={() => setEditMode((on) => !on)}>
          <IconPencil size={16} />
        </ActionIcon>
      </Tooltip>
      {editMode && (
        <AddComponent catalog={[...catalog.components.values()]} components={current.components} session={current.session}
          onAdd={(path) => onOverride({ path: addressOf(path), value_yaml: "{}" })} />
      )}
      <Tooltip label="New mission from it">
        <ActionIconLink to="/mission-files/new" search={{ from: view.path }} variant="subtle" size="sm" aria-label="New mission from it">
          <IconRocket size={16} />
        </ActionIconLink>
      </Tooltip>
      <Tooltip label="Edit as fields">
        <ActionIconLink to="/configs/$" params={{ _splat: view.path }} variant="subtle" size="sm" aria-label="Edit as fields">
          <IconForms size={16} />
        </ActionIconLink>
      </Tooltip>
    </>
  );

  return (
    <Stack h="100%" gap={4}>
      {leaving}
      {refusal && (
        <Alert color="yellow" withCloseButton onClose={() => setRefusal(null)} title="Not wired" py={6}>
          {refusal}
        </Alert>
      )}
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
          <SessionCanvas session={view.path} nodes={layout.nodes} edges={layout.edges} onOpen={setOpen} bar={bar}
            editing={editMode}
            onConnect={(source, target) => apply(connectionOf(current.components, catalog, source, target))}
            roles={roleSlots(current.session, catalog)}
            onBindRole={(role, target) => apply(roleBindingOf(current.components, catalog, role, target))}
            onUnbindRole={(role) => apply(roleUnbound(view.session, role))} />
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
          moves={moves}
          onOverride={onOverride}
          onReset={onReset}
          onMove={onMove}
          onUndoMove={onUndoMove}
          onRemove={editMode && open.entry && open.group !== "defaults" ? () => {
            apply(entryRemoved(view.session, open.entry!));
            setOpen(null);
          } : undefined}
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
