import { Alert, Button, Center, Group, Loader, NativeSelect, Paper, Stack, Text, Title } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";

import { useDomain, useDomainChange, useDomainPost } from "../../api/hooks";
import type { Model } from "../../api/models";
import { useDebounced } from "../../ui/debounce";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { AnchorLink, ButtonLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { useUnsavedChanges } from "../../ui/unsaved";
import type { Catalog } from "../configs/catalog";
import { Form } from "../configs/Form";
import { hasSessionConfig, nodeAt, type Override, type Path, type Schema, type SessionComponent, withOverride, withoutOverride } from "../configs/session";
import { canvasLayout, originFiles, sessionsSharing } from "../sessions/canvas";
import { PinDialog } from "../sessions/PinDialog";
import SessionCanvas from "../sessions/SessionCanvas";
import { categoryOf, type Changes, type Pin, unwire, wire, wiringOf } from "../sessions/wiring";
import { useComponentsPackage, useProjectCatalog } from "./projectCatalog";

function componentFile(view: Model<"ConfigView">, item: SessionComponent): string {
  const files = originFiles(view.session, item.path);
  return files.has(view.path) ? view.path : [...files][0] ?? view.path;
}

interface ComponentCanvasLocation {
  file: string;
  instance: string;
  sessionType?: "training" | "analysis";
  componentsPackage?: string;
}

interface EditorProps {
  view: Model<"ConfigView">;
  item: SessionComponent;
  componentsPackage: string;
  sessionType: "training" | "analysis";
  onSaved: () => Promise<{ isError: boolean }>;
}

function SharedComponentCanvas({ view: latestView, item: selectedItem, componentsPackage, sessionType: initialType, onSaved }: EditorProps) {
  const [sessionType, setSessionType] = useState(initialType);
  const [overrides, setOverrides] = useState<Override[]>([]);
  // A background refresh must not replace the version these edits started from.
  const [editingBase, setEditingBase] = useState<Model<"ConfigView"> | null>(null);
  const view = overrides.length > 0 && editingBase ? editingBase : latestView;
  const item = view.components.find((component) => component.instance === selectedItem.instance) ?? selectedItem;
  const [selected, setSelected] = useState<Path>(item.path);
  const [pin, setPin] = useState<Pin | null>(null);
  const [saved, setSaved] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [reloading, setReloading] = useState(false);
  const leave = useUnsavedChanges(overrides.length > 0 && !refreshFailed);
  const queries = useQueryClient();
  const navigate = useNavigate();
  const project = useProjectCatalog(componentsPackage, sessionType);
  const catalog: Catalog = {
    components: project.components,
    roles: [],
    schemaOf: (name) => project.components.get(name)?.config_schema as Schema | undefined,
    sessionConfigOf: () => undefined,
  };

  const edit = useMemo(() => ({
    base_file: view.path, sources: view.sources.map(({ path, sha256 }) => ({ path, sha256 })), overrides,
  }), [view.path, view.sources, overrides]);
  const draft = useDebounced(edit, 400);
  const preview = useDomainPost("/api/v1/configs/resolve", draft.overrides.length && overrides.length ? draft : null);
  const request = { edit: draft, instance: item.instance, components_package: componentsPackage.trim() || null, session_type: sessionType };
  const plan = useDomainPost("/api/v1/shared-component-edits/plan", draft.overrides.length && overrides.length ? request : null);
  const save = useDomainChange("/api/v1/shared-component-edits");
  const current = overrides.length ? preview.data ?? view : view;
  const busy = save.isPending || reloading;
  const editable = !busy && !refreshFailed;

  const components = current.components.filter((component) => componentFile(view, component) === view.path);
  const wiring = wiringOf(components, current.session, catalog);
  const inputs = wiring.pins.get(item.instance) ?? [];
  const surrounding = new Set([item.instance, ...inputs.map((input) => input.filler)]);
  const nodes = components.filter((component) => surrounding.has(component.instance)).map((component) => ({
    name: component.instance, component: component.component,
    category: categoryOf(catalog.components.get(component.component)?.kind) ?? "resource",
  }));
  const layout = canvasLayout({
    fragment: true, sessionFile: view.path, base: view.session, components: current.components, files: undefined,
    changed: overrides.map(({ path }) => path),
    graph: {
      nodes, setup: [], steps: [], pre_iteration: [], imported: [], import_previews: [],
      edges: inputs.flatMap((input) => input.filler && input.filler !== item.instance && wiring.categories.has(input.filler)
        ? [{ source: item.instance, target: input.filler, kind: "requires", asked: input.name }] : []),
    },
    pinsOf: new Map([[item.instance, inputs.map((input) => input.name)]]),
  });

  const change = (override: Override) => {
    if (!editable) return;
    if (!overrides.length) setEditingBase(view);
    setSaved(false);
    setOverrides((all) => withOverride(all, override));
  };
  const apply = (changes: Changes) => {
    if (!editable) return;
    if (!overrides.length) setEditingBase(view);
    setSaved(false);
    setOverrides((all) => changes.overrides.reduce(withOverride, changes.resets.reduce(withoutOverride, all)));
    setPin(null);
  };
  const refresh = async () => {
    setReloading(true);
    try {
      const reloaded = await onSaved();
      setRefreshFailed(reloaded.isError);
      if (!reloaded.isError) {
        setOverrides([]);
        setEditingBase(null);
      }
    } finally {
      setReloading(false);
    }
  };

  return (
    <Stack gap="sm">
      {leave}
      <Group justify="space-between">
        <Stack gap={2}>
          <Title order={3}>{item.instance}</Title>
          <Group gap="xs">
            <AnchorLink to="/configs/$" params={{ _splat: view.path }} size="xs" ff="monospace">{view.path}</AnchorLink>
            {view.components.length > 1 && (
              <AnchorLink to="/component-files/$" params={{ _splat: view.path }} size="xs">Choose component</AnchorLink>
            )}
          </Group>
        </Stack>
        <Group align="end">
          <NativeSelect size="xs" label="Component catalog"
            data={[{ value: "training", label: "Training" }, { value: "analysis", label: "Analysis" }]}
            value={sessionType} disabled={!editable}
            onChange={(event) => setSessionType(event.currentTarget.value === "analysis" ? "analysis" : "training")} />
          {saved && <Text size="sm" role="status">Saved</Text>}
          <Button variant="default" size="xs" disabled={!overrides.length || !editable}
            onClick={() => { setOverrides([]); setEditingBase(null); setSelected(selectedItem.path); }}>Discard</Button>
          <Button size="xs" loading={busy} disabled={!overrides.length || edit !== draft
            || plan.isFetching || plan.isPlaceholderData || !plan.data?.saveable || !editable} onClick={() => save.mutate(request, {
            onSuccess: async () => {
              setSaved(true);
              await refresh();
              void queries.invalidateQueries({ queryKey: ["/api/v1/sessions/{path}/execution-graph"] });
              void queries.invalidateQueries({ queryKey: ["/api/v1/configs/{path}"] });
            },
          })}>Save component</Button>
        </Group>
      </Group>
      {project.error && <ErrorPanel error={project.error} title="Could not read the component catalog" />}
      {preview.error && <ErrorPanel error={preview.error} />}
      {plan.error && <ErrorPanel error={plan.error} />}
      {save.error && <ErrorPanel error={save.error} />}
      {refreshFailed && <Alert color="orange" title="The component was saved">
        <Button size="xs" variant="light" loading={reloading} onClick={() => void refresh()}>Reload component</Button>
      </Alert>}
      <Group align="stretch" gap="sm" style={{ flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 400px", minWidth: 0 }}>
          <SessionCanvas ariaLabel="Component canvas" session={`component:${view.path}:${item.instance}`}
            nodes={layout.nodes} edges={layout.edges}
            onOpen={(node) => {
              if (node.id === item.instance) setSelected(item.path);
              else void navigate({ to: "/components/$instance/$", params: { instance: node.id, _splat: view.path },
                search: { componentsPackage, sessionType: sessionType === "analysis" ? sessionType : undefined } });
            }}
            wiring={{
              wiring: { ...wiring, pins: new Map([[item.instance, inputs]]) },
              onPin: (_consumer, input) => { if (editable) setPin(input); }, choices: () => [], onChoose: () => {},
            }}
            onWire={(filler, consumer, input) => { if (consumer === item.instance) apply(wire(item, input, filler)); }}
          />
        </div>
        <Paper withBorder p="sm" style={{ flex: "1 1 320px", minWidth: 0 }}>
          <fieldset disabled={!editable} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <Form session={current.session} base={view.session} baseFile={view.path}
              components={current.components} catalog={catalog} problems={[...current.problems, ...(plan.data?.problems ?? [])]}
              overrides={overrides} selected={selected} root={item.path} showDependencyWiring={false}
              onSelect={setSelected} onOverride={change}
              onReset={(address) => { if (editable) setOverrides((all) => withoutOverride(all, address)); }} />
          </fieldset>
        </Paper>
      </Group>
      {plan.data && overrides.length > 0 && (
        <Paper withBorder p="sm" aria-label="Affected sessions">
          <Stack gap={5}>
            <Text fw={600} size="sm">Affected sessions</Text>
            {plan.data.checks.length === 0 && <Text size="sm" c="dimmed">No sessions take this component.</Text>}
            {plan.data.checks.map(({ session, problems }) => (
              <Stack key={session} gap={2}>
                <AnchorLink to="/sessions/$" params={{ _splat: session }} size="sm">{session}</AnchorLink>
                {problems.map((problem, index) => <Text key={index} size="sm" c="red">{problem}</Text>)}
              </Stack>
            ))}
            {plan.data.problems.map((problem, index) => <Text key={index} size="sm" c="red">{problem.message}</Text>)}
            <details>
              <summary>Preview YAML</summary>
              <pre style={{ overflowX: "auto" }}>{plan.data.would_write.text}</pre>
            </details>
          </Stack>
        </Paper>
      )}
      {pin && (
        <PinDialog consumer={item.instance} pin={inputs.find((input) => input.name === pin.name) ?? pin}
          wiring={wiring} fragment onClose={() => setPin(null)}
          onWire={(filler) => apply(wire(item, pin.name, filler))}
          onUnwire={() => apply(unwire(view.session, item, pin.name))} />
      )}
    </Stack>
  );
}

export function ComponentCanvasPage({ file, instance, componentsPackage, sessionType = "training" }: ComponentCanvasLocation) {
  const [projectPackage] = useComponentsPackage();
  const view = useDomain("/api/v1/configs/{path}", { params: { path: { path: file } } });
  return <Loading query={view}>{(data) => {
    const item = data.components.find((component) => component.instance === instance);
    return item ? <SharedComponentCanvas view={data} item={item}
      componentsPackage={componentsPackage ?? projectPackage} sessionType={sessionType} onSaved={() => view.refetch()} />
      : <Alert color="orange" title="Component not found">{instance} is absent from {file}.</Alert>;
  }}</Loading>;
}


export function SharedFileCanvasPage({ file, focus }: { file: string; focus?: string }) {
  const view = useDomain("/api/v1/configs/{path}", { params: { path: { path: file } } });
  const files = useDomain("/api/v1/config-graph", {});
  return <Loading query={view}>{(data) => {
    if (hasSessionConfig(data.session))
      return <Navigate to="/sessions/$" params={{ _splat: data.path }} search={{ focus }} replace />;

    const written = nodeAt(data.session, ["session_type"]);
    const writtenType = written?.kind === "scalar" ? written.text : null;
    const consumers = files.data && new Set(sessionsSharing(files.data, file, file));
    const types = new Set(files.data?.files
      .filter((item) => consumers?.has(item.path) && item.session_type)
      .map((item) => item.session_type));
    const sessionType = writtenType === "analysis" || (!writtenType && types.size === 1 && types.has("analysis"))
      ? "analysis" as const : undefined;

    const selected = data.components.find((item) => item.instance === focus)
      ?? (data.components.length === 1 ? data.components[0] : undefined);
    if (!writtenType && data.components.length > 0 && files.isLoading)
      return <Center p="xl"><Loader size="sm" aria-label="Opening component canvas" /></Center>;
    if (selected)
      return <Navigate to="/components/$instance/$"
        params={{ instance: selected.instance, _splat: componentFile(data, selected) }} search={{ sessionType }} replace />;

    return (
      <Stack gap="sm">
        <Title order={3}>Choose a component</Title>
        <AnchorLink to="/configs/$" params={{ _splat: data.path }} size="sm" ff="monospace">{data.path}</AnchorLink>
        {data.components.length ? (
          <Stack gap="xs" align="flex-start" aria-label="Components in this file">
            {data.components.map((item) => (
              <ButtonLink key={item.instance} to="/components/$instance/$"
                params={{ instance: item.instance, _splat: componentFile(data, item) }} search={{ sessionType }}
                variant="light" size="sm">{item.instance}</ButtonLink>
            ))}
          </Stack>
        ) : <Text c="dimmed">This file has no component declarations.</Text>}
      </Stack>
    );
  }}</Loading>;
}
