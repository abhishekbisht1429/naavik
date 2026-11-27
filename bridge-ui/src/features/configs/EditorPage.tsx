/** A session file opened for an edit: the outline, the form of what is
 * selected, and the changes, over the session the edit makes (asked of
 * the bridge as typing settles). The repository's session files list. */

import { Alert, Badge, Button, Grid, Group, ScrollArea, Stack, Text, Title } from "@mantine/core";
import { useMemo, useState } from "react";

import { useDomain, useDomainPost } from "../../api/hooks";
import type { Model } from "../../api/models";
import { useDebounced } from "../../ui/debounce";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { AnchorLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { Changes } from "./Changes";
import { Form } from "./Form";
import { Outline } from "./Outline";
import { nodeAt, type Override, type Path, type Schema, withOverride, withoutOverride } from "./session";

/** How long typing settles before the session is resolved again. */
export const RESOLVE_AFTER_MS = 250;

type ConfigView = Model<"ConfigView">;

function scalarText(view: ConfigView, path: Path): string | undefined {
  const node = nodeAt(view.session, path);
  return node?.kind === "scalar" && node.tag === "str" ? node.text : undefined;
}

/** The config schema of each component the repository's code registers. */
function useSchemas(view: ConfigView) {
  const sessionType = scalarText(view, ["session_type"]);
  const components = useDomain(
    "/api/v1/catalog/components",
    {
      params: {
        query: {
          components_package: scalarText(view, ["session_config", "components_package"]) ?? null,
          ...(sessionType === "training" || sessionType === "analysis" ? { session_type: sessionType } : {}),
        },
      },
    },
    { staleTime: 60_000 },
  );
  const schemas = useMemo(
    () => new Map((components.data ?? []).map((component) => [component.name, component.config_schema as Schema])),
    [components.data],
  );
  return { schemas, error: components.error };
}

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
  const { schemas, error: catalogError } = useSchemas(view);
  const select = (path: Path) => {
    // A problem's place may be a scalar: open the mapping that holds it.
    const node = nodeAt(current.session, path);
    setSelected(node && node.kind !== "scalar" ? path : path.slice(0, -1));
  };
  const onOverride = (override: Override) => setOverrides((items) => withOverride(items, override));
  const onReset = (address: string) => setOverrides((items) => withoutOverride(items, address));
  return (
    <Stack>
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
        <AnchorLink to="/configs" size="sm">
          all session files
        </AnchorLink>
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
          <ScrollArea.Autosize mah="calc(100vh - 160px)">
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
          <ScrollArea.Autosize mah="calc(100vh - 160px)">
            <Form
              session={current.session}
              base={view.session}
              baseFile={view.path}
              components={current.components}
              schemas={schemas}
              problems={located}
              overrides={overrides}
              selected={selected}
              onSelect={setSelected}
              onOverride={onOverride}
              onReset={onReset}
            />
          </ScrollArea.Autosize>
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 4 }}>
          <Changes
            edit={edit}
            baseFile={view.path}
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
          {files.data?.map((file) => (
            <Group key={file.path} gap="xs">
              <AnchorLink to="/configs/$" params={{ _splat: file.path }} ff="monospace" size="sm">
                {file.path}
              </AnchorLink>
              {file.problem && (
                <Text size="xs" c="red">
                  {file.problem}
                </Text>
              )}
            </Group>
          ))}
        </Stack>
      )}
    </Stack>
  );
}
