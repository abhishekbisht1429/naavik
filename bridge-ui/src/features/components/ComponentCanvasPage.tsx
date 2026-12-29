/** A shared component file's canvas: every component the file defines and the wiring between them,
 * the file's components listed on the left, and the one selected (from the list or the canvas) with
 * its form on the right, which can be hidden. The file's address shows it all; a component's address
 * (`/components/$instance/$`) shows the same canvas zoomed in on that component, its form open.
 * Changes are made to one component at a time: saved or discarded before another is changed. */

import { ActionIcon, Alert, Badge, Box, Button, Center, Group, Loader, NativeSelect, NavLink, Paper, Stack, Text, Title, Tooltip } from "@mantine/core";
import { IconLayoutSidebarRightCollapse, IconLayoutSidebarRightExpand } from "@tabler/icons-react";
import { useQueryClient } from "@tanstack/react-query";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";

import { useDomain, useDomainChange, useDomainPost } from "../../api/hooks";
import type { Model } from "../../api/models";
import { useDebounced } from "../../ui/debounce";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { AnchorLink, BackLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { CATEGORY_COLOURS } from "../../ui/theme";
import { ActionGlyph } from "../../ui/actionIcons";
import { HistoryButton } from "../configs/ConfigHistory";
import { RenameFile } from "../configs/RenameFile";
import { DeleteButton } from "../deletions/DeleteButton";
import { useSavedUndo } from "../configs/savedUndo";
import { AutoSaveSwitch, historyUnavailable, type LastSave, SaveStatus, useAutoSave, useAutoSavePreference } from "../../ui/autoSave";
import { useUnsavedChanges } from "../../ui/unsaved";
import { campaignOf } from "../campaigns/campaigns";
import type { Catalog } from "../configs/catalog";
import { Form } from "../configs/Form";
import { hasSessionConfig, nodeAt, type Override, type Path, type Schema, type SessionComponent, withOverride, withoutOverride } from "../configs/session";
import { canvasLayout, originFiles, sessionsSharing } from "../sessions/canvas";
import { PinDialog } from "../sessions/PinDialog";
import SessionCanvas from "../sessions/SessionCanvas";
import { categoryOf, type Changes, type Pin, unwire, wire, wiringOf } from "../sessions/wiring";
import { useComponentsPackage, useProjectCatalog } from "./projectCatalog";
import { fileName } from "./SharedFile";
import { sessionPage } from "../home/pages";

type SessionType = "training" | "analysis";

/** The file that defines `item`: `view`'s own, or the included one it comes from. */
function componentFile(view: Model<"ConfigView">, item: SessionComponent): string {
  const files = originFiles(view.session, item.path);
  return files.has(view.path) ? view.path : [...files][0] ?? view.path;
}

interface ComponentCanvasLocation {
  file: string;
  instance: string;
  sessionType?: SessionType;
  componentsPackage?: string;
}

interface CanvasProps {
  view: Model<"ConfigView">;
  /** The component shown zoomed in, its form open; null: the whole file. */
  focus: string | null;
  componentsPackage: string;
  sessionType: SessionType;
  onSaved: () => Promise<{ isError: boolean }>;
}

function ComponentFileCanvas({ view: latestView, focus, componentsPackage, sessionType: initialType, onSaved }: CanvasProps) {
  const navigate = useNavigate();
  const [sessionType, setSessionType] = useState(initialType);
  const [overrides, setOverrides] = useState<Override[]>([]);
  // A background refresh must not replace the version these edits started from.
  const [editingBase, setEditingBase] = useState<Model<"ConfigView"> | null>(null);
  // The component whose changes are pending.
  const [editing, setEditing] = useState<string | null>(null);
  const view = overrides.length > 0 && editingBase ? editingBase : latestView;
  const [chosen, setChosen] = useState<string | null>(focus);
  const [formShown, setFormShown] = useState(true);
  // A new object each time a component is chosen, so choosing it again zooms to it again.
  const [zoom, setZoom] = useState<{ node: string | null }>({ node: focus });
  const [selected, setSelected] = useState<Path | null>(
    () => view.components.find((component) => component.instance === focus)?.path ?? null);
  const [pin, setPin] = useState<{ consumer: string; pin: Pin } | null>(null);
  const [saved, setSaved] = useState(false);
  const [lastSave, setLastSave] = useState<LastSave | null>(null);
  // The sessions using the component that did not check when it was last saved (shown until the next change).
  const [unchecked, setUnchecked] = useState<string[]>([]);
  const [autoSave] = useAutoSavePreference();
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [reloading, setReloading] = useState(false);
  const leave = useUnsavedChanges(overrides.length > 0 && !refreshFailed);
  const queries = useQueryClient();
  const campaigns = useDomain("/api/v1/campaigns", {});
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
  const pending = draft.overrides.length > 0 && overrides.length > 0 && editing !== null;
  const preview = useDomainPost("/api/v1/configs/resolve", pending ? draft : null);
  const request = { edit: draft, instance: editing ?? "", components_package: componentsPackage.trim() || null, session_type: sessionType };
  const plan = useDomainPost("/api/v1/shared-component-edits/plan", pending ? request : null);
  const save = useDomainChange("/api/v1/shared-component-edits");
  const current = overrides.length ? preview.data ?? view : view;
  const busy = save.isPending || reloading;
  const editable = !busy && !refreshFailed;
  // Saved once the component itself checks: a session using it may fail for a reason of its own, and is
  // finished later (as a session's own edit is saved); which have a problem is said when it is saved.
  const planned = overrides.length > 0 && edit === draft && !plan.isFetching && !plan.isPlaceholderData ? plan.data : undefined;
  const saveable = Boolean(planned?.writable) && editable;
  // Why the change stays unsaved: the component's own problems.
  const refused = planned && !planned.writable ? planned.problems.map((problem) => problem.message) : [];

  const components = current.components.filter((component) => componentFile(view, component) === view.path);
  const item = components.find((component) => component.instance === chosen) ?? null;
  const wiring = wiringOf(components, current.session, catalog);
  const own = new Set(components.map((component) => component.instance));
  const categoryOfComponent = (component: SessionComponent) => categoryOf(catalog.components.get(component.component)?.kind);
  const layout = canvasLayout({
    fragment: true, sessionFile: view.path, base: view.session, components: current.components, files: undefined,
    changed: overrides.map(({ path }) => path),
    graph: {
      nodes: components.map((component) => ({
        name: component.instance, component: component.component, category: categoryOfComponent(component) ?? "resource",
      })),
      setup: [], steps: [], pre_iteration: [], imported: [], import_previews: [],
      edges: components.flatMap((component) => (wiring.pins.get(component.instance) ?? []).flatMap((input) =>
        input.filler && input.filler !== component.instance && own.has(input.filler) && wiring.categories.has(input.filler)
          ? [{ source: component.instance, target: input.filler, kind: "requires", asked: input.name }] : [])),
    },
    pinsOf: new Map(components.map((component) => [component.instance, (wiring.pins.get(component.instance) ?? []).map((input) => input.name)])),
  });

  // Every box is the file's own: no "this session" badge (that tells a session's own from what it includes).
  const boxes = layout.nodes.map((node) => node.kind === "panel" || node.group !== "own" ? node : { ...node, group: undefined });
  // Only the component being changed takes more changes until they are saved or discarded.
  const mayChange = (instance: string) => editable && (editing === null || editing === instance);
  const begin = (instance: string) => {
    if (!overrides.length) {
      setEditingBase(view);
      setEditing(instance);
    }
    setSaved(false);
  };
  const choose = (instance: string) => {
    setChosen(instance);
    setFormShown(true);
    setZoom({ node: instance });
    setSelected(components.find((component) => component.instance === instance)?.path ?? null);
  };
  const change = (override: Override) => {
    if (!item || !mayChange(item.instance)) return;
    begin(item.instance);
    setOverrides((all) => withOverride(all, override));
  };
  const apply = (instance: string, changes: Changes) => {
    if (!mayChange(instance)) return;
    begin(instance);
    setOverrides((all) => changes.overrides.reduce(withOverride, changes.resets.reduce(withoutOverride, all)));
    setPin(null);
  };
  const discard = () => {
    save.reset();
    setOverrides([]);
    setEditingBase(null);
    setEditing(null);
  };
  const refresh = async () => {
    setReloading(true);
    try {
      const reloaded = await onSaved();
      setRefreshFailed(reloaded.isError);
      if (!reloaded.isError) discard();
    } finally {
      setReloading(false);
    }
  };
  const saveNow = (withoutHistory = false) => {
    const alsoChanged = plan.data?.checks.length ?? 0;
    const failing = (plan.data?.checks ?? []).filter((check) => check.problems.length > 0).map((check) => check.session);
    save.mutate({ ...request, allow_invalid_sessions: true, ...(withoutHistory ? { without_history: true } : {}) }, {
      onSuccess: async (written) => {
        setSaved(true);
        setUnchecked(failing);
        setLastSave({ at: new Date(), alsoChanged, historyProblem: written.history_problem ?? null });
        savedUndo.refresh();
        await refresh();
        void queries.invalidateQueries({ queryKey: ["/api/v1/sessions/{path}/execution-graph"] });
        void queries.invalidateQueries({ queryKey: ["/api/v1/configs/{path}"] });
      },
    });
  };
  // The file's saved changes, undone through its history (an unsaved change is discarded first).
  const savedUndo = useSavedUndo("session-configs", view.path, refresh,
    busy ? "Waiting for the save to finish" : overrides.length ? "Save or discard the change first" : null);
  // Saved by itself once its plan is back and saveable; a failed save pauses it until Retry or Discard.
  useAutoSave(draft, autoSave && saveable && !save.isError && !savedUndo.stepping, () => saveNow());
  const componentNamed = (instance: string) => components.find((component) => component.instance === instance);
  const pinOwner = pin && componentNamed(pin.consumer);
  const campaign = campaignOf(campaigns.data ?? [], view.path);

  return (
    <Stack gap="sm">
      {leave}
      {campaign
        ? <BackLink to="/campaigns/$campaign" params={{ campaign: campaign.name }} search={{ tab: "shared" }}>Back to campaign {campaign.name}</BackLink>
        : <BackLink to="/campaigns" parentNamed>Back to campaigns</BackLink>}
      <Group justify="space-between" align="end">
        <Stack gap={2}>
          <Group gap={6} wrap="nowrap">
            <Title order={3}>{fileName(view.path)}</Title>
            <RenameFile path={view.path} disabled={overrides.length > 0 ? "Save or discard the changes first" : editable ? null : "Waiting for the save to finish"}
              onRenamed={(path) => void navigate({ to: "/component-files/$", params: { _splat: path }, replace: true })} />
            <DeleteButton targets={{ files: [view.path] }} label={fileName(view.path)}
              disabled={overrides.length > 0 ? "Save or discard the changes first" : editable ? null : "Waiting for the save to finish"}
              onDeleted={() => void navigate({ to: "/components", replace: true })} />
          </Group>
          <Group gap="xs">
            <Text size="xs" c="dimmed" ff="monospace">{view.path}</Text>
            <AnchorLink to="/configs/$" params={{ _splat: view.path }} size="xs">Edit as YAML</AnchorLink>
          </Group>
        </Stack>
        <Group align="end">
          <NativeSelect size="xs" label="Component catalog"
            data={[{ value: "training", label: "Training" }, { value: "analysis", label: "Analysis" }]}
            value={sessionType} disabled={!editable}
            onChange={(event) => setSessionType(event.currentTarget.value === "analysis" ? "analysis" : "training")} />
          <SaveStatus saving={busy} failed={save.isError} last={saved ? lastSave : null} />
          <Tooltip label={savedUndo.undoLabel}>
            <ActionIcon size="sm" variant="subtle" aria-label="Undo" onClick={savedUndo.undo} disabled={!savedUndo.canUndo}
              loading={savedUndo.stepping}><ActionGlyph action="undo" size={16} /></ActionIcon>
          </Tooltip>
          <Tooltip label={savedUndo.redoLabel}>
            <ActionIcon size="sm" variant="subtle" aria-label="Redo" onClick={savedUndo.redo} disabled={!savedUndo.canRedo}>
              <ActionGlyph action="redo" size={16} /></ActionIcon>
          </Tooltip>
          <HistoryButton kind="session-configs" file={view.path} onRestored={() => { savedUndo.refresh(); return refresh(); }}
            disabled={busy ? "Waiting for the save to finish" : overrides.length ? "Save or discard the change first" : null} />
          <AutoSaveSwitch />
          <Button variant="default" size="xs" disabled={!overrides.length || !editable}
            onClick={() => { discard(); if (item) setSelected(item.path); }}>Discard</Button>
          {save.error && historyUnavailable(save.error) && (
            <Button size="xs" variant="light" disabled={!saveable} onClick={() => saveNow(true)}>Save without history</Button>
          )}
          <Button size="xs" loading={busy} disabled={!saveable} onClick={() => saveNow()}>
            {autoSave && save.isError ? "Retry" : "Save component"}
          </Button>
        </Group>
      </Group>
      {project.error && <ErrorPanel error={project.error} title="Could not read the component catalog" />}
      {preview.error && <ErrorPanel error={preview.error} />}
      {plan.error && <ErrorPanel error={plan.error} />}
      {save.error && <ErrorPanel error={save.error} title="Nothing was saved" />}
      {savedUndo.error && (
        <Stack gap={2} aria-label="Why it was not undone">
          <ErrorPanel error={savedUndo.error} title="Nothing was undone or redone" />
          <Group justify="flex-end"><Button size="compact-xs" variant="subtle" onClick={savedUndo.clearError}>Dismiss</Button></Group>
        </Stack>
      )}
      {save.error && autoSave && (
        <Text size="xs" c="dimmed">Auto-save is paused until a save succeeds or the change is discarded.</Text>
      )}
      {refused.length > 0 && (
        <Alert color="red" p="xs" title={`Not saved: ${editing ?? "the component"} has a problem`} aria-label="Why it is not saved">
          <Stack gap={2}>
            {refused.map((message, index) => <Text key={index} size="sm">{message}</Text>)}
            <Text size="xs" c="dimmed">It is saved once this is fixed; Discard puts it back as it was.</Text>
          </Stack>
        </Alert>
      )}
      {saved && unchecked.length > 0 && overrides.length === 0 && (
        <Text size="sm" c="orange" aria-label="Saved with problems">
          Saved. {unchecked.length === 1 ? "A session using it has" : `${unchecked.length} sessions using it have`} a problem
          (fix {unchecked.length === 1 ? "it" : "them"} before launching): {unchecked.join(", ")}
        </Text>
      )}
      {refreshFailed && <Alert color="orange" title="The component was saved">
        <Button size="xs" variant="light" loading={reloading} onClick={() => void refresh()}>Reload component</Button>
      </Alert>}
      <Group align="stretch" gap="sm" wrap="nowrap" mih={420} h="calc(100vh - 250px)">
        <Paper withBorder p={4} w={210} style={{ flexShrink: 0, overflowY: "auto" }} aria-label="Components in this file">
          {components.length === 0 && <Text size="sm" c="dimmed" p="xs">This file has no component declarations.</Text>}
          {components.map((component) => {
            const category = categoryOfComponent(component);
            return (
              <NavLink key={component.instance} active={component.instance === chosen} onClick={() => choose(component.instance)}
                label={<Text size="sm" ff="monospace" fw={500} truncate>{component.instance}</Text>}
                description={component.component !== component.instance ? component.component : undefined}
                leftSection={<Box w={8} h={8} style={{ borderRadius: 4, background: `var(--mantine-color-${category ? CATEGORY_COLOURS[category] : "gray"}-6)` }} />}
                rightSection={editing === component.instance && overrides.length > 0
                  ? <Badge size="xs" variant="light" color="orange">changed</Badge> : undefined} />
            );
          })}
        </Paper>
        <Box style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
          <SessionCanvas ariaLabel="Component canvas" session={`component-file:${view.path}`}
            nodes={boxes} edges={layout.edges} zoomTo={zoom} chosen={chosen}
            onOpen={(node) => { if (own.has(node.id)) choose(node.id); }}
            wiring={{
              wiring,
              onPin: (consumer, input) => {
                choose(consumer);
                if (mayChange(consumer)) setPin({ consumer, pin: input });
              },
              choices: () => [], onChoose: () => {},
            }}
            onWire={(filler, consumer, input) => {
              const owner = componentNamed(consumer);
              if (owner) apply(consumer, wire(owner, input, filler));
            }}
          />
        </Box>
        {formShown ? (
          <Paper withBorder p="sm" w={380} style={{ flexShrink: 0, overflowY: "auto" }}
            aria-label={item ? `Form of ${item.instance}` : "Form"}>
            <Stack gap="xs">
              <Group justify="space-between" wrap="nowrap" align="flex-start">
                <Stack gap={0} style={{ minWidth: 0 }}>
                  <Text size="xs" fw={700} c="dimmed" tt="uppercase">Form</Text>
                  {item && <Text size="xs" c="dimmed" ff="monospace" truncate>class {item.component}</Text>}
                </Stack>
                <Tooltip label="Hide the form">
                  <ActionIcon variant="subtle" size="sm" aria-label="Hide the form" onClick={() => setFormShown(false)}>
                    <IconLayoutSidebarRightCollapse size={16} />
                  </ActionIcon>
                </Tooltip>
              </Group>
              {!item && (
                <Text size="sm" c="dimmed">Choose a component in the list or on the canvas to see its values here.</Text>
              )}
              {item && editing !== null && editing !== item.instance && overrides.length > 0 && (
                <Text size="xs" c="orange">Save or discard the changes to {editing} first.</Text>
              )}
              {item && (
                <fieldset disabled={!mayChange(item.instance)} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
                  <Form session={current.session} base={view.session} baseFile={view.path}
                    components={current.components} catalog={catalog} problems={[...current.problems, ...(plan.data?.problems ?? [])]}
                    overrides={overrides} selected={selected ?? item.path} root={item.path} showDependencyWiring={false}
                    onSelect={setSelected} onOverride={change}
                    onReset={(address) => { if (mayChange(item.instance)) setOverrides((all) => withoutOverride(all, address)); }} />
                </fieldset>
              )}
            </Stack>
          </Paper>
        ) : (
          <Tooltip label="Show the form" position="left">
            <ActionIcon variant="light" size="lg" style={{ flexShrink: 0 }} aria-label="Show the form" onClick={() => setFormShown(true)}>
              <IconLayoutSidebarRightExpand size={18} />
            </ActionIcon>
          </Tooltip>
        )}
      </Group>
      {plan.data && overrides.length > 0 && (
        <Paper withBorder p="sm" aria-label="Affected sessions">
          <Stack gap={5}>
            <Text fw={600} size="sm">Affected sessions</Text>
            {plan.data.checks.length === 0 && <Text size="sm" c="dimmed">No sessions take this component.</Text>}
            {plan.data.checks.map(({ session, problems }) => (
              <Stack key={session} gap={2}>
                <AnchorLink {...sessionPage(session)} size="sm">{session}</AnchorLink>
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
      {pin && pinOwner && (
        <PinDialog consumer={pin.consumer} pin={(wiring.pins.get(pin.consumer) ?? []).find((input) => input.name === pin.pin.name) ?? pin.pin}
          wiring={wiring} fragment onClose={() => setPin(null)}
          onWire={(filler) => apply(pin.consumer, wire(pinOwner, pin.pin.name, filler))}
          onUnwire={() => apply(pin.consumer, unwire(view.session, pinOwner, pin.pin.name))} />
      )}
    </Stack>
  );
}

/** Whether the file's components are those of an analysis session: written so, or only analysis
 * sessions include it. */
function useSessionType(view: Model<"ConfigView"> | undefined, file: string): { sessionType?: SessionType; deciding: boolean } {
  const files = useDomain("/api/v1/config-graph", {});
  if (!view) return { deciding: true };
  const written = nodeAt(view.session, ["session_type"]);
  const writtenType = written?.kind === "scalar" ? written.text : null;
  const consumers = files.data && new Set(sessionsSharing(files.data, file, file));
  const types = new Set(files.data?.files
    .filter((item) => consumers?.has(item.path) && item.session_type)
    .map((item) => item.session_type));
  const sessionType = writtenType === "analysis" || (!writtenType && types.size === 1 && types.has("analysis"))
    ? "analysis" as const : undefined;
  return { sessionType, deciding: !writtenType && view.components.length > 0 && files.isLoading };
}

/** The canvas of the file a component is in, zoomed in on it (a component defined in a file the
 * address's file includes: that file's canvas). */
export function ComponentCanvasPage({ file, instance, componentsPackage, sessionType = "training" }: ComponentCanvasLocation) {
  const [projectPackage] = useComponentsPackage();
  const view = useDomain("/api/v1/configs/{path}", { params: { path: { path: file } } });
  return <Loading query={view}>{(data) => {
    const item = data.components.find((component) => component.instance === instance);
    if (!item) return <Alert color="orange" title="Component not found">{instance} is absent from {file}.</Alert>;
    const defining = componentFile(data, item);
    if (defining !== data.path)
      return <Navigate to="/components/$instance/$" params={{ instance, _splat: defining }} search={{ sessionType: sessionType === "analysis" ? "analysis" : undefined, componentsPackage }} replace />;
    return <ComponentFileCanvas view={data} focus={instance}
      componentsPackage={componentsPackage ?? projectPackage} sessionType={sessionType} onSaved={() => view.refetch()} />;
  }}</Loading>;
}

/** A shared component file's canvas, all of it in view (`focus`, or the file's only component:
 * zoomed in on that component, its form open); a session file opens as a session. */
export function SharedFileCanvasPage({ file, focus }: { file: string; focus?: string }) {
  const [projectPackage] = useComponentsPackage();
  const view = useDomain("/api/v1/configs/{path}", { params: { path: { path: file } } });
  const { sessionType, deciding } = useSessionType(view.data, file);
  return <Loading query={view}>{(data) => {
    if (hasSessionConfig(data.session))
      return <Navigate {...sessionPage(data.path)} search={{ focus }} replace />;
    if (deciding) return <Center p="xl"><Loader size="sm" aria-label="Opening component canvas" /></Center>;
    const focused = data.components.find((item) => item.instance === focus);
    if (focused && componentFile(data, focused) !== data.path)
      return <Navigate to="/components/$instance/$" params={{ instance: focused.instance, _splat: componentFile(data, focused) }}
        search={{ sessionType: sessionType === "analysis" ? "analysis" : undefined }} replace />;
    // A file of one component: that one, chosen.
    const own = data.components.filter((item) => componentFile(data, item) === data.path);
    return <ComponentFileCanvas view={data} focus={focused?.instance ?? (own.length === 1 ? own[0]!.instance : null)}
      componentsPackage={projectPackage} sessionType={sessionType ?? "training"} onSaved={() => view.refetch()} />;
  }}</Loading>;
}
