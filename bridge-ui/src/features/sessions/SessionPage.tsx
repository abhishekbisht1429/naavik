/** A session, opened: its canvas (what runs, in what order, and from
 * which files), a component's dialog to change it (a shared one in its
 * shared file, or copied into this session; its own shared in the campaign
 * or across campaigns), and the Changes panel to review the edit, see each affected session's check, and save
 * it -- every file it writes at once, or none. */

import { ActionIcon, Alert, Badge, Button, Center, Code, Group, List, Loader, Modal, Paper, Stack, Switch, Text, Title, Tooltip } from "@mantine/core";
import { IconForms } from "@tabler/icons-react";
import { useQueryClient } from "@tanstack/react-query";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { useDomain, useDomainChange, useDomainPost } from "../../api/hooks";
import type { Model } from "../../api/models";
import { useDebounced, useHeldWhile } from "../../ui/debounce";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { ActionIconLink } from "../../ui/links";
import { campaignOf } from "../campaigns/campaigns";
import { useGeneratedMissionFiles } from "../missions/launchedFiles";
import { Loading } from "../../ui/Loading";
import { placeOf } from "../configs/AddComponent";
import { freeInstanceName } from "../configs/InstanceName";
import { type CatalogComponent, catalogQuery, importEntrySchema, servedImportEntry, useCatalog } from "../configs/catalog";
import { Form } from "../configs/Form";
import { addressOf, changeText, hasSessionConfig, nodeAt, nodeOf, type Override, type Path, type Schema, type SessionComponent, withNodeAt, withOverride, withoutOverride } from "../configs/session";
import { HistoryButton } from "../configs/ConfigHistory";
import { DuplicateSession } from "../configs/DuplicateSession";
import { RenameFile } from "../configs/RenameFile";
import { fileName } from "../components/SharedFile";
import { DeleteButton } from "../deletions/DeleteButton";
import { LocalGraphButton } from "../home/LocalGraph";
import { fileNodeId } from "../home/pages";
import { useSavedUndo } from "../configs/savedUndo";
import { AutoSaveSwitch, historyUnavailable, type LastSave, SaveStatus, useAutoSave, useAutoSavePreference } from "../../ui/autoSave";
import { useUnsavedChanges } from "../../ui/unsaved";
import { LaunchSession } from "./LaunchSession";
import { type CanvasNode, canvasLayout, componentProblems, originFiles, namedBy, sessionsSharing, SETTINGS, undrawnIds, undrawnImports, undrawnLabel, undrawnTitle } from "./canvas";
import { ImportedConfig } from "./ImportedConfig";
import { ImportLabel } from "./ImportLabel";
import { expectedParts, goneWith, importInsertion, importNamed, importRemoval, importWiresOf, isLabelled, withExpected } from "./imports";
import { ComponentFiles } from "./ComponentFiles";
import { InsertPicker, type SharedFiles } from "./InsertPicker";
import type { Issue } from "./IssueStatus";
import { PinDialog } from "./PinDialog";
import { RoleDialog } from "./RoleDialog";
import { AskShared, sessionsUsing, type SharedComponent, sharedComponents, SharedNotice } from "./shared";
import type { CanvasWiring } from "./SessionCanvas";
import { bindRole, type Category, categoryOf, type Changes, insertion, mergedChanges, type Pin, removal, rolesUsedIn, wire, wiringOf, unwire } from "./wiring";
import { FILE_QUERIES } from "./SessionList";

const SessionCanvas = lazy(() => import("./SessionCanvas"));

/** How long typing settles before the edit is planned (and checked) again. */
export const PLAN_AFTER_MS = 400;

type ConfigView = Model<"ConfigView">;

/** A short status, with the full planner text kept under Technical details. */
function issueSummary(message: string): string {
  const missingKey = /Step\.([^ ]+) reads iteration_context key '([^']+)', which no step or hook writes/.exec(message);
  if (missingKey) return `${missingKey[1]} needs ${missingKey[2]}, but nothing writes it.`;
  const said = message.replace(/^changes\[\d+\]: /, "").split(/[.!?](?:\s|$)/)[0] ?? "";
  return (said.length > 140 ? `${said.slice(0, 140).replace(/\s+\S*$/, "")}…` : said) || "The edit could not be checked.";
}
export type Scope = "this_session" | "shared";
/** Whose a component is, changed: its entry moved into a shared fragment or copied out of its shared file, or what
 * the session's own file sets on top of the shared one dropped. */
export type Move = Model<"ShareComponentView"> | Model<"StopTakingComponentView"> | Model<"DropSessionChangesView">;
/** A shared file about to be included: its path (all of it), or the components taken from it. */
export type PendingInclude = string | Model<"IncludeComponentsView">;

/** The file a pending include names. */
export const includedFile = (item: PendingInclude): string => (typeof item === "string" ? item : item.file);

type EditSnapshot = {
  overrides: Override[];
  scopes: Record<string, Scope>;
  moves: Move[];
  includes: PendingInclude[];
  /** The shared file whose session settings move into the sessions (saved on its own); null: none. */
  settingsFrom: string | null;
  addedFor: Record<string, string>;
  layout: string | null;
};

/** What `move` does, in words. */
export function moveText(move: Move): string {
  if (move.kind === "stop_taking_component") return "copied to this session";
  if (move.kind === "drop_session_changes") return "follows its shared file again, this session's changes dropped";
  return move.level === "campaign" ? "shared in its campaign" : "shared globally";
}

/** A component's entry shared from this session's file, or what is about to be done with whose it is. `instance`: its name, which a move says it by, wherever
 * its entry is written (`optimizer`, listed under `resources` or not). */
function Sharing({ group, instance, move, onMove, onUndo }: {
  group: CanvasNode["group"];
  instance: string;
  move: Move | undefined;
  onMove: (move: Move) => void;
  onUndo: () => void;
}) {
  if (move)
    return (
      <Group gap="xs">
        <Text size="sm">
          <Code>{instance}</Code> {moveText(move)} when saved
        </Text>
        <Button size="compact-xs" variant="subtle" onClick={onUndo}>
          undo
        </Button>
      </Group>
    );
  if (group === "own")
    return (
      <Group gap="xs">
        <Button size="compact-xs" variant="light" onClick={() => onMove({ kind: "share_component", entry: instance, level: "campaign" })}>
          Share in campaign
        </Button>
        <Button size="compact-xs" variant="light" onClick={() => onMove({ kind: "share_component", entry: instance, level: "repository" })}>
          Share globally
        </Button>
      </Group>
    );
  return null;
}

/** Which sessions a component is in, and whether it is written, in words. */
export function usedText(node: Pick<CanvasNode, "group" | "entry">, sessions: number, unwritten = false): string {
  if (node.group === "shared") return sessions > 1 ? `Shared by ${sessions} sessions` : "From a shared file, used by this session only";
  return unwritten || node.entry === undefined ? "Added automatically, not written in the session file" : "Used by this session only";
}

function under(address: string, entry: string): boolean {
  return address === entry || address.startsWith(`${entry}.`) || address.startsWith(`${entry}[`);
}

/** The scope a change has: its component's (`shared`: its shared file is edited). */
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
  problems,
  moves,
  onOverride,
  onReset,
  shared,
  editable,
  editingShared,
  onEditShared,
  onCopy,
  onMove,
  onUndoMove,
  onRemove,
  onClose,
  onNameImport,
  onOpenImport,
  unwritten = false,
  recordedPins = [],
  neededBy = [],
}: {
  /** What a component not written in the session file was added for, each opening the choice of what fills it instead. */
  neededBy?: { consumer: string; pin: Pin; onReplace: () => void }[];
  /** Not written in the session file: its first value set writes its entry. */
  unwritten?: boolean;
  recordedPins?: Pin[];
  node: CanvasNode;
  view: ConfigView;
  current: { session: ConfigView["session"]; components: SessionComponent[] };
  files: Model<"ConfigFileGraphView"> | undefined;
  catalog: ReturnType<typeof useCatalog>["catalog"];
  overrides: Override[];
  problems: Model<"ErrorProblem">[];
  moves: Move[];
  onOverride: (override: Override) => void;
  onReset: (address: string) => void;
  /** Given by a shared file: changed in it, or copied into the session. */
  shared?: SharedComponent;
  /** Its values may be changed as it is (its own, copied, or its shared file edited). */
  editable: boolean;
  editingShared: boolean;
  onEditShared: () => void;
  onCopy: () => void;
  onMove: (move: Move) => void;
  /** By the component's name, as a move says it. */
  onUndoMove: (instance: string) => void;
  /** Take the component's entry (an import's: with all it brings in) out of the session. */
  onRemove?: () => void;
  /** An import under a label: keyed by the component it imports instead. */
  onNameImport?: (component: string) => void;
  /** Brought in with an import: the card of what that names. */
  onOpenImport?: () => void;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<Path>(node.entry ?? []);
  const entry = node.entry ? addressOf(node.entry) : null;
  const checkpoint = node.checkpointImport;
  // The others its import names: its checkpoint and its suffix are theirs too.
  const together = node.importedWith ? [] : namedBy(checkpoint).filter((name) => name !== node.id);
  const importEntry = checkpoint && nodeAt(current.session, checkpoint.path);
  const importFields = importEntry && importEntry.kind === "mapping"
    ? new Set(importEntry.entries.map(({ key }) => key)) : new Set<string>();
  const legacy = ["resource", "role", "suffix"].some((field) => importFields.has(field));
  const importSchema: Schema | undefined = checkpoint && checkpoint.path.length > 1
    ? importEntrySchema(servedImportEntry(catalog, checkpoint.path), legacy) : undefined;
  const sharing = node.origin && files ? sessionsSharing(files, node.origin, view.path) : [];
  // What is wrong with it, as its red badge says; less what the form shows at one of its fields.
  const atFields = new Set(problems.filter((problem) => entry && problem.location?.path
    && under(addressOf(problem.location.path as Path), entry)).map((problem) => problem.message));
  const ownProblems = [...new Set(node.problems ?? [])].filter((problem) => !atFields.has(problem));
  const implemented = node.component ? catalog.components.get(node.component) : undefined;
  const registered = useMemo(() => [...catalog.components.values()], [catalog]);
  const meta = useDomain("/api/v1/meta", {}, { staleTime: Infinity });
  return (
    <Modal opened onClose={onClose} size="xl" overlayProps={{ blur: 3 }} title={<Title order={4}>{node.label}</Title>}>
      <Stack>
        <Group gap="xs">
          {node.group && (
            <Text size="sm" aria-label="Where it is used">
              {usedText(node, sharing.length + 1, unwritten)}
            </Text>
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
        {ownProblems.length > 0 && (
          <Alert color="red" title="Needs fixing" aria-label="What needs fixing" p="xs">
            <Stack gap={2}>
              {ownProblems.map((problem) => <Text key={problem} size="sm">{problem}</Text>)}
            </Stack>
          </Alert>
        )}
        {neededBy.length > 0 && (
          <Stack gap={4} role="group" aria-label="Needed by">
            {neededBy.map(({ consumer, pin, onReplace }) => (
              <Group key={`${consumer}.${pin.name}`} gap="xs" justify="space-between" wrap="nowrap">
                <Text size="sm" style={{ overflowWrap: "anywhere" }}>
                  <Text span ff="monospace">{consumer}</Text> needs {pin.name === node.id ? "it" : `it as its ${pin.name}`}.
                </Text>
                <Button size="compact-sm" variant="light" style={{ flexShrink: 0 }} onClick={onReplace}
                  aria-label={`Use something else for ${consumer}`}>Use something else…</Button>
              </Group>
            ))}
          </Stack>
        )}
        <ComponentFiles entry={entry} restored={node.importedWith !== undefined} files={node.entry && !unwritten ? [...originFiles(view.session, node.entry)] : []}
          sessionFile={view.path} unwritten={unwritten} sourceFile={implemented?.source_file}
          implementation={implemented?.implementation} repository={meta.data?.repository} />
        {checkpoint && (
          <>
            {checkpoint.problem && !checkpoint.refused && <Alert color="orange" title="Checkpoint unavailable">{checkpoint.problem}</Alert>}
            {checkpoint.at_launch && <Text size="sm" style={{ overflowWrap: "anywhere" }}>{checkpoint.at_launch.charAt(0).toUpperCase() + checkpoint.at_launch.slice(1)}.</Text>}
            {together.length > 0 && (
              <Text size="sm" aria-label="Imported together" style={{ overflowWrap: "anywhere" }}>
                Imported together with {together.join(", ")}: the values below are for all of them.
              </Text>
            )}
            {onNameImport && importEntry && (
              <ImportLabel label={String(checkpoint.path[1])} checkpoint={checkpoint.checkpoint ?? ""} query={catalogQuery(current.session)}
                catalog={registered} onName={onNameImport} />
            )}
            {node.importedConfig !== undefined && (
              <ImportedConfig config={node.importedConfig} deprecations={node.deprecations} schema={node.component ? catalog.schemaOf(node.component) : undefined} />
            )}
            {recordedPins.length > 0 && (
              <List size="sm" aria-label="Recorded dependencies">
                {recordedPins.map((pin) => <List.Item key={pin.name}>{pin.name} → {pin.filler}</List.Item>)}
              </List>
            )}
          </>
        )}
        {shared && !checkpoint && !moves.some((move) => move.entry === node.id) && (
          <SharedNotice item={shared} sessions={sessionsUsing([shared], files, view.path)} editing={editingShared}
            onEditShared={onEditShared} onCopy={onCopy} onDrop={() => onMove({ kind: "drop_session_changes", entry: node.id })} />
        )}
        {entry && !unwritten && !checkpoint && (
          <Sharing group={node.group} instance={node.id} move={moves.find((move) => move.entry === node.id)}
            onMove={onMove} onUndo={() => onUndoMove(node.id)} />
        )}
        {node.keysUnknown && (
          <Alert color={node.keysAtLaunch ? "gray" : "orange"} title="Not all it reads and writes is known yet">
            <Text size="sm" style={{ overflowWrap: "anywhere" }}>{node.keysUnknown}</Text>
          </Alert>
        )}
        {node.orderUnknown && node.orderUnknown !== node.keysUnknown && !node.problems?.includes(node.orderUnknown) && (
          <Text size="sm" style={{ overflowWrap: "anywhere" }}>Order pending: {node.orderUnknown}</Text>
        )}
        {node.codeDeprecations && (
          <Alert color="orange" title="Deprecated in its code">
            {node.codeDeprecations.map((deprecation) => <Text key={deprecation} size="sm" style={{ overflowWrap: "anywhere" }}>{deprecation}.</Text>)}
            <Text size="sm">It still works.</Text>
          </Alert>
        )}
        {node.importedWith ? (
          <Group gap="xs" aria-label="Imported with">
            <Text size="sm" style={{ flex: 1, overflowWrap: "anywhere" }}>
              Imported with {node.importedWith}{checkpoint?.checkpoint && ` from ${checkpoint.checkpoint}`}. The checkpoint is chosen there.
            </Text>
            <Button size="xs" variant="light" onClick={onOpenImport}>Open {node.importedWith}</Button>
          </Group>
        ) : node.entry === undefined ? (
          <Text size="sm" c="dimmed">
            Not written in the session file, and no component of its name is in the catalog to edit it with.
          </Text>
        ) : (
          <fieldset disabled={!editable} aria-label="Values" style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <Form
              session={current.session}
              base={view.session}
              baseFile={view.path}
              components={current.components}
              catalog={catalog}
              problems={problems}
              overrides={overrides}
              selected={selected}
              root={checkpoint?.path}
              rootSchema={importSchema}
              onSelect={setSelected}
              onOverride={onOverride}
              onReset={onReset}
            />
          </fieldset>
        )}
        <Group justify={onRemove ? "space-between" : "flex-end"}>
          {onRemove && (
            <Button variant="light" color="red" onClick={onRemove}>
              {!checkpoint ? "Remove from the session" : together.length > 0 ? "Remove this component" : "Remove the import"}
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
  scope,
  plan,
  waiting,
  refused,
  saving,
  saveError,
  onSave,
  autoSave = false,
  onSaveWithoutHistory,
  reloadFailed,
  fixFirst = [],
  onDiscard,
  onReset,
  onUndoMove,
  includes = [],
  onUndoInclude,
  settingsFrom = null,
  onUndoSettings,
}: {
  overrides: Override[];
  moves: Move[];
  /** Shared files the session is about to include (all of each, or some of its components). */
  includes?: PendingInclude[];
  onUndoInclude?: (item: PendingInclude) => void;
  /** The shared file whose session settings move into every session taking them from it. */
  settingsFrom?: string | null;
  onUndoSettings?: () => void;
  /** Where a change is written: its shared file, or this session's own. */
  scope: (override: Override) => Scope;
  plan: Model<"SessionEditPlanView"> | undefined;
  waiting: boolean;
  refused: { message: string } | null;
  saving: boolean;
  saveError: Parameters<typeof ErrorPanel>[0]["error"] | null;
  onSave: () => void;
  /** Saved by itself: a failed save pauses it (Save says Retry). */
  autoSave?: boolean;
  /** Save it, recording nothing (offered when the history cannot record). */
  onSaveWithoutHistory?: () => void;
  /** Saved, but the session could not be read again: to read it again. */
  reloadFailed?: () => void;
  /** Components marked red: saved as they are, said so. */
  fixFirst?: string[];
  onDiscard: () => void;
  onReset: (address: string) => void;
  onUndoMove: (instance: string) => void;
}) {
  const [source, setSource] = useState(false);
  return (
    <Stack gap="sm">
      <List size="sm" spacing={6} aria-label="The changes">
        {overrides.map((override, index) => {
          const placed = plan?.placed.find((item) => item.change === index);
          const shared = scope(override) === "shared";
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
        {includes.map((item) => {
          const file = includedFile(item);
          const taken = typeof item === "string" ? null : item.components;
          return (
          <List.Item key={`include ${file} ${taken?.join(",") ?? ""}`}>
            <Group gap={6} wrap="nowrap" justify="space-between">
              <Text size="sm">
                includes <Code>{file}</Code>
                {taken && <Text span size="xs" c="dimmed">{" "}· only {taken.join(", ")}</Text>}
              </Text>
              <Button size="compact-xs" variant="subtle" onClick={() => onUndoInclude?.(item)} aria-label={`Undo including ${file}`}>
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
        {settingsFrom && (
          <List.Item>
            <Group gap={6} wrap="nowrap" justify="space-between">
              <Text size="sm">
                session settings moved out of <Code>{settingsFrom}</Code>
                <Text span size="xs" c="dimmed">
                  {" "}· {(plan?.placed[0]?.shared_with.length ?? 0) + 1} sessions
                </Text>
              </Text>
              <Button size="compact-xs" variant="subtle" onClick={onUndoSettings} aria-label="Undo moving the session settings">
                undo
              </Button>
            </Group>
          </List.Item>
        )}
      </List>
      {refused && (
        <Alert color="red" title="Could not check this edit">
          <Text size="sm">{issueSummary(refused.message)}</Text>
          <details><summary>Technical details</summary><Text size="xs">{refused.message}</Text></details>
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
            <div key={index}>
              <Text size="sm" c="red">{issueSummary(problem.message)}</Text>
              <details><summary>Technical details</summary><Text size="xs">{problem.message}</Text></details>
            </div>
          ))}
          {plan.checks.map((check) => (
            <Text key={check.session} size="sm" c={check.problems.length ? "red" : "teal"}>
              {check.session}: {check.problems.length ? check.problems.join("; ") : "checks"}
            </Text>
          ))}
        </Stack>
      )}
      {saveError && <ErrorPanel error={saveError} title="Nothing was saved" />}
      {saveError && autoSave && (
        <Text size="xs" c="dimmed">Auto-save is paused until a save succeeds or the changes are discarded.</Text>
      )}
      {reloadFailed && (
        <Alert color="orange" title="Saved, but the session could not be read again">
          <Group justify="space-between">
            <Text size="sm">The canvas shows the saved edit until the session is read again.</Text>
            <Button size="xs" variant="light" onClick={reloadFailed}>Read again</Button>
          </Group>
        </Alert>
      )}
      {plan?.writable && !waiting && (fixFirst.length > 0 || !plan.saveable) && (
        <Text size="sm" c="orange" aria-label="Saved with problems">
          You can save this unfinished session. Fix its issues before launching.
        </Text>
      )}
      <Group justify="space-between">
        <Switch size="xs" label="Show source" checked={source} onChange={(event) => setSource(event.currentTarget.checked)} />
        <Group gap="xs">
          <Button size="xs" variant="default" onClick={onDiscard} disabled={saving || reloadFailed !== undefined}>
            Discard
          </Button>
          {saveError && historyUnavailable(saveError) && onSaveWithoutHistory && (
            <Button size="xs" variant="light" onClick={onSaveWithoutHistory} disabled={saving || waiting || !plan?.writable}>
              Save without history
            </Button>
          )}
          <Button size="xs" leftSection={<ActionGlyph action="save" />} onClick={onSave} loading={saving} disabled={waiting || !plan?.writable || reloadFailed !== undefined}>
            {autoSave && saveError ? "Retry" : "Save"}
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

/** The changes one save wrote: taken out of the edit once the session is read again. */
interface SavedEdit {
  overrides: Override[];
  moves: Move[];
  includes: PendingInclude[];
  settingsFrom: string | null;
}

/** What an undo or redo of a saved change takes out of the edit: nothing (its files are read again). */
const NOTHING_SAVED: SavedEdit = { overrides: [], moves: [], includes: [], settingsFrom: null };

function Session({ view, onSaved, focus }: { view: ConfigView; onSaved: () => Promise<{ isError: boolean }>; focus?: string }) {
  const navigate = useNavigate();
  // The Changes panel: opened or closed by hand (null: as auto-save has it: closed while edits save by
  // themselves, open when they wait for Save or a save failed).
  const [changesOpen, setChangesOpen] = useState<boolean | null>(null);
  const [overrides, setOverrides] = useState<Override[]>([]);
  // The shared components (by their entry) whose shared file is edited here, once chosen: until the page is left.
  const [scopes, setScopes] = useState<Record<string, Scope>>({});
  // What is about to be changed of shared components, until it is said where (null: nothing asked).
  const [asking, setAsking] = useState<Changes | null>(null);
  const [moves, setMoves] = useState<Move[]>([]);
  // Shared component files the session is about to include (paths from the repository's root).
  const [includes, setIncludes] = useState<PendingInclude[]>([]);
  const [settingsFrom, setSettingsFrom] = useState<string | null>(null);
  const [addedFor, setAddedFor] = useState<Record<string, string>>({});
  const [history, setHistory] = useState<{ past: EditSnapshot[]; future: EditSnapshot[] }>({ past: [], future: [] });
  const [canvasRevision, setCanvasRevision] = useState(0);
  const [autoSave] = useAutoSavePreference();
  const [lastSave, setLastSave] = useState<LastSave | null>(null);
  // After a save: its edit stays drawn until the saved session's view and graph are both read again.
  // `from`: the view it was saved from, which the edit's requests keep until then (none asked again).
  const [reloading, setReloading] = useState<{ saved: SavedEdit; from: ConfigView; failed: boolean } | null>(null);
  // The edit as it is now, read once a save's reload ends (what was changed meanwhile is kept).
  const latest = useRef<SavedEdit>({ overrides, moves, includes, settingsFrom });
  latest.current = { overrides, moves, includes, settingsFrom };
  const checkpointQueued = useRef(false);
  const layoutKey = `naavik.canvas.v1:${view.path}`;
  const snapshot = (layout = localStorage.getItem(layoutKey)): EditSnapshot =>
    ({ overrides, scopes, moves, includes, settingsFrom, addedFor, layout });
  /** A click can change several fields; record its prior state only once. */
  const checkpoint = (layout?: string | null) => {
    if (checkpointQueued.current) return;
    checkpointQueued.current = true;
    queueMicrotask(() => { checkpointQueued.current = false; });
    const before = snapshot(layout);
    setHistory((items) => ({ past: [...items.past, before], future: [] }));
  };
  const restore = (saved: EditSnapshot) => {
    setOverrides(saved.overrides);
    setScopes(saved.scopes);
    setMoves(saved.moves);
    setIncludes(saved.includes);
    setSettingsFrom(saved.settingsFrom);
    setAddedFor(saved.addedFor);
    if (saved.layout === null) localStorage.removeItem(layoutKey);
    else localStorage.setItem(layoutKey, saved.layout);
    setCanvasRevision((value) => value + 1);
  };
  /** Undo the newest unsaved edit (in memory). */
  const undoEdit = () => {
    const previous = history.past.at(-1);
    if (!previous) return;
    const current = snapshot();
    setHistory({ past: history.past.slice(0, -1), future: [current, ...history.future] });
    restore(previous);
  };
  const redoEdit = () => {
    const next = history.future[0];
    if (!next) return;
    const current = snapshot();
    setHistory({ past: [...history.past, current], future: history.future.slice(1) });
    restore(next);
  };
  // The canvas is always editable (components added, wired, removed, roles bound); what is changed waits in Changes until saved.
  // The Insert picker (for a pin: its category, and the pin to wire the new component to).
  // `into`: a pin the inserted component is wired to; `role`: a role it fills.
  const [picker, setPicker] = useState<{ only?: Category; into?: { consumer: string; pin: string }; role?: string } | null>(null);
  const [roleOpen, setRoleOpen] = useState<string | null>(null);
  const [pinOpen, setPinOpen] = useState<{ consumer: string; pin: Pin } | null>(null);
  const [open, setOpen] = useState<CanvasNode | null>(null);
  // Launch or New mission asked while components need fixing: say which.
  // The canvas's list of errors and warnings, open (launching opens it while something stops the launch).
  const [issuesOpen, setIssuesOpen] = useState(false);
  const graph = useDomain("/api/v1/sessions/{path}/execution-graph", { params: { path: { path: view.path } } });
  const files = useDomain("/api/v1/config-graph", {});
  // The shared component files the session may include: its campaign's, and the repository's.
  const campaigns = useDomain("/api/v1/campaigns", {});
  const outside = useDomain("/api/v1/outside-campaigns", {});
  const sharedFiles = useMemo((): SharedFiles => {
    const campaign = campaigns.data?.find((item) => item.sessions.includes(view.path));
    return { campaign: campaign && { name: campaign.name, files: campaign.shared_components },
      repository: outside.data?.shared_components ?? [] };
  }, [campaigns.data, outside.data, view.path]);
  const { catalog } = useCatalog(view.session);
  const registered = useMemo(() => [...catalog.components.values()], [catalog]);
  const queries = useQueryClient();

  const sourcesFrom = reloading?.from ?? view;
  const sources = useMemo(() => sourcesFrom.sources.map(({ path, sha256 }) => ({ path, sha256 })), [sourcesFrom]);
  const edit = useMemo(() => ({ base_file: view.path, sources, overrides, includes }), [view, sources, overrides, includes]);
  // Taking a component out of the session is this session's, whatever file it comes from.
  const scope = (override: Override): Scope => (override.remove && override.path in scopes ? "this_session" : scopeOf(scopes, override.path));
  const request = useMemo(
    () => ({
      session_file: view.path,
      sources,
      // The overrides first: a placed change's index is its override's.
      changes: [...overrides.map((override) => ({ override, scope: scope(override) })), ...moves,
        ...includes.map((item) => (typeof item === "string" ? { kind: "include_shared" as const, file: item }
          : { kind: "include_shared" as const, ...item })),
        ...(settingsFrom ? [{ kind: "move_session_settings_into_sessions" as const, file: settingsFrom }] : [])],
    }),
    [view, sources, overrides, scopes, moves, includes, settingsFrom],
  );
  const settledEdit = useDebounced(edit, PLAN_AFTER_MS);
  const settledRequest = useDebounced(request, PLAN_AFTER_MS);
  const editing = overrides.length + includes.length > 0 && settledEdit.overrides.length + settledEdit.includes.length > 0;
  const resolved = useDomainPost("/api/v1/configs/resolve", editing ? settledEdit : null);
  const planned = useDomainPost("/api/v1/session-edits/plan", settledRequest.changes.length > 0 ? settledRequest : null);
  const save = useDomainChange("/api/v1/session-edits");
  const current = editing && resolved.data ? resolved.data : view;
  // The graph of the session the edit makes (the saved one's while the edit does not apply).
  const edited = useDomainPost("/api/v1/session-edits/execution-graph", editing ? settledEdit : null);
  const drawnGraph = editing && edited.data && resolved.data ? edited.data : graph.data;
  const drawnFrom = drawnGraph === graph.data ? view : current;
  // The saved session's graph not read: the canvas says so only while it would draw that graph (not an edit's).
  const graphError = drawnGraph === graph.data ? graph.error : null;

  const onOverride = (override: Override) => { checkpoint(); setOverrides((items) => withOverride(items, override)); };
  const onReset = (address: string) => { checkpoint(); setOverrides((items) => withoutOverride(items, address)); };
  const onMove = (move: Move) => { checkpoint(); setMoves((items) => [...items.filter((item) => item.entry !== move.entry), move]); };
  const shared = useMemo(() => sharedComponents(current, view.session, view.path), [current, view]);
  const copied = (instance: string) => moves.some((move) => move.kind === "stop_taking_component" && move.entry === instance);
  const editingShared = (item: SharedComponent) => !item.changedHere && scopes[item.entry] === "shared";
  /** Shared, and not said yet whether it is changed in its shared file or copied. */
  const undecided = (item: SharedComponent) => !copied(item.instance) && !editingShared(item);
  const changedShared = (changes: Changes) => [...shared.values()].filter((item) => undecided(item)
    && changes.overrides.some((override) => under(override.path, item.entry) && !(override.remove && override.path === item.entry)));
  const make = (changes: Changes) => {
    for (const override of changes.overrides) onOverride(override);
    for (const address of changes.resets) onReset(address);
  };
  /** Make `changes`, once it is said where those of a shared component go. */
  const apply = (changes: Changes) => {
    if (changedShared(changes).length === 0) make(changes);
    else setAsking((waiting) => (waiting ? mergedChanges(waiting, changes) : changes));
  };
  const editShared = (items: SharedComponent[]) =>
    setScopes((all) => ({ ...all, ...Object.fromEntries(items.map((item) => [item.entry, "shared" as const])) }));
  const copyHere = (items: SharedComponent[]) => {
    checkpoint();
    const entries = new Set(items.map((item) => item.entry));
    setScopes((all) => Object.fromEntries(Object.entries(all).filter(([entry]) => !entries.has(entry))));
    for (const item of items) onMove({ kind: "stop_taking_component", entry: item.instance });
  };
  // What the session gets without writing it (a default instance, or what a dependency pulls in):
  // where its entry goes once written, and the values it starts from.
  const imported = useMemo(() => new Set((drawnGraph?.imported ?? []).map(({ instance }) => instance)), [drawnGraph]);
  const unwritten = useMemo(() => {
    const written = new Set(current.components.map((item) => item.instance));
    return (drawnGraph?.nodes ?? []).flatMap((node) => {
      const listed = catalog.components.get(node.component);
      return !written.has(node.name) && !imported.has(node.name) && listed ? [{ instance: node.name, component: node.component,
        path: placeOf(listed, node.name, current.session).map(String), values: node.default_config ?? {} }] : [];
    });
  }, [current, drawnGraph, catalog, imported]);
  // The pins and roles of the session the edit makes, of what it writes and what it does not alike.
  const wiring = useMemo(() => {
    const written = new Set(current.components.map((item) => item.instance));
    const present = new Map((drawnGraph?.nodes ?? []).flatMap((node) => {
      const category = categoryOf(node.category);
      return !written.has(node.name) && category ? [[node.name, category] as const] : [];
    }));
    // An import not drawn is wired by the name of what it brings in, when that is known.
    const undrawn = undrawnImports(drawnGraph);
    for (const instance of undrawn.flatMap(namedBy)) present.set(instance, "resource");
    const recordedRoles = new Map((drawnGraph?.role_bindings ?? [])
      .filter(({ target }) => imported.has(target)).map(({ role, target }) => [role, target]));
    const result = wiringOf([...current.components, ...unwritten], current.session, catalog, present, recordedRoles);
    for (const edge of drawnGraph?.edges ?? []) {
      if (edge.kind !== "requires") continue;
      const pins = result.pins.get(edge.source) ?? [];
      // The graph draws the effective dependency. A pin inferred from the
      // session alone may still look unfilled when that same edge is wired.
      if (pins.some((pin) => pin.name === edge.asked)) {
        result.pins.set(edge.source, pins.map((pin) => pin.name !== edge.asked ? pin
          : { ...pin, filler: edge.target, state: pin.state === "unfilled" ? pin.role ? "role" : "auto" : pin.state }));
      } else {
        const category = result.categories.get(edge.target);
        if (category) result.pins.set(edge.source, [...pins, {
          name: edge.asked, category, local: true, description: null,
          state: imported.has(edge.source) ? "wired" : "auto", filler: edge.target,
        }]);
      }
    }
    if (drawnGraph) result.roles = rolesUsedIn(result.roles, drawnGraph);
    for (const [consumer, parts] of expectedParts(drawnGraph?.nodes ?? [], undrawn)) {
      result.pins.set(consumer, withExpected(result.pins.get(consumer) ?? [], parts));
    }
    // Filled by what an import that is not drawn brings in, its checkpoint not to be had (one a launch gives: nothing wrong).
    if (undrawn.length > 0) {
      const unread = new Set(undrawn.flatMap((preview) => (preview.problem ? namedBy(preview) : [])));
      const troubled = new Set(undrawn.flatMap((preview) => (preview.problem ? [preview.entry] : [])));
      const unavailable = (pin: Pin) => (pin.expectedFrom ? pin.expectedFrom.every((entry) => troubled.has(entry))
        : pin.filler !== null && (unread.has(pin.filler) || (troubled.size > 0 && !result.categories.has(pin.filler))));
      for (const [consumer, pins] of result.pins) result.pins.set(consumer, pins.map((pin) =>
        unavailable(pin) ? { ...pin, unavailable: true } : pin));
    }
    return result;
  }, [current, drawnGraph, catalog, imported, unwritten]);
  const importing = useMemo(() => ({
    query: catalogQuery(view.session),
    taken: new Set([...current.components.map((item) => item.instance), ...imported, ...undrawnImports(drawnGraph).flatMap(undrawnIds)]),
    campaign: sharedFiles.campaign?.name,
  }), [view.session, current.components, imported, drawnGraph, sharedFiles]);
  // Dependencies added from a pin, each for its consumer (the canvas draws them above it).
  const componentOf = (instance: string) => current.components.find((item) => item.instance === instance);
  /** The component a change is made to, its entry written first when it is not yet (from the values
   * it has); the same entry written again stays where it is, before what is changed under it. */
  const writing = (instance: string): SessionComponent | undefined => {
    const written = componentOf(instance);
    if (written) return written;
    const item = unwritten.find((each) => each.instance === instance);
    if (item) onOverride({ path: addressOf(item.path), value_yaml: JSON.stringify(item.values) });
    return item;
  };
  /** Add `component` under `instance` (named in the picker), else the first free name. */
  const insert = (component: CatalogComponent, instance?: string) => {
    const added = insertion(component, current.components, current.session, placeOf,
      instance === undefined ? freeInstanceName : () => instance);
    apply(added.changes);
    setAddedFor((items) => ({ ...items, [added.instance]: "" }));
    return added.instance;
  };
  // The registered component of an unfilled pin's name the session has no entry for: the planner does
  // not add one that needs a config, so the pin is left unfilled and this offers it first.
  const namedFiller = (() => {
    if (!pinOpen || pinOpen.pin.state !== "unfilled") return undefined;
    const listed = catalog.components.get(pinOpen.pin.name);
    return listed && categoryOf(listed.kind) === pinOpen.pin.category
      && !current.components.some((item) => item.instance === listed.name) ? listed : undefined;
  })();
  const canvasWiring: CanvasWiring = {
    wiring,
    onPin: (consumer, pin) => imported.has(consumer) ? openInstance(consumer) : setPinOpen({ consumer, pin }),
    onRole: setRoleOpen,
  };
  const nodeOfInstance = (id: string) => layout?.nodes.find((node) => node.id === id);
  /** The components `ids`, those imported with all that only they bring in, taken out of the session. */
  const takeOut = (ids: string[]) => {
    const previews = ids.flatMap((id) => nodeOfInstance(id)?.checkpointImport ?? []);
    if (previews.length > 0) {
      apply(importRemoval(view.session, current.session, current.components, previews, goneWith(drawnGraph, previews, ids)));
    }
    for (const id of ids) {
      const removed = componentOf(id);
      if (removed) apply(removal(view.session, current.session, current.components, removed));
    }
  };
  /** What the picker was opened for (a pin, a role) filled by `instance`, just added; drawn above what it was added for. */
  const fillAsked = (instance: string) => {
    const into = picker?.into && writing(picker.into.consumer);
    if (into) {
      apply(wire(into, picker!.into!.pin, instance));
      setAddedFor((items) => ({ ...items, [instance]: into.instance }));
    }
    if (picker?.role) apply(bindRole(view.session, picker.role, instance));
  };
  /** A move undone; a copy's changes with it (they are the copy's). */
  const onUndoMove = (instance: string) => {
    checkpoint();
    const entry = copied(instance) ? shared.get(instance)?.entry : undefined;
    setMoves((items) => items.filter((item) => item.entry !== instance));
    if (entry !== undefined) setOverrides((items) => items.filter((item) => !under(item.path, entry)));
  };
  const pending = overrides.length + moves.length + includes.length + (settingsFrom ? 1 : 0);
  const discard = () => {
    checkpoint();
    save.reset();
    setOverrides([]);
    setScopes({});
    setMoves([]);
    setIncludes([]);
    setSettingsFrom(null);
  };
  /** Read the saved session again, its view and graph together; then take what `saved` wrote out of the
   * edit. Until then the edit stays drawn; a failed read keeps it, to be read again. */
  const reload = async (saved: SavedEdit, from: ConfigView) => {
    setReloading({ saved, from, failed: false });
    for (const key of FILE_QUERIES) void queries.invalidateQueries({ queryKey: [key] });
    // Other sessions' graphs (a saved file may be shared): read again when next shown.
    void queries.invalidateQueries({ queryKey: ["/api/v1/sessions/{path}/execution-graph"], refetchType: "none" });
    const [read, drawn] = await Promise.all([onSaved(), graph.refetch()]);
    if (read.isError || drawn.isError) {
      setReloading({ saved, from, failed: true });
      return;
    }
    const now = latest.current;
    setOverrides(now.overrides.filter((item) => !saved.overrides.includes(item)));
    setMoves(now.moves.filter((item) => !saved.moves.includes(item)));
    setIncludes(now.includes.filter((file) => !saved.includes.includes(file)));
    setSettingsFrom(now.settingsFrom === saved.settingsFrom ? null : now.settingsFrom);
    setHistory({ past: [], future: [] });
    setReloading(null);
  };
  const onSave = (withoutHistory = false) => {
    const saved = { overrides, moves, includes, settingsFrom };
    const alsoChanged = new Set(planned.data?.placed.flatMap((item) => item.shared_with) ?? []).size;
    // Saved whatever the checks say: a session may be finished later.
    save.mutate({ ...request, allow_invalid_sessions: true, ...(withoutHistory ? { without_history: true } : {}) }, {
      onSuccess: (written) => {
        setLastSave({ at: new Date(), alsoChanged,
          historyProblem: written.find((item) => item.history_problem)?.history_problem ?? null });
        savedUndo.refresh();
        void reload(saved, view);
      },
    });
  };

  // The edit's components not drawn: only while the edit cannot be planned at all (drawn as last planned).
  const notDrawn = useMemo(
    () => (editing && drawnGraph ? current.components.filter((item) => !drawnGraph.nodes.some((node) => node.name === item.instance)) : []),
    [editing, drawnGraph, current],
  );
  // What is wrong with each component (the edit's, or the saved session's: saved to be finished later):
  // drawn red; launching and a new mission wait for it, saving says so.
  // The graph the session's own check planned: the saved one's, or the edit's once it is drawn.
  const plannedGraph = !editing ? graph.data : drawnGraph === edited.data ? drawnGraph : undefined;
  const faulty = useMemo(() => {
    if (editing && !resolved.data) return new Map<string, string[]>();
    const found = componentProblems(current.components, plannedGraph?.nodes ?? [], resolved.data?.problems ?? []);
    // What is no one component's (session_config, a session-wide binding, a name nothing is registered under): the settings'.
    // Session settings a shared file sets: the session's own, so launching waits for them too.
    const settings = [...(plannedGraph?.problems ?? []), ...current.launch_problems.map((problem) => problem.message)];
    if (settings.length) found.set(SETTINGS, settings);
    for (const preview of undrawnImports(plannedGraph)) {
      if (preview.refused && preview.problem) for (const id of undrawnIds(preview)) found.set(id, [preview.problem]);
    }
    for (const item of notDrawn) {
      if (found.has(item.instance)) continue;
      found.set(item.instance, [catalog.components.has(item.component)
        ? "the edit cannot be planned yet" : `no component named ${item.component} is registered`]);
    }
    return found;
  }, [editing, resolved.data, current, plannedGraph, notDrawn, catalog]);
  const layout = useMemo(
    () =>
      drawnGraph
        ? canvasLayout({
            graph: drawnGraph,
            base: drawnFrom.session,
            savedBase: view.session,
            sessionFile: view.path,
            components: drawnFrom.components,
            shared: drawnFrom.shared,
            files: files.data,
            changed: overrides.map((override) => override.path),
            // What is wrong with each component; the unfilled roles; the pins.
            problemsOf: faulty,
            roleOf: wiring.roleOf,
            unfilledRoles: wiring.roles.filter((role) => !role.filler && role.used).map(({ name, category }) => ({ name, category,
              neededBy: [...wiring.pins].filter(([, pins]) => pins.some((pin) => pin.role === name)).map(([consumer]) => consumer) })),
            importWires: importWiresOf(wiring, undrawnImports(drawnGraph)),
            pinsOf: new Map([...wiring.pins].map(([instance, pins]) => [instance, pins.map((pin) => pin.name)])),
          })
        : null,
    [drawnGraph, drawnFrom, view.path, view.session, files.data, overrides, faulty, wiring],
  );
  /** What a red component is called where it is listed to be fixed. */
  const fixName = (instance: string) => {
    if (instance === SETTINGS) return "session settings";
    const preview = undrawnImports(plannedGraph).find((item) => undrawnIds(item).includes(instance));
    return preview ? undrawnLabel(preview, instance) : instance;
  };
  // A component opened by its instance: its node, or (not drawn) one standing for it.
  const openInstance = (instance: string) => {
    const drawn = instance === SETTINGS ? layout?.settings : layout?.nodes.find((item) => item.id === instance);
    const item = current.components.find((component) => component.instance === instance);
    if (drawn) setOpen(drawn);
    else if (item) setOpen({ id: instance, kind: categoryOf(catalog.components.get(item.component)?.kind) ?? "resource",
      label: instance, component: item.component, group: "own", entry: item.path, changed: 0, x: 0, y: 0, width: 0, height: 0 });
  };
  // The component open in its dialog, as drawn now (written since it was opened, say); one not written:
  // its entry as it would be, with the values it starts from.
  const focused = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (focus === focused.current) return;
    if (!focus) {
      focused.current = undefined;
      return;
    }
    const node = layout?.nodes.find((item) => item.id === focus);
    if (node) {
      focused.current = focus;
      setOpen(node);
    }
  }, [focus, layout]);
  // One of an import, called otherwise since (its suffix was changed): the one of that component, else another of it.
  const ofItsImport = open?.checkpointImport ? layout?.nodes.filter((item) => item.checkpointImport && !item.importedWith
    && item.checkpointImport.entry === open.checkpointImport?.entry) ?? [] : [];
  const openNode = open && ((open.id === SETTINGS ? layout?.settings : layout?.nodes.find((item) => item.id === open.id)
    ?? ofItsImport.find((item) => item.component === open.component) ?? ofItsImport[0]) ?? open);
  const openEntry = useMemo(() => {
    const item = openNode && !openNode.entry ? unwritten.find((each) => each.instance === openNode.id) : undefined;
    if (!openNode || !item) return undefined;
    return {
      node: { ...openNode, entry: item.path },
      current: { session: withNodeAt(current.session, item.path, nodeOf(item.values)), components: [...current.components, item] },
    };
  }, [openNode, unwritten, current]);
  const waiting = request !== settledRequest || planned.isFetching;
  const saving = save.isPending || (reloading !== null && !reloading.failed);
  // Why what is done to the file on disk (undone, renamed, duplicated, deleted) waits.
  const unsettled = saving || reloading !== null ? "Waiting for the save to finish" : pending > 0 ? "Save or discard the changes first" : null;
  // Saved changes are undone through the history once no unsaved edit is on top (they survive reloads).
  const savedUndo = useSavedUndo("session-configs", view.path, () => reload(NOTHING_SAVED, view),
    unsettled);
  const canUndo = history.past.length > 0 || savedUndo.canUndo;
  const canRedo = history.future.length > 0 || (history.past.length === 0 && savedUndo.canRedo);
  const undo = () => { if (history.past.length) undoEdit(); else if (savedUndo.canUndo) savedUndo.undo(); };
  const redo = () => { if (history.future.length) redoEdit(); else if (canRedo) savedUndo.redo(); };
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.isContentEditable || target?.closest("input, textarea, [role='textbox']")) return;
      const back = event.key.toLowerCase() === "z" && !event.shiftKey;
      const forward = (event.key.toLowerCase() === "z" && event.shiftKey) || event.key.toLowerCase() === "y";
      if (back && canUndo) { event.preventDefault(); undo(); }
      else if (forward && canRedo) { event.preventDefault(); redo(); }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  });
  // Saved by itself once its plan is back and writable (a session may be finished later); a failed save
  // pauses it; an undo or redo of a saved change runs alone.
  useAutoSave(settledRequest, autoSave && pending > 0 && !waiting && !planned.error && Boolean(planned.data?.writable)
    && !save.isPending && !save.isError && reloading === null && !savedUndo.stepping, () => onSave());
  const review = pending === 0 ? null : (
      <Review
        overrides={overrides}
        moves={moves}
        scope={scope}
        plan={planned.error ? undefined : planned.data}
        waiting={waiting}
        refused={planned.error}
        saving={saving}
        saveError={save.error}
        onSave={() => onSave()}
        autoSave={autoSave}
        onSaveWithoutHistory={() => onSave(true)}
        reloadFailed={reloading?.failed ? () => void reload(reloading.saved, reloading.from) : undefined}
        fixFirst={[...faulty.keys()].map(fixName)}
        onDiscard={discard}
        onReset={onReset}
        onUndoMove={onUndoMove}
        includes={includes}
        onUndoInclude={(undone) => { checkpoint(); setIncludes((items) => items.filter((item) => item !== undone)); }}
        settingsFrom={settingsFrom}
        onUndoSettings={() => { checkpoint(); setSettingsFrom(null); }}
      />
  );
  // Shared files that set this session's settings (the problem's file): each moved into the sessions in one save.
  const settingsShared = new Map<string, string[]>();
  for (const { location } of view.launch_problems) {
    if (location?.file) settingsShared.set(location.file, [...settingsShared.get(location.file) ?? [], String(location.path[0])]);
  }
  const sharedSettings = settingsFrom || settingsShared.size === 0 ? null : (
    <Alert color="orange" title="Session settings in a shared file" aria-label="Session settings in a shared file">
      <Stack gap="xs">
        {[...settingsShared].map(([file, keys]) => (
          <Stack key={file} gap={4}>
            <Text size="sm">
              <Code>{file}</Code> sets <Code>{keys.join(", ")}</Code>. A shared file holds only components, so
              this session cannot launch until these session settings move into the sessions that include it.
            </Text>
            <Button size="xs" variant="light" onClick={() => { checkpoint(); setSettingsFrom(file); }}>
              Move session settings into the sessions
            </Button>
          </Stack>
        ))}
      </Stack>
    </Alert>
  );
  const problems = [...(planned.data?.problems ?? []), ...(planned.error?.problems ?? [])];
  // What the canvas's status lists. Errors, which stop the launch: each red component's (the session
  // settings' too), the edit's own (it cannot be drawn, its check refused it or found a problem no
  // component has). Warnings: a checkpoint import whose checkpoint is not there yet, and each
  // dependency on what it would bring (known when the session is built; a launch does not wait for it).
  // Not checked: an import whose checkpoint a launch gives, with nothing wrong.
  const editError = editing && edited.error ? String((edited.error as { message?: string }).message ?? edited.error) : null;
  const issues: Issue[] = [...faulty].flatMap(([instance, messages]) => {
    // A refused import is red on each component it names, and said once.
    const refused = undrawnImports(plannedGraph).find((preview) => preview.refused && undrawnIds(preview).includes(instance));
    if (refused && undrawnIds(refused)[0] !== instance) return [];
    return messages.map((message) => ({ severity: "error" as const, subject: refused ? undrawnTitle(refused) : fixName(instance), message,
      onOpen: () => openInstance(instance) }));
  });
  const listed = new Set(issues.map((issue) => issue.message));
  const ofTheEdit = (summary: string, message: string) => {
    // A component's error the edit's check says too, with what more it knows (what needed a refused import).
    if ([...listed].some((known) => message.startsWith(known))) return;
    listed.add(message);
    issues.push({ severity: "error", subject: "this edit", message: summary, details: message });
  };
  if (editError) ofTheEdit(`The canvas shows the last drawing it could make: ${issueSummary(editError)}`, editError);
  if (pending > 0) {
    for (const problem of problems) ofTheEdit(issueSummary(problem.message), problem.message);
    if (planned.error && !planned.error.problems.length) ofTheEdit(`Could not check this edit: ${issueSummary(planned.error.message)}`, planned.error.message);
  }
  for (const node of plannedGraph?.nodes ?? []) {
    for (const message of [...(node.unavailable ?? []), ...(node.config_deprecations ?? []), ...(node.code_deprecations ?? [])]) {
      issues.push({ severity: "warning", subject: fixName(node.name), message, onOpen: () => openInstance(node.name) });
    }
    // Where its settings are refused, that is the error to fix first.
    if (node.keys_unknown && !node.config_problem) {
      issues.push({ severity: node.keys_at_launch ? "unchecked" : "warning", subject: fixName(node.name), message: node.keys_unknown,
        onOpen: () => openInstance(node.name) });
    }
  }
  // What an import whose checkpoint a launch gives is expected to bring (none of them to be had: warned of above).
  const importTitles = new Map(undrawnImports(plannedGraph).map((preview) => [preview.entry, undrawnTitle(preview)]));
  const troubledImports = new Set(undrawnImports(plannedGraph).flatMap((preview) => (preview.problem ? [preview.entry] : [])));
  for (const [consumer, parts] of expectedParts(plannedGraph?.nodes ?? [], undrawnImports(plannedGraph))) {
    for (const part of parts.filter((item) => item.imports.some((entry) => !troubledImports.has(entry)))) {
      issues.push({ severity: "unchecked", subject: fixName(consumer), onOpen: () => openInstance(consumer),
        message: `Not checked here: ${part.asked} uses ${part.target}, expected from ${part.imports.map((entry) => importTitles.get(entry) ?? entry).join(" or ")}. If that is not what brings it, choose another component.` });
    }
  }
  // Said once for an import, whatever it names.
  const saidOf = new Set<string>();
  for (const node of layout?.nodes ?? []) {
    const preview = node.checkpointImport;
    if (!preview || saidOf.has(preview.entry)) continue;
    const { problem, at_launch, refused } = preview;
    if (!problem && !at_launch) continue;
    saidOf.add(preview.entry);
    const subject = undrawnTitle(preview);
    if (problem && !refused) issues.push({ severity: "warning", subject, message: problem, onOpen: () => setOpen(node) });
    if (at_launch) issues.push({ severity: "unchecked", subject, message: `Not checked here: ${at_launch}.`, onOpen: () => setOpen(node) });
  }
  // While a change is still being checked, saved or read again, the status keeps what it last knew.
  const shownIssues = useHeldWhile(issues, edit !== settledEdit || waiting || resolved.isFetching || edited.isFetching
    || graph.isFetching || saving);
  const changesShown = changesOpen ?? (!autoSave || save.isError);
  // Opened or closed by hand for one edit: the next starts as auto-save has it.
  useEffect(() => {
    if (pending === 0) setChangesOpen(null);
  }, [pending]);
  // An edit not saved yet: leaving the page, or closing its tab, asks first.
  const leaving = useUnsavedChanges(pending > 0);

  // Launched by itself from here: its generated mission file, with its launches.
  const generated = useGeneratedMissionFiles();
  // One thin bar: back to its campaign, which session, launching it, and (icons, named on hover)
  // where else it opens.
  const campaign = campaignOf(campaigns.data ?? [], view.path);
  const back = campaign ? `Back to campaign ${campaign.name}` : "Back to campaigns";
  const bar = (
    <>
      <Tooltip label={back}>
        {campaign ? (
          <ActionIconLink to="/campaigns/$campaign" params={{ campaign: campaign.name }} search={{ tab: "sessions" }} variant="subtle" size="sm" aria-label={back}>
            <ActionGlyph action="back" size={16} />
          </ActionIconLink>
        ) : (
          <ActionIconLink to="/campaigns" variant="subtle" size="sm" aria-label={back}>
            <ActionGlyph action="back" size={16} />
          </ActionIconLink>
        )}
      </Tooltip>
      <Tooltip label={view.path.replace(/^.*\//, "")} openDelay={300}>
        <Title order={5} style={{ width: 190, flexShrink: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {view.path.replace(/^.*\//, "").replace(/\.ya?ml$/, "")}
        </Title>
      </Tooltip>
      <Tooltip label={view.path} openDelay={300}>
        <Text size="xs" c="dimmed" ff="monospace" truncate style={{ width: 260, flexShrink: 1, minWidth: 40 }}>
          {view.path}
        </Text>
      </Tooltip>
      <RenameFile path={view.path}
        disabled={unsettled}
        onRenamed={(path) => void navigate({ to: "/sessions/$", params: { _splat: path }, replace: true })} />
      <DuplicateSession path={view.path} disabled={unsettled}
        onDuplicated={(path) => void navigate({ to: "/sessions/$", params: { _splat: path } })} />
      <DeleteButton targets={{ files: [view.path] }} label={fileName(view.path)}
        disabled={unsettled}
        onDeleted={() => void navigate({ to: "/configs", replace: true })} />
      <LocalGraphButton around={fileNodeId(view.path)} name={fileName(view.path)} />
      {graph.data && (
        <Badge size="sm" variant="light" tt="none">
          {graph.data.session_type}
        </Badge>
      )}
      {faulty.size > 0 ? (
        <Tooltip label="Launch">
          <ActionIcon variant="filled" size="sm" aria-label="Launch" onClick={() => setIssuesOpen(true)}>
            <ActionGlyph action="launch" size={16} />
          </ActionIcon>
        </Tooltip>
      ) : (
        <LaunchSession edit={edit} disabled={problems.length > 0 || Boolean(graph.error)} iconOnly />
      )}
      <Tooltip label="Insert">
        <ActionIcon size="sm" variant="light" aria-label="Insert" onClick={() => setPicker({})}>
          <ActionGlyph action="insert" size={16} />
        </ActionIcon>
      </Tooltip>
      <Button size="compact-xs" variant="subtle" onClick={() => setChangesOpen(!changesShown)}
        aria-expanded={pending > 0 && changesShown} style={{ flexShrink: 0 }}>
        {pending ? `Changes · ${pending}` : "No changes"}
      </Button>
      <SaveStatus saving={saving} failed={save.isError} last={lastSave} />
      <HistoryButton kind="session-configs" file={view.path} onRestored={() => { savedUndo.refresh(); return reload(NOTHING_SAVED, view); }}
        disabled={unsettled} />
      <AutoSaveSwitch />
      <Tooltip label={history.past.length ? "Undo" : savedUndo.undoLabel}>
        <ActionIcon size="sm" variant="subtle" aria-label="Undo" onClick={undo} disabled={!canUndo} loading={savedUndo.stepping}><ActionGlyph action="undo" size={16} /></ActionIcon>
      </Tooltip>
      <Tooltip label={history.future.length ? "Redo" : savedUndo.redoLabel}>
        <ActionIcon size="sm" variant="subtle" aria-label="Redo" onClick={redo} disabled={!canRedo}><ActionGlyph action="redo" size={16} /></ActionIcon>
      </Tooltip>
      <Tooltip label="New mission from it">
        {faulty.size > 0 ? (
          <ActionIcon variant="subtle" size="sm" aria-label="New mission from it" onClick={() => setIssuesOpen(true)}>
            <ActionGlyph action="newMission" size={16} />
          </ActionIcon>
        ) : (
          <ActionIconLink to="/missions/new" search={{ from: view.path, openedFrom: "session" }} variant="subtle" size="sm" aria-label="New mission from it">
            <ActionGlyph action="newMission" size={16} />
          </ActionIconLink>
        )}
      </Tooltip>
      <Tooltip label="Edit as fields">
        <ActionIconLink to="/configs/$" params={{ _splat: view.path }} variant="subtle" size="sm" aria-label="Edit as fields">
          <IconForms size={16} />
        </ActionIconLink>
      </Tooltip>
      {generated.has(view.path) && (
        <Tooltip label="Its generated mission and launches">
          <ActionIconLink to="/missions/$" params={{ _splat: view.path }} variant="subtle" size="sm" aria-label="Its generated mission and launches">
            <ActionGlyph action="history" size={16} />
          </ActionIconLink>
        </Tooltip>
      )}
    </>
  );

  return (
    <Stack h="100%" gap={4}>
      {leaving}
      {savedUndo.error && (
        <Stack gap={2} aria-label="Why it was not undone">
          <ErrorPanel error={savedUndo.error} title="Nothing was undone or redone" />
          <Group justify="flex-end"><Button size="compact-xs" variant="subtle" onClick={savedUndo.clearError}>Dismiss</Button></Group>
        </Stack>
      )}
      {graphError ? (
        <>
          <Group gap="sm">{bar}</Group>
          <Alert color="red" title="Could not open the canvas">
            <Text size="sm">{issueSummary(graphError.message)}</Text>
            {(issueSummary(graphError.message) !== graphError.message || graphError.problems.length > 0) && (
              <details><summary>Technical details</summary>
                {issueSummary(graphError.message) !== graphError.message && <Text size="xs">{graphError.message}</Text>}
                {graphError.problems.map((problem, index) => <Text key={index} size="xs">{problem.message}</Text>)}
              </details>
            )}
          </Alert>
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
          <Group align="stretch" wrap="nowrap" style={{ flex: 1, minHeight: 0 }}>
          <div style={{ flex: 1, minWidth: 0 }}><SessionCanvas key={canvasRevision} session={view.path} nodes={layout.nodes} edges={layout.edges} settings={layout.settings} onOpen={(node) => (node.kind === "role" && node.role ? setRoleOpen(node.role) : setOpen(node))} bar={bar}
            wiring={canvasWiring}
            addedFor={addedFor}
            issues={{ issues: shownIssues, opened: issuesOpen, onToggle: () => setIssuesOpen((opened) => !opened), footer: sharedSettings }}
            onLayoutAction={(before) => checkpoint(before)}
            onWire={(filler, consumer, pin) => {
              const into = writing(consumer);
              if (into) apply(wire(into, pin, filler));
            }}
            onRemove={takeOut} /></div>
          {review && changesShown && <Paper component="section" aria-label="Changes" withBorder p="sm"
            style={{ width: 340, overflowY: "auto", flexShrink: 0 }}>{review}</Paper>}
          </Group>
        </Suspense>
      )}
      {open && (
        <ComponentDialog
          key={open.id}
          node={openEntry?.node ?? openNode!}
          unwritten={openEntry !== undefined}
          recordedPins={imported.has(open.id) ? wiring.pins.get(open.id) : undefined}
          neededBy={openEntry === undefined ? undefined : [...wiring.pins].flatMap(([consumer, pins]) => (imported.has(consumer) ? []
            : pins.filter((pin) => pin.filler === open.id).map((pin) => ({ consumer, pin, onReplace: () => {
              setOpen(null);
              setPinOpen({ consumer, pin });
            } }))))}
          view={view}
          current={openEntry?.current ?? current}
          files={files.data}
          catalog={catalog}
          overrides={overrides}
          shared={shared.get(open.id)}
          editable={!shared.has(open.id) || !undecided(shared.get(open.id)!)}
          editingShared={shared.has(open.id) && editingShared(shared.get(open.id)!)}
          onEditShared={() => editShared([shared.get(open.id)!])}
          onCopy={() => copyHere([shared.get(open.id)!])}
          problems={problems}
          moves={moves}
          onOverride={openEntry ? (override) => {
            writing(open.id);
            onOverride(override);
          } : onOverride}
          onReset={onReset}
          onMove={onMove}
          onUndoMove={onUndoMove}
          onRemove={open.entry && (componentOf(open.id) || (openNode?.checkpointImport?.path.length ?? 0) > 1) ? () => {
            takeOut([openNode!.id]);
            setOpen(null);
          } : undefined}
          onNameImport={openNode?.checkpointImport && isLabelled(openNode.checkpointImport) ? (component) => {
            const named = importNamed(view.session, current.session, openNode.checkpointImport!, component);
            apply(named.changes);
            setAddedFor((items) => ({ ...items, [named.instance]: "" }));
            setOpen(null);
          } : undefined}
          onOpenImport={() => openInstance(openNode!.importedWith!)}
          onClose={() => setOpen(null)}
        />
      )}
      {asking && (
        <AskShared
          items={changedShared(asking)}
          sessions={sessionsUsing(changedShared(asking), files.data, view.path)}
          onEditShared={() => { editShared(changedShared(asking)); make(asking); setAsking(null); }}
          onCopy={() => { copyHere(changedShared(asking)); make(asking); setAsking(null); }}
          onDrop={() => {
            for (const item of changedShared(asking)) if (item.changedHere) onMove({ kind: "drop_session_changes", entry: item.instance });
            setAsking(null);
          }}
          onCancel={() => setAsking(null)}
        />
      )}
      <InsertPicker
        opened={picker !== null}
        catalog={registered}
        unavailable={catalog.unavailable}
        elsewhere={catalog.elsewhere}
        only={picker?.only}
        shared={sharedFiles}
        included={new Set([...view.sources.map((source) => source.path), ...includes.map(includedFile)])}
        onPickShared={(file, instance, taken) => {
          checkpoint();
          setIncludes((items) => (items.some((item) => includedFile(item) === file) ? items
            : [...items, taken ? { file, components: taken } : file]));
          if (instance) fillAsked(instance);
          setPicker(null);
        }}
        onClose={() => setPicker(null)}
        components={current.components}
        onPick={(component, named) => {
          fillAsked(insert(component, named));
          setPicker(null);
        }}
        importing={importing}
        onImport={(added) => {
          const { instances, changes } = importInsertion(current.session, added);
          apply(changes);
          setAddedFor((items) => ({ ...items, ...Object.fromEntries(instances.map((instance) => [instance, ""])) }));
          fillAsked(instances[0]!);
          setPicker(null);
        }}
      />
      {roleOpen && (
        <RoleDialog
          role={roleOpen}
          wiring={wiring}
          onClose={() => setRoleOpen(null)}
          onFill={(filler) => {
            apply(bindRole(view.session, roleOpen, filler));
            setRoleOpen(null);
          }}
          describe={(instance) => {
            const component = componentOf(instance)?.component ?? nodeOfInstance(instance)?.component;
            return component === undefined ? undefined : { component, summary: catalog.components.get(component)?.summary };
          }}
          onUnbind={() => {
            apply(bindRole(view.session, roleOpen, null));
            setRoleOpen(null);
          }}
          onInsert={() => {
            const category = wiring.roles.find((item) => item.name === roleOpen)?.category;
            setPicker({ only: category, role: roleOpen });
            setRoleOpen(null);
          }}
        />
      )}
      {pinOpen && (
        <PinDialog
          consumer={pinOpen.consumer}
          pin={pinOpen.pin}
          wiring={wiring}
          named={namedFiller && { component: namedFiller.name,
            needs: (namedFiller.config_schema as Schema | undefined)?.required ?? [] }}
          onAddNamed={namedFiller && (() => {
            const instance = insert(namedFiller);
            const into = writing(pinOpen.consumer);
            if (into) {
              if (instance !== pinOpen.pin.name) apply(wire(into, pinOpen.pin.name, instance));
              setAddedFor((items) => ({ ...items, [instance]: into.instance }));
            }
            setOpen({ id: instance, kind: categoryOf(namedFiller.kind) ?? "resource", label: instance,
              component: namedFiller.name, group: "own", entry: placeOf(namedFiller, instance, current.session),
              changed: 0, x: 0, y: 0, width: 0, height: 0 });
            setPinOpen(null);
          })}
          onClose={() => setPinOpen(null)}
          onWire={(filler) => {
            const into = writing(pinOpen.consumer);
            if (into) apply(wire(into, pinOpen.pin.name, filler));
            setPinOpen(null);
          }}
          onBindRole={(filler) => {
            apply(bindRole(view.session, pinOpen.pin.name, filler));
            setPinOpen(null);
          }}
          onUnwire={() => {
            const into = componentOf(pinOpen.consumer);
            if (into) apply(unwire(view.session, into, pinOpen.pin.name));
            setPinOpen(null);
          }}
          onInsert={() => {
            setPicker({ only: pinOpen.pin.category, into: { consumer: pinOpen.consumer, pin: pinOpen.pin.name } });
            setPinOpen(null);
          }}
        />
      )}
    </Stack>
  );
}

export function SessionPage({ file, focus }: { file: string; focus?: string }) {
  const view = useDomain("/api/v1/configs/{path}", { params: { path: { path: file } } }, { refetchOnWindowFocus: false });
  return <Loading query={view}>{(data) => hasSessionConfig(data.session)
    ? <Session view={data} focus={focus} onSaved={() => view.refetch()} />
    : <Navigate to="/component-files/$" params={{ _splat: data.path }} search={{ focus }} replace />
  }</Loading>;
}
