/** A session file opened for an edit: the outline, the form of what is
 * selected, and the changes, over the session the edit makes (asked of
 * the bridge as typing settles). The repository's session files list. */

import { Alert, Badge, Button, Center, Code, Grid, Group, Loader, ScrollArea, SegmentedControl, Stack, Text, Title } from "@mantine/core";
import { IconSitemap } from "@tabler/icons-react";
import { lazy, Suspense, useMemo, useState } from "react";

import { useDomain, useDomainPost } from "../../api/hooks";
import type { Model } from "../../api/models";
import { useDebounced } from "../../ui/debounce";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { AnchorLink, BackLink, ButtonLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { PinFile, pinnedFirst, usePinnedFiles } from "./pinnedFiles";
import { PinnedFirst } from "../../ui/recent";
import { AddComponent } from "./AddComponent";
import { useCatalog } from "./catalog";
import { Changes } from "./Changes";
import { HistoryButton } from "./ConfigHistory";
import { Form } from "./Form";
import { Outline } from "./Outline";
import { addressOf, nodeAt, type Override, type Path, withOverride, withoutOverride } from "./session";
import { sessionPage } from "../home/pages";

// CodeMirror, only once the YAML view is opened.
const YamlView = lazy(() => import("./YamlView"));

/** How long typing settles before the session is resolved again. */
export const RESOLVE_AFTER_MS = 250;

type ConfigView = Model<"ConfigView">;

function Editor({
  view,
  overrides,
  setOverrides,
  onReload,
}: {
  view: ConfigView;
  overrides: Override[];
  setOverrides: (change: (current: Override[]) => Override[]) => void;
  onReload: () => void;
}) {
  const [selected, setSelected] = useState<Path>([]);
  const [shown, setShown] = useState<"form" | "yaml">("form");
  const edit = useMemo(
    () => ({ base_file: view.path, sources: view.sources.map(({ path, sha256 }) => ({ path, sha256 })), overrides }),
    [view, overrides],
  );
  const settled = useDebounced(edit, RESOLVE_AFTER_MS);
  // The base as read until the edit has an override, and once it has none.
  const editing = overrides.length > 0 && settled.overrides.length > 0;
  const resolved = useDomainPost("/api/v1/configs/resolve", editing ? settled : null);
  const current = editing && resolved.data ? resolved.data : { ...view, conflict: false };
  const refused = editing ? resolved.error : null;
  const problems = current.problems;
  const located = [...problems, ...(refused?.problems ?? [])];
  const { catalog, error: catalogError } = useCatalog(view.session);
  const select = (path: Path) => {
    // A problem's place may be a scalar: open the mapping that holds it.
    const node = nodeAt(current.session, path);
    setSelected(node && node.kind !== "scalar" ? path : path.slice(0, -1));
  };
  // The selected component, when a shared file gives it: not changed in this file on top of that.
  const sharedHere = current.components.find((item) => current.shared?.[item.instance]?.length
    && item.path.every((segment, index) => String(selected[index]) === segment));
  const onOverride = (override: Override) => setOverrides((items) => withOverride(items, override));
  const onReset = (address: string) => setOverrides((items) => withoutOverride(items, address));
  return (
    <Stack>
      <BackLink {...sessionPage(view.path)} parentNamed>Back to session</BackLink>
      <Group justify="space-between">
        <Group gap="xs">
          <Title order={3} ff="monospace">
            {view.path}
          </Title>
          {view.sources.length > 1 && (
            <Badge variant="light" color="grape" tt="none">
              {view.sources.length - 1} include{view.sources.length === 2 ? "" : "s"}
            </Badge>
          )}
        </Group>
        <Group gap="sm">
          <HistoryButton kind="session-configs" file={view.path} onRestored={onReload}
            disabled={overrides.length ? "Save or discard the changes first" : null} />
          <ButtonLink {...sessionPage(view.path)} size="xs" variant="light" leftSection={<IconSitemap size={16} />}>
            Open canvas
          </ButtonLink>
          <AnchorLink to="/configs" size="sm">
            all session files
          </AnchorLink>
        </Group>
      </Group>
      {current.conflict && (
        <Alert color="orange" title="The base changed since it was opened">
          <Group justify="space-between">
            <Text size="sm">The edit applies to what was read: read the files again; the overrides are kept.</Text>
            <Button size="xs" variant="light" onClick={onReload}>
              Read again
            </Button>
          </Group>
        </Alert>
      )}
      {catalogError && (
        <Text size="xs" c="yellow">
          no component schemas ({catalogError.message}): each value is edited as it is written
        </Text>
      )}
      <Grid gap="md">
        <Grid.Col span={{ base: 12, md: 3 }}>
          <Group mb="xs">
            <AddComponent
              catalog={[...catalog.components.values()]}
              unavailable={catalog.unavailable}
              elsewhere={catalog.elsewhere}
              components={current.components}
              session={current.session}
              onAdd={(path) => {
                onOverride({ path: addressOf(path), value_yaml: "{}" });
                setSelected(path);
                setShown("form");
              }}
            />
          </Group>
          <ScrollArea.Autosize mah="calc(100vh - 200px)">
            <Outline
              session={current.session}
              base={view.path}
              components={current.components}
              problems={located}
              selected={selected}
              onSelect={setSelected}
            />
          </ScrollArea.Autosize>
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 5 }}>
          <SegmentedControl
            size="xs"
            mb="xs"
            aria-label="Edit as"
            data={[
              { value: "form", label: "Fields" },
              { value: "yaml", label: "YAML" },
            ]}
            value={shown}
            onChange={(value) => setShown(value as "form" | "yaml")}
          />
          {shown === "yaml" ? (
            <Suspense
              fallback={
                <Center p="md">
                  <Loader size="sm" />
                </Center>
              }
            >
              <YamlView session={current.session} edit={edit} onApply={(next) => setOverrides(() => next)} />
            </Suspense>
          ) : (
          <ScrollArea.Autosize mah="calc(100vh - 200px)">
            {sharedHere && (
              <Alert color="gray" mb="xs" p="xs" title="Shared: read-only here">
                <Stack gap="xs" align="flex-start">
                  <Text size="sm">
                    <Code>{current.shared[sharedHere.instance]!.join(", ")}</Code> gives {sharedHere.instance}. The canvas edits the shared file, or
                    copies the component into this session.
                  </Text>
                  <ButtonLink {...sessionPage(view.path)} search={{ focus: sharedHere.instance }} size="xs" variant="light">
                    Open {sharedHere.instance} on the canvas
                  </ButtonLink>
                </Stack>
              </Alert>
            )}
            <fieldset disabled={sharedHere !== undefined} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <Form
              session={current.session}
              base={view.session}
              baseFile={view.path}
              components={current.components}
              catalog={catalog}
              problems={located}
              overrides={overrides}
              selected={selected}
              onSelect={setSelected}
              onOverride={onOverride}
              onReset={onReset}
            />
            </fieldset>
          </ScrollArea.Autosize>
          )}
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 4 }}>
          <Changes
            edit={edit}
            baseFile={view.path}
            baseSha256={view.sha256}
            onSaved={(saved) => {
              // Saved into the file itself: it now holds the edit, so read it again.
              if (saved.path !== view.path) return;
              setOverrides(() => []);
              onReload();
            }}
            overrides={overrides}
            problems={problems}
            refused={refused}
            onReset={onReset}
            onSelect={select}
          />
        </Grid.Col>
      </Grid>
    </Stack>
  );
}

export function EditorPage({ file }: { file: string }) {
  const view = useDomain("/api/v1/configs/{path}", { params: { path: { path: file } } }, { refetchOnWindowFocus: false });
  // Kept above the file as read: reading it again keeps the edit.
  const [overrides, setOverrides] = useState<Override[]>([]);
  return (
    <Loading query={view}>
      {(data) => <Editor view={data} overrides={overrides} setOverrides={setOverrides} onReload={() => void view.refetch()} />}
    </Loading>
  );
}

export function ConfigsPage() {
  const files = useDomain("/api/v1/configs", {});
  const pins = usePinnedFiles();
  return (
    <Stack>
      <Title order={3}>Session files</Title>
      <Text size="sm" c="dimmed">
        The repository's session files: open one to edit it, check it as launch would, launch it, or save it as a new
        file.
      </Text>
      {files.error ? (
        <ErrorPanel error={files.error} />
      ) : (
        <Stack gap={4} aria-label="Session files">
          {files.data?.length === 0 && (
            <Text size="sm" c="dimmed">
              no session files in the repository
            </Text>
          )}
          <PinnedFirst items={pinnedFirst(files.data ?? [], (file) => file.path, pins.isPinned)}
            pinned={(files.data ?? []).filter((file) => pins.isPinned(file.path)).length}>{(file) => (
            <Group key={file.path} gap="xs">
              <PinFile path={file.path} pins={pins} />
              <AnchorLink to="/configs/$" params={{ _splat: file.path }} ff="monospace" size="sm">
                {file.path}
              </AnchorLink>
              {file.problem && (
                <Text size="xs" c="red">
                  {file.problem}
                </Text>
              )}
            </Group>
          )}</PinnedFirst>
          {pins.error && <Text size="xs" c="red">This browser could not save the pinned files.</Text>}
        </Stack>
      )}
    </Stack>
  );
}
