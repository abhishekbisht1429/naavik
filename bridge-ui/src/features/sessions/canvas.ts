/** The session canvas, laid out. Pure, so it is tested apart from the
 * drawing (`SessionCanvas`).
 *
 * Top to bottom: the hooks that run only around
 * the session; a panel per group of the other components -- **This
 * session** first, above the steps (with what the session gets without
 * writing it: a default instance, or what a dependency pulls in), then
 * **Shared** (their entry comes from a file this session includes) --
 * each laid out in layers by what needs what
 * (what is needed above what needs it); then the iteration: the steps in
 * the order they run, inside a frame per iteration hook -- the outermost
 * is the hook whose `pre_iteration_callback` runs first and
 * `post_iteration_callback` last (the engine calls them in one order, then
 * its reverse) -- the frames of one tier inside a band naming it.
 *
 * A step reading a key from the step just before it says so on the arrow
 * between them; a read from further away runs on a track of its own right
 * of the steps (two reads share a track only where they do not meet), its
 * label in a gap between steps made tall enough for every label in it.
 * Positions are absolute; `parent` is the node a node is drawn inside. */

import dagre from "@dagrejs/dagre";

import type { Model } from "../../api/models";
import { bundled, byBundle, endsAt, type KeyLine, keyLines, type KeyPair, type Rows } from "./keylines";
import { framesCrossed, type Rect, routeWires, type Wire } from "./orthogonal";
import { type FlankSide, gapFor, LINE_GAP, type LaneLink, type Link, type PanelShape, type Point, routeEdges, type SideLink, spread, type Stub } from "./routes";
import { IMPORT_FROM } from "../configs/catalog";
import { addressOf, componentAt, type ConfigNode, nodeAt, type Path, type Problem, type SessionComponent, type SharedIn } from "../configs/session";

export type ExecutionGraph = Model<"ExecutionGraphView">;
export type ConfigFileGraph = Model<"ConfigFileGraphView">;

export type Group = "shared" | "own";

export const GROUP_TITLES: Record<Group, string> = {
  shared: "Shared",
  own: "This session",
};

export type CanvasKind = "settings" | "step" | "hook" | "session-hook" | "tier" | "panel" | "resource" | "role" | "run-order";

/** The run order ribbon's id: a node behind the steps' cards, which it cuts. */
export const RUN_ORDER = "run-order-ribbon";

/** A step's place on the run order ribbon: its number (null: its order is
 * pending, `reason` says why), its middle at `y` from the ribbon's top, `height` tall (its card's). */
export interface RunMarker {
  step: string;
  number: number | null;
  y: number;
  height: number;
  reason?: string;
  /** The step is drawn red: its number is ringed red. */
  problem?: boolean;
}

export interface CanvasNode {
  id: string;
  kind: CanvasKind;
  label: string;
  /** The registered component (none for settings, a tier or a panel). */
  component?: string;
  group?: Group;
  /** Where its entry is in the session (none: a framework default). */
  entry?: Path;
  /** The file its entry comes from, when another (a shared one). */
  origin?: string;
  checkpointImport?: ImportPreview;
  /** Only brought in with that import: the instance the import names, where its checkpoint is chosen (it has no `entry`). */
  importedWith?: string;
  /** An import that is drawn: the config its checkpoint restores it with (null: not readable here). */
  importedConfig?: Record<string, unknown> | null;
  /** How many other sessions share that file. */
  sharedWith?: number;
  /** A shared component the session's own file sets values of too. */
  changedHere?: boolean;
  /** How many of its values the edit changes. */
  changed: number;
  /** Why keys it reads or writes are not known before it is built. */
  keysUnknown?: string | null;
  /** Nothing is wrong then: a launch gives the settings they depend on. */
  keysAtLaunch?: boolean;
  /** Why the planner cannot place this step yet. */
  orderUnknown?: string | null;
  /** A step's own place on the run order ribbon (its card's cut). */
  marker?: RunMarker;
  /** The run order ribbon's places, a step each, in run order (the pending ones last). */
  markers?: RunMarker[];
  /** A hook's tier (`outermost`, `default`); a tier band's own. */
  tier?: string | null;
  /** The node it is drawn inside (and cannot be dragged out of). */
  parent?: string;
  /** The role this component fills (or, for an unfilled role's node, is). */
  role?: string;
  /** How many input pins it has (its declared dependencies). */
  pins?: number;
  /** Where each of its "needs" pins is, by the dependency's name, from its top left. */
  pinPoints?: { name: string; side: Side; x: number; y: number }[];
  /** Where each line out of it starts (`to`: the component and dependency it goes to), and its
   * spare output (no `to`): what a new line is dragged from. */
  outPoints?: { to?: { consumer: string; pin: string }; side: Side; x: number; y: number }[];
  /** How tall a hook frame's before tab is (`FRAME_HEAD` when none). */
  head?: number;
  /** Its key pins, where they are in it: the keys it writes (`writes`) to the readers of just those (`with`), or reads
   * from one writer; with no `with`, the keys it writes that nothing reads, or a key it reads that
   * nothing writes (`missing`), or that a component whose keys are not known may write. */
  keyPins?: { x: number; y: number; writes: boolean; keys: string[]; with?: string; missing?: boolean }[];
  /** A default instance the session does not write: the values it gets
   * (its entry, once written, starts from them). */
  defaultConfig?: Record<string, unknown>;
  /** What is wrong with it (its values refused, a value that does not apply): drawn red. */
  problems?: string[];
  /** The deprecated keys its config writes, each with what to do instead: nothing is wrong with it yet. */
  deprecations?: string[];
  /** What is deprecated in its code, each with what to do instead. */
  codeDeprecations?: string[];
  x: number;
  y: number;
  width: number;
  height: number;
}

export type EdgeKind = "reads" | "requires" | "wraps" | "companion";
export type Side = "top" | "bottom" | "left" | "right";

/** The run order ribbon: its width, the cards' tab left of it, the room its title takes above the
 * first card, and how far it goes on under the last. */
export const RIBBON_WIDTH = 44;
export const RIBBON_TAB = 28;
export const RIBBON_TITLE = 34;
const RIBBON_TAIL = 10;
/** The least between two pins along one side (from middle to middle). */
const PIN_PITCH = LINE_GAP;

/** A key line's track beside the steps: `TRACK_START + track * TRACK_GAP` right of them. */
export const TRACK_START = 22;
export const TRACK_GAP = 16;
/** How far apart the lines leaving (or reaching) one box run across. */
const KEY_LEVEL = LINE_GAP;

export interface CanvasEdge {
  id: string;
  source: string;
  target: string;
  kind: EdgeKind;
  /** Where it leaves its source and reaches its target. */
  from: Side;
  to: Side;
  label?: string;
  /** The keys a "reads" line passes on (from its writer to its reader). */
  keys?: string[];
  /** The lines of the same keys from one writer: one line, split off to each reader. */
  bundle?: string;
  /** Its own path, apart from every other routed edge (see `routes`). */
  route?: Point[];
  /** Drawn only when asked for. */
  onRequest: boolean;
  /** A "needs" edge's dependency, as its consumer declares it (its pin's name). */
  asked?: string;
  /** From an import expected to bring what is needed, its checkpoint not read here: drawn dashed. */
  expected?: boolean;
  /** Drawn only while one of its ends is pointed at: a hook's reads from
   * the steps it wraps, and a hook wrapping another (the frames show it). */
  whenPointed?: boolean;
}

export const SETTINGS = "session-settings";

/** A tier as its band says it. */
export function tierTitle(tier: string): string {
  return `${tier.charAt(0).toUpperCase()}${tier.slice(1)} tier`;
}

// -- sizes ---------------------------------------------------------------------------------

const MIN_WIDTH = 170;
const MAX_WIDTH = 340;
/** Room for a frame's or a band's title, and for a frame's "after" line. */
export const HEAD = 30;
/** A hook frame's (or tier band's) title band, and a hook frame's "after" band:
 * roomier than a panel's, so that nested frames do not crowd each other. */
export const FRAME_HEAD = 40;
export const FOOT = 34;
const PAD = 14;
/** Each frame's sides beyond the one inside it: room for two lines between them. */
const FRAME_SIDE = 3 * LINE_GAP;
/** Clear space between a frame's bars and its contents. */
export const FRAME_INNER_GAP = 2 * LINE_GAP;
/** Clear space beside the steps, for the lines between them. */
const STEP_SIDE = 3 * LINE_GAP;
/** Room in a frame's title for its chips (default, shared, changed) beside its name. */
const CHIP_ROOM = 96;
const STEP_GAP = 56;
const ROW_GAP = 70;
/** A key line's room beside (and under) the frames it goes round. */
const KEY_ROOM = LINE_GAP;
const PANEL_GAP = 60;

/** A frame title's width (xs, bold): no lower or upper bound, unlike a box's. */
function titleWidth(text: string): number {
  return Math.ceil(text.length * 7) + 16;
}

/** The widest a letter of a box's name is (sm, semibold), and the room beside its text. */
const NAME_LETTER = 8.6;
const BOX_SIDES = 32;
const NAME_LINE = 22;

/** The lines a box's name takes: one, but for a name wider than the widest box. */
const nameLines = (label: string, width: number) => Math.max(1, Math.ceil((label.length * NAME_LETTER) / (width - BOX_SIDES)));

/** Wide enough for its name (and its component's) on one line, up to the widest box. */
export function boxWidth(label: string, component?: string): number {
  const text = Math.max(label.length * NAME_LETTER, (component && component !== label ? component.length : 0) * 6.6);
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.ceil(text) + BOX_SIDES));
}

function boxHeight(node: Pick<CanvasNode, "component" | "label" | "changed" | "keysUnknown" | "orderUnknown" | "deprecations" | "codeDeprecations" | "group" | "role" | "pins">): number {
  const subtitle = node.component && node.component !== node.label ? 16 : 0;
  const chips = node.group || node.changed > 0 || node.keysUnknown || node.orderUnknown || node.deprecations || node.codeDeprecations ? 22 : 0;
  // A role's title line and its selector; pins along a top want a little room under them.
  const role = node.role ? 46 : 0;
  const pins = node.pins ? 6 : 0;
  const wrapped = NAME_LINE * (nameLines(node.label, boxWidth(node.label, node.component)) - 1);
  return 34 + wrapped + subtitle + chips + role + pins;
}

/** A hook frame's before tab: how tall it is. */
export const headOf = (node: Pick<CanvasNode, "head">) => node.head ?? FRAME_HEAD;


// -- where each entry comes from -------------------------------------------------------------

/** The files the values under `path` of the base session come from. */
export function originFiles(base: ConfigNode, path: Path): Set<string> {
  const files = new Set<string>();
  const collect = (node: ConfigNode) => {
    if (node.origin?.file) files.add(node.origin.file);
    if (node.kind === "mapping") node.entries.forEach(({ node }) => collect(node));
    if (node.kind === "list") node.items.forEach(collect);
  };
  const entry = nodeAt(base, path);
  if (entry) collect(entry);
  return files;
}

/** The shared files giving the component whose entry is at `path`: those the session at `sessionFile` includes
 * (`given`, as the bridge read them, whatever its own file sets of it too; none: its own). */
export function sharedFilesOf(given: string[] | undefined, path: Path, base: ConfigNode, sessionFile: string): string[] {
  return [...new Set([...given ?? [], ...originFiles(base, path)])].filter((file) => file !== sessionFile);
}

/** The other sessions a change of `file` reaches: those including it, or
 * including a file that does, and so on. */
export function sessionsSharing(files: ConfigFileGraph, file: string, session: string): string[] {
  const sessions = new Set(files.files.filter((item) => item.kind === "session").map((item) => item.path));
  const found = new Set<string>();
  const waiting = [file];
  while (waiting.length) {
    const target = waiting.pop()!;
    for (const reference of files.references) {
      if (reference.target === target && reference.relation === "includes" && !found.has(reference.source)) {
        found.add(reference.source);
        waiting.push(reference.source);
      }
    }
  }
  return [...found].filter((path) => sessions.has(path) && path !== session).sort();
}

/** What an import brings, or why it is not drawn (`problem`, a launch's too when `refused`; `at_launch`: a launch gives
 * its checkpoint); `instances`: what the session calls each resource it names, as far as that is known (`instance`: the
 * first). */
export type ImportPreview = Omit<Model<"ImportPreviewView">, "at_launch" | "instance" | "instances" | "refused">
  & Partial<Pick<Model<"ImportPreviewView">, "at_launch" | "instance" | "instances" | "refused">>;

/** The instances an import names, as far as they are known. */
export const namedBy = (preview: Pick<ImportPreview, "instance" | "instances"> | undefined): string[] =>
  preview?.instances?.length ? preview.instances : preview?.instance ? [preview.instance] : [];

/** The nodes of an import that is not drawn: the instances it names, when they are known (they are wired by it), else
 * one standing for the import. */
export function undrawnIds(preview: ImportPreview): string[] {
  const names = namedBy(preview);
  return names.length > 0 ? names : [`import:${preview.entry}`];
}

/** What the node `id` of an import that is not drawn is called: the component, when its entry lists several to import;
 * else the entry, which is that component's own. */
export const undrawnLabel = (preview: ImportPreview, id: string) =>
  (preview.path[1] === IMPORT_FROM && namedBy(preview).includes(id) ? id : preview.entry);

/** What an import that is not drawn is called: as its nodes are. */
export const undrawnTitle = (preview: ImportPreview) =>
  [...new Set(undrawnIds(preview).map((id) => undrawnLabel(preview, id)))].join(", ");

/** Whether an instance is what an import names or only came with it: the import's entry (its checkpoint) is of the
 * named ones alone. The first instance `preview` names, when `id` is none of them (none while that is not known). */
export function importedWith(id: string, preview: Pick<ImportPreview, "instance" | "instances"> | undefined): string | undefined {
  const names = namedBy(preview);
  return names.includes(id) ? undefined : names[0];
}

/** The previews of the imports not drawn: their checkpoint is not read here. */
export const undrawnImports = (graph: { import_previews?: ImportPreview[] } | undefined) =>
  (graph?.import_previews ?? []).filter((item) => item.problem || item.at_launch);

type CanvasGraph = Pick<ExecutionGraph, "edges" | "steps" | "setup" | "pre_iteration" | "imported"> & {
  import_previews: ImportPreview[];
  nodes: (Pick<ExecutionGraph["nodes"][number], "name" | "component" | "category"> &
    Partial<Pick<ExecutionGraph["nodes"][number], "keys_unknown" | "keys_at_launch" | "order_unknown" | "config_deprecations" | "code_deprecations" | "unplaced" | "tier" | "default_config" | "imported_config" | "reads" | "writes">>)[];
};

export interface ImportWire {
  consumer: string;
  pin: string;
  instance: string;
  expected?: boolean;
}

export interface CanvasInput {
  graph: CanvasGraph;
  /** A fragment's dependencies use the same layout without execution lanes. */
  fragment?: boolean;
  /** The session as read (each value's origin), its file, its components. */
  base: ConfigNode;
  /** Where existing components came from before values were overridden. */
  savedBase?: ConfigNode;
  sessionFile: string;
  components: SessionComponent[];
  /** The shared files giving its components, as the bridge read them. */
  shared?: SharedIn;
  files: ConfigFileGraph | undefined;
  /** The addresses the edit changes. */
  changed: string[];
  /** The role each instance fills; the roles nothing fills. */
  roleOf?: Map<string, string>;
  unfilledRoles?: { name: string; category: "resource" | "hook" | "step"; neededBy?: string[] }[];
  /** Each instance's "needs" pins: its declared dependencies, by name. */
  pinsOf?: Map<string, string[]>;
  /** Each pin wired to an import that is not drawn (`instance`: one of its `undrawnIds`); `expected`: to what else it brings,
   * not to what it names. */
  importWires?: ImportWire[];
  /** What is wrong with each instance (drawn red). */
  problemsOf?: Map<string, string[]>;
}

function changedUnder(changed: string[], path: Path): number {
  const address = addressOf(path);
  return changed.filter((item) => item === address || item.startsWith(`${address}.`) || item.startsWith(`${address}[`)).length;
}

function unique(names: string[]): string[] {
  return [...new Set(names)];
}

// -- the layout ------------------------------------------------------------------------------

type Placed = Pick<CanvasNode, "group" | "entry" | "origin" | "sharedWith" | "changedHere" | "changed">;
type Unplaced = Omit<CanvasNode, "x" | "y" | "width" | "height" | "parent">;

const pair = (source: string, target: string) => JSON.stringify([source, target]);

/** Whether a node is drawn as a frame round others (lines cross its edges): an iteration hook's
 * frame, a tier band, a panel. */
export const isFrame = (node: CanvasNode) =>
  node.kind === "tier" || node.kind === "panel" || (node.kind === "hook" && !node.parent?.startsWith("panel-"));

/** What lines are routed round, where `place` says each node is: the cards and the run order ribbon, and the before and
 * after bars of each iteration hook's frame (as that hook); the frames, whose edges a line crosses
 * only round one of its ends; and the frames round a node, innermost first. */
export function routingShapes(nodes: CanvasNode[], place: (node: CanvasNode) => Rect):
  { cards: Rect[]; frames: Rect[]; framesRound: (id: string) => string[] } {
  const cards: Rect[] = [];
  const frames: Rect[] = [];
  for (const node of nodes) {
    const rect = place(node);
    if (!isFrame(node)) cards.push(rect);
    else {
      frames.push(rect);
      if (node.kind === "hook") {
        cards.push({ ...rect, height: headOf(node) }, { ...rect, y: rect.y + rect.height - FOOT, height: FOOT });
      }
    }
  }
  const frameIds = new Set(frames.map((frame) => frame.id));
  const parentOf = new Map(nodes.map((node) => [node.id, node.parent]));
  const framesRound = (id: string): string[] => {
    const parent = parentOf.get(id);
    return parent ? [...(frameIds.has(parent) ? [parent] : []), ...framesRound(parent)] : [];
  };
  return { cards, frames, framesRound };
}

export function canvasLayout(input: CanvasInput): { nodes: CanvasNode[]; edges: CanvasEdge[]; settings: CanvasNode } {
  // Once to choose each line's side, then as tall as each side's pins need.
  return laidOut(input, laidOut(input).sides);
}

function laidOut(input: CanvasInput, sides?: Map<string, FlankSide>):
  { nodes: CanvasNode[]; edges: CanvasEdge[]; settings: CanvasNode; sides: Map<string, FlankSide> } {
  const { graph, base, sessionFile, components, files, changed, roleOf, unfilledRoles = [], pinsOf, importWires = [] } = input;
  const entries = new Map(components.map((component) => [component.instance, component.path]));
  const previews = new Map((graph.import_previews ?? []).map((item) => [item.entry, item]));
  const checkpointImports = new Map(graph.imported.flatMap(({ instance, entry }) => {
    const preview = previews.get(entry);
    return preview ? [[instance, preview] as const] : [];
  }));
  const placeholders = undrawnImports(graph).flatMap((item) => undrawnIds(item).map((name) => {
    checkpointImports.set(name, item);
    return { name, category: "resource" };
  }));
  const byName = new Map(graph.nodes.map((node) => [node.name, node]));
  const placed = (name: string): Placed => {
    const entry = checkpointImports.get(name)?.path ?? entries.get(name);
    // Not written (a default instance, or pulled in by a dependency): the session's all the same.
    if (!entry) return { group: "own", changed: 0 };
    const sharedOrigin = (config: ConfigNode) => sharedFilesOf(input.shared?.[name], entry, config, sessionFile)[0];
    const origin = (input.savedBase && sharedOrigin(input.savedBase)) ?? sharedOrigin(base);
    if (origin === undefined) return { group: "own", entry, changed: changedUnder(changed, entry) };
    return {
      group: "shared",
      entry,
      origin,
      sharedWith: files ? sessionsSharing(files, origin, sessionFile).length : undefined,
      changedHere: originFiles(input.savedBase ?? base, entry).has(sessionFile) || undefined,
      changed: changedUnder(changed, entry),
    };
  };
  const component = (name: string, kind: CanvasKind): Unplaced => {
    const node = byName.get(name);
    const preview = checkpointImports.get(name);
    const root = importedWith(name, preview);
    return {
      id: name,
      kind,
      label: node || !preview ? name : undrawnLabel(preview, name),
      component: node?.component ?? (namedBy(preview).includes(name) ? name.split("#")[0] : undefined),
      checkpointImport: preview,
      keysUnknown: node?.keys_unknown,
      keysAtLaunch: node?.keys_at_launch,
      deprecations: node?.config_deprecations?.length ? node.config_deprecations : undefined,
      codeDeprecations: node?.code_deprecations?.length ? node.code_deprecations : undefined,
      orderUnknown: node?.order_unknown ?? node?.unplaced,
      tier: node?.tier ?? null,
      role: roleOf?.get(name),
      pins: pinsOf?.get(name)?.length,
      defaultConfig: node?.default_config ?? undefined,
      ...(node && checkpointImports.has(name) ? { importedConfig: node.imported_config ?? null } : {}),
      ...placed(name),
      ...(root ? { importedWith: root, entry: undefined, changed: 0 } : {}),
    };
  };
  const nodes: CanvasNode[] = [];

  // The session's settings: opened from a button, not drawn among the nodes.
  const settings: CanvasNode = {
    id: SETTINGS,
    kind: "settings",
    label: "Session settings",
    entry: ["session_config"],
    changed: changedUnder(changed, ["session_config"]) + changedUnder(changed, ["role_bindings"]),
    problems: input.problemsOf?.get(SETTINGS),
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  };
  const inRunOrder = unique(graph.steps.map((call) => call.node));
  const uncertain = (name: string) => Boolean(byName.get(name)?.order_unknown ?? byName.get(name)?.unplaced);
  const steps = [...inRunOrder.filter((name) => !uncertain(name)), ...inRunOrder.filter(uncertain)];
  const iterationHooks = unique(graph.pre_iteration.map((call) => call.node));
  const sessionHooks = unique(graph.setup.map((call) => call.node)).filter(
    (name) => byName.get(name)?.category === "hook" && !iterationHooks.includes(name),
  );
  // The hooks around the session, in a row.
  let rowX = 0;
  let rowHeight = 0;
  for (const name of sessionHooks) {
    const node = component(name, "session-hook");
    const width = boxWidth(node.label, node.component);
    rowHeight = Math.max(rowHeight, boxHeight(node));
    nodes.push({ ...node, x: rowX, y: 0, width, height: boxHeight(node) });
    rowX += width + 16;
  }
  let top = rowHeight ? rowHeight + ROW_GAP : 0;

  // The panels in a row, this session's first: above the steps.
  const others = [...graph.nodes.filter(
    (node) => input.fragment || (node.category !== "step" && !iterationHooks.includes(node.name) && !sessionHooks.includes(node.name)),
  ), ...placeholders];
  const sharedPanel = "panel-shared";
  const ownPanel = "panel-own";
  const filesByPanel = new Map<string, string>();
  const panelOf = new Map(others.map(({ name }) => {
    const origin = placed(name).origin;
    if (!origin) return [name, ownPanel] as const;
    const panel = `${sharedPanel}:${origin}`;
    filesByPanel.set(panel, origin);
    return [name, panel] as const;
  }));
  // A role nothing fills: a box in this session's panel, needed as a component filling it would be.
  for (const role of unfilledRoles) panelOf.set(`role:${role.name}`, ownPanel);
  const allEdges: ExecutionGraph["edges"] = [...graph.edges, ...unfilledRoles.flatMap((role) => (role.neededBy ?? [])
    .map((consumer) => ({ source: consumer, target: `role:${role.name}`, kind: "requires", asked: role.name }))),
  // A wire to an import that is not drawn: the graph planned leaves it out.
  ...importWires.map(({ consumer, pin, instance }) => ({ source: consumer, target: instance, kind: "requires", asked: pin }))];
  const expectedWires = new Set(importWires.flatMap((wire) => (wire.expected ? [`${wire.consumer}\u0000${wire.pin}`] : [])));
  const framedNames = new Set([...steps, ...iterationHooks]);
  const oriented = (edge: ExecutionGraph["edges"][number]) =>
    edge.kind === "reads" ? [edge.target, edge.source] as const : [edge.source, edge.target] as const;
  const idOf = (edge: ExecutionGraph["edges"][number]) => `${edge.kind}-${edge.source}-${edge.target}-${edge.asked}`;
  // Inside a panel: what needs, what is needed, and what activates or wraps another.
  const links: (Link & { panel: string })[] = allEdges.flatMap((edge) => {
    const panel = panelOf.get(edge.source);
    if (edge.kind === "reads" || edge.source === edge.target || !panel || panelOf.get(edge.target) !== panel) return [];
    return [{ id: idOf(edge), source: edge.source, target: edge.target, panel }];
  });
  // Between the iteration and a panel.
  const lanes: LaneLink[] = allEdges.flatMap((edge): LaneLink[] => {
    // Not drawn: keys passed on (a line per pair, in the iteration), what wraps what.
    if (edge.kind === "reads" || edge.kind === "wraps") return [];
    const [source, target] = oriented(edge);
    if (framedNames.has(source) && panelOf.has(target)) return [{ id: idOf(edge), framed: source, member: target, reversed: false }];
    if (panelOf.has(source) && framedNames.has(target)) return [{ id: idOf(edge), framed: target, member: source, reversed: true }];
    return [];
  });
  // A step needing a step or a hook.
  const sideLinks: SideLink[] = allEdges.flatMap((edge) => (edge.kind === "requires" && edge.source !== edge.target
    && framedNames.has(edge.source) && framedNames.has(edge.target) ? [{ id: idOf(edge), consumer: edge.source, provider: edge.target }] : []));
  // Any other: between the panels, or to or from a hook around the session.
  const otherLinks: SideLink[] = allEdges.flatMap((edge) => {
    const known = (name: string) => framedNames.has(name) || panelOf.has(name) || sessionHooks.includes(name);
    const alike = (framedNames.has(edge.source) && (framedNames.has(edge.target) || panelOf.has(edge.target)))
      || (panelOf.has(edge.source) && (framedNames.has(edge.target) || panelOf.get(edge.source) === panelOf.get(edge.target)));
    return edge.kind === "requires" && edge.source !== edge.target && known(edge.source) && known(edge.target) && !alike
      ? [{ id: idOf(edge), consumer: edge.source, provider: edge.target }] : [];
  });
  // A pin nothing fills: on its side among the others, no line.
  const filledPins = new Set(allEdges.filter((edge) => edge.kind === "requires").map((edge) => `${edge.source}\u0000${edge.asked}`));
  const openPins = (name: string) => (pinsOf?.get(name) ?? []).filter((pin) => !filledPins.has(`${name}\u0000${pin}`));
  /** How tall a step's card or a hook's tab is for its pins: on each side, those in in its top half and those out in its bottom half. */
  const pinsHeight = (name: string) => {
    const count = new Map<string, number>([["right out", 1], ["right in", openPins(name).length]]);
    const add = (id: string, half: "in" | "out") => {
      const key = `${sides?.get(id) ?? "right"} ${half}`;
      count.set(key, (count.get(key) ?? 0) + 1);
    };
    for (const link of lanes) if (link.framed === name) add(link.id, link.reversed ? "out" : "in");
    for (const link of sideLinks) {
      if (link.consumer === name) add(link.id, "in");
      if (link.provider === name) add(link.id, "out");
    }
    for (const link of otherLinks) {
      if (link.consumer === name) add(link.id, "in");
      if (link.provider === name) add(link.id, "out");
    }
    return 2 * PIN_PITCH * Math.max(...count.values());
  };
  /** Wide enough for its name and, along its top and bottom, its pins. */
  const panelBoxWidth = (name: string, node: Pick<CanvasNode, "label" | "component">) => {
    const into = allEdges.filter((edge) => edge.kind !== "reads" && edge.source === name).length + openPins(name).length;
    const out = allEdges.filter((edge) => edge.kind !== "reads" && edge.target === name).length + 1;
    return Math.max(boxWidth(node.label, node.component), 16 + PIN_PITCH * (Math.max(into, out) + 1));
  };
  const shapes: PanelShape[] = [];
  // The panels' margins with columns of lines in them, left and right.
  const margins: [number, number][] = [];
  let panelX = 0;
  let panelsHeight = 0;
  let sharedLeft = 0;
  let sharedStart = 0;
  let sharedHeight = 0;
  const fileNames = [...filesByPanel.values()].map((file) => file.split("/").at(-1)!);
  const repeated = new Set(fileNames.filter((name, index) => fileNames.indexOf(name) !== index));
  // A role nothing fills: a box of its category's look in this session's panel, above what needs it.
  const roleBoxes = new Map(unfilledRoles.map((role): [string, Unplaced] => [`role:${role.name}`, {
    id: `role:${role.name}`, kind: "role", label: role.name, role: role.name, component: role.category, group: "own", changed: 0 }]));
  for (const panel of [ownPanel, ...filesByPanel.keys()]) {
    const origin = filesByPanel.get(panel);
    const group = origin ? "shared" : "own";
    const members = others.filter((node) => panelOf.get(node.name) === panel);
    if (members.length === 0 && roleBoxes.size === 0) continue;
    const fileName = origin?.split("/").at(-1);
    const label = fileName ? (repeated.has(fileName) ? origin! : fileName) : input.fragment ? "Component file" : GROUP_TITLES.own;
    if (origin && sharedHeight === 0) {
      sharedLeft = panelX;
      sharedStart = nodes.length;
      panelX += PAD;
    }
    const panelTop = origin ? top + HEAD : top;
    const inside = new Map(members.map((node) => [node.name, component(node.name, node.category === "hook" || node.category === "step" ? node.category : "resource")]));
    if (!origin) for (const [id, box] of roleBoxes) inside.set(id, box);
    const own = links.filter((link) => link.panel === panel);
    const layered = (ranksep: number, columns: number) => {
      const graph = new dagre.graphlib.Graph({ multigraph: true });
      graph.setGraph({ rankdir: "TB", nodesep: 28, ranksep, marginx: PAD + columns * LINE_GAP, marginy: PAD });
      graph.setDefaultEdgeLabel(() => ({}));
      for (const [name, node] of inside) graph.setNode(name, { width: panelBoxWidth(name, node), height: boxHeight(node) });
      // What is needed a layer above what needs it.
      for (const link of own) graph.setEdge(link.target, link.source, {}, link.id);
      dagre.layout(graph);
      const centres = [...new Set([...inside.keys()].map((name) => Math.round(graph.node(name).y)))].sort((a, b) => a - b);
      const rankOf = new Map([...inside.keys()].map((name) => [name, centres.indexOf(Math.round(graph.node(name).y))]));
      return { graph, centres, rankOf };
    };
    // Once to see how many channels each gap needs, and how many columns the margin.
    const first = layered(56, 0);
    const demand = Array.from({ length: Math.max(0, first.centres.length - 1) }, () => 0);
    for (const link of own) {
      const [a, b] = [first.rankOf.get(link.source)!, first.rankOf.get(link.target)!];
      for (let gap = Math.min(a, b); gap < Math.max(a, b); gap += 1) demand[gap]! += 1;
    }
    const spans = (name: string) => {
      const at = first.graph.node(name);
      return [at.x - at.width / 2, at.x + at.width / 2] as const;
    };
    let columns = 0;
    for (const lane of lanes.filter((item) => panelOf.get(item.member) === panel)) {
      const rank = first.rankOf.get(lane.member)!;
      const [left, right] = spans(lane.member);
      const under = [...first.rankOf].some(([other, below]) => below > rank && spans(other)[0] < right && left < spans(other)[1]);
      if (under) {
        columns += 1;
        demand[rank]! += 1;
      }
    }
    const { graph: final, centres, rankOf } = layered(Math.max(56, gapFor(Math.max(0, ...demand))), columns);
    const size = final.graph();
    const panelWidth = Math.max(MIN_WIDTH + 2 * PAD, size.width ?? 0, titleWidth(label) + 2 * PAD);
    const panelHeight = (size.height ?? 0) + HEAD;
    const [offsetX, offsetY] = [panelX, panelTop + HEAD];
    nodes.push({ id: panel, kind: "panel", label, group, origin, parent: origin ? sharedPanel : undefined,
      changed: 0, x: panelX, y: panelTop, width: panelWidth, height: panelHeight });
    const ranks = centres.map(() => ({ top: Infinity, bottom: -Infinity }));
    for (const [name, node] of inside) {
      const at = final.node(name);
      const box = { x: offsetX + at.x - at.width / 2, y: offsetY + at.y - at.height / 2, width: at.width, height: at.height };
      nodes.push({ ...node, parent: panel, ...box });
      const rank = ranks[rankOf.get(name)!]!;
      rank.top = Math.min(rank.top, box.y);
      rank.bottom = Math.max(rank.bottom, box.y + box.height);
    }
    const passes = new Map(own.map((link) => {
      const points: { x: number; y: number }[] = final.edge(link.target, link.source, link.id)?.points ?? [];
      const at = new Map<number, number>();
      centres.forEach((centre, rank) => {
        const point = points.find((item) => Math.abs(item.y - centre) < 2);
        if (point) at.set(rank, offsetX + point.x);
      });
      return [link.id, at];
    }));
    shapes.push({ id: panel, box: { id: panel, x: panelX, y: panelTop, width: panelWidth, height: panelHeight }, rankOf, ranks, passes });
    if (columns) {
      const wide = PAD + columns * LINE_GAP;
      margins.push([panelX, panelX + wide], [panelX + panelWidth - wide, panelX + panelWidth]);
    }
    panelX += panelWidth + PANEL_GAP;
    if (origin) sharedHeight = Math.max(sharedHeight, panelHeight);
    else panelsHeight = panelHeight;
  }
  if (sharedHeight) {
    const width = panelX - PANEL_GAP + PAD - sharedLeft;
    const height = sharedHeight + HEAD + PAD;
    nodes.splice(sharedStart, 0, { id: sharedPanel, kind: "panel", label: GROUP_TITLES.shared, group: "shared",
      changed: 0, x: sharedLeft, y: top, width, height });
    panelX = sharedLeft + width + PANEL_GAP;
    panelsHeight = Math.max(panelsHeight, height);
  }
  // The gap under the panels has a lane for each edge from the iteration up to one.
  const laneTop = top + panelsHeight + 16;
  if (panelsHeight) top += panelsHeight + Math.max(ROW_GAP, 32 + lanes.length * LINE_GAP);

  // The keys passed on in the iteration, each writer -> reader pair once with its keys together
  // (a read edge runs from its reader to the key's writer).
  const inIteration = new Set([...steps, ...iterationHooks]);
  const pairs = new Map<string, KeyPair>();
  for (const edge of graph.edges) {
    if (edge.kind !== "reads" || edge.source === edge.target || !inIteration.has(edge.source) || !inIteration.has(edge.target)) continue;
    const found = pairs.get(pair(edge.target, edge.source)) ?? { writer: edge.target, reader: edge.source, keys: [] };
    if (!found.keys.includes(edge.asked)) found.keys.push(edge.asked);
    pairs.set(pair(edge.target, edge.source), found);
  }
  const passed = bundled([...pairs.values()]);
  // Rows, top to bottom: the hooks' before bars (outermost first), the steps, their after bars.
  const hooksCount = iterationHooks.length;
  const rows: Rows = {
    write: new Map([...iterationHooks.map((name, at) => [name, at] as const), ...steps.map((name, at) => [name, hooksCount + at] as const)]),
    read: new Map([...steps.map((name, at) => [name, hooksCount + at] as const),
      ...iterationHooks.map((name, at) => [name, hooksCount + steps.length + hooksCount - 1 - at] as const)]),
    steps: new Set(steps),
  };
  // One to or from a hook that is not the innermost goes round the frames inside that hook: on no track beside the steps.
  const innermost = iterationHooks.at(-1);
  const goesRound = (line: KeyPair) => [line.writer, line.reader].some((name) => name !== innermost && iterationHooks.includes(name));
  const roundLines = keyLines(passed.filter(goesRound), rows).map((line): KeyLine => ({ ...line, track: null }));
  const lines = [...keyLines(passed.filter((line) => !goesRound(line)), rows), ...roundLines];
  const leaving = endsAt(lines, "writer");
  const reaching = endsAt(lines, "reader");
  const tracksCount = Math.max(0, ...lines.map((line) => (line.track ?? -1) + 1));
  // Each gap between steps holds what leaves the one above and reaches the one below, a level each.
  const levels = (name: string | undefined) => byBundle(name ? leaving.get(name) ?? [] : []).length;
  const arriving = (name: string | undefined) => (name ? (reaching.get(name)?.length ?? 0) : 0);
  const gapHeights = steps.slice(1).map((name, at) => Math.max(STEP_GAP, 24 + KEY_LEVEL * (levels(steps[at]) + arriving(name))));
  // Room above the first step and under the last for the lines of the innermost hook.
  const roomAbove = levels(innermost) + arriving(steps[0]) ? 10 + KEY_LEVEL * (levels(innermost) + arriving(steps[0])) : 0;
  const roomBelow = levels(steps.at(-1)) + arriving(innermost) ? 10 + KEY_LEVEL * (levels(steps.at(-1)) + arriving(innermost)) : 0;

  // The wrappers, outermost first: a band per tier (when tiers are known)
  // around the frames of its hooks, in the order their callbacks run first.
  const wrappers: Unplaced[] = [];
  const tiersKnown = iterationHooks.some((name) => byName.get(name)?.tier);
  let tier: string | null = null;
  for (const name of iterationHooks) {
    const own = byName.get(name)?.tier ?? null;
    if (tiersKnown && own && own !== tier) {
      wrappers.push({ id: `tier-${own}`, kind: "tier", label: tierTitle(own), tier: own, changed: 0 });
    }
    tier = own;
    wrappers.push({ ...component(name, "hook"), head: Math.max(FRAME_HEAD, pinsHeight(name)) });
  }
  // The key lines that go round: room for each beside the frames
  // (in each wrapper from the hook's inwards), and under the hook's tab or over its after bar.
  const wrapperAt = new Map(wrappers.map((wrapper, at) => [wrapper.id, at]));
  const depthOf = (name: string) => wrapperAt.get(name) ?? wrappers.length - 1;
  // A needs line to or from a hook's tab runs beside that hook's frame, in the wrapper round it.
  const tabLines = (at: number, side: FlankSide) => sideLinks.filter((link) => (sides?.get(link.id) ?? "right") === side
    && Math.min(...[link.consumer, link.provider].flatMap((name) => wrapperAt.get(name) ?? [])) - 1 === at).length;
  const sideRoom = (at: number) => KEY_ROOM * (roundLines.filter((line) =>
    Math.min(depthOf(line.writer), depthOf(line.reader)) <= at && at < Math.max(depthOf(line.writer), depthOf(line.reader))).length
    + Math.max(tabLines(at, "left"), tabLines(at, "right")));
  const levelRoom = (name: string, end: "writer" | "reader") => KEY_ROOM * roundLines.filter((line) => line[end] === name).length;

  // From the inside out: the steps and their tracks, then each wrapper.
  const stepNodes = steps.map((name) => component(name, "step"));
  const stepHeight = (node: (typeof stepNodes)[number]) => Math.max(boxHeight(node), pinsHeight(node.id));
  const stepWidth = RIBBON_TAB + RIBBON_WIDTH + Math.max(MIN_WIDTH, ...stepNodes.map((node) => boxWidth(node.label, node.component)));
  const trackRoom = tracksCount ? TRACK_START + (tracksCount - 1) * TRACK_GAP + 14 : 0;
  // The ribbon's title above the first card: the steps lower when the room above them is short of it.
  const titleRoom = stepNodes.length ? Math.max(0, RIBBON_TITLE - roomAbove) : 0;
  const stepsHeight = stepNodes.reduce((sum, node) => sum + stepHeight(node), 0) + gapHeights.reduce((sum, gap) => sum + gap, 0)
    + roomAbove + titleRoom + Math.max(roomBelow, stepNodes.length ? RIBBON_TAIL : 0);
  const sizes: { width: number; height: number }[] = [];
  // The steps and their tracks right of them: what is in the middle.
  // Both sides alike: room for the lines between steps, beside each other where they pass the same step.
  const passing = (side: FlankSide) => Math.max(0, ...steps.map((_, at) => sideLinks.filter((link) => {
    const ends = [link.consumer, link.provider].map((name) => steps.indexOf(name));
    return !ends.includes(-1) && (sides?.get(link.id) ?? "right") === side && Math.min(...ends) <= at && at <= Math.max(...ends);
  }).length));
  const beside = Math.max(passing("left"), passing("right"));
  const stepsBlock = stepWidth + trackRoom + 2 * (STEP_SIDE + KEY_ROOM * Math.max(0, beside - 1));
  let width = stepsBlock;
  let height = stepsHeight;
  for (const [at, wrapper] of [...wrappers.entries()].reverse()) {
    const side = FRAME_SIDE + sideRoom(at);
    // Its title on one line: the name (and "· before" for a hook) and its chips.
    const title = wrapper.kind === "hook" ? `${wrapper.label} · before` : wrapper.label;
    // A hook role's name and selector beside its title.
    const roleRoom = wrapper.role ? titleWidth(`role · ${wrapper.role}`) + 180 : 0;
    width = Math.max(width + 2 * side, titleWidth(title) + (wrapper.kind === "hook" ? CHIP_ROOM : 0) + roleRoom + 2 * FRAME_SIDE);
    height += headOf(wrapper) + (wrapper.kind === "hook" ? FOOT + 2 * FRAME_INNER_GAP + levelRoom(wrapper.id, "writer") + levelRoom(wrapper.id, "reader") : PAD);
    sizes.unshift({ width, height });
  }
  // The whole iteration in the middle of the panels above it (when they are wider).
  const panelsWidth = panelX > 0 ? panelX - PANEL_GAP : 0;
  const shift = Math.max(0, (panelsWidth - (sizes[0]?.width ?? stepWidth)) / 2);
  // Each frame in the middle of the one around it, the steps in the middle of the innermost.
  let y = top;
  let parent: string | undefined;
  let around: { x: number; width: number } | undefined;
  wrappers.forEach((wrapper, at) => {
    const size = sizes[at]!;
    const left = around ? around.x + (around.width - size.width) / 2 : shift;
    nodes.push({ ...wrapper, parent, x: left, y, ...size });
    around = { x: left, width: size.width };
    parent = wrapper.id;
    y += headOf(wrapper) + (wrapper.kind === "hook" ? FRAME_INNER_GAP + levelRoom(wrapper.id, "writer") : 0);
  });
  // The steps and their tracks in the middle, under the room for the ribbon's title.
  const x = (around ? around.x + (around.width - stepsBlock) / 2 : shift) + (stepsBlock - stepWidth - trackRoom) / 2;
  const ribbonTop = y + roomAbove + titleRoom - RIBBON_TITLE;
  y += roomAbove + titleRoom;
  const known = steps.filter((name) => !uncertain(name));
  let stepY = y;
  const placedSteps = stepNodes.map((node, at) => {
    const box = { x, y: stepY, width: stepWidth, height: stepHeight(node) };
    stepY += box.height + (gapHeights[at] ?? 0);
    const marker: RunMarker = { step: node.id, y: box.y + box.height / 2 - ribbonTop, height: box.height,
      ...(uncertain(node.id) ? { number: null, reason: node.orderUnknown ?? "" } : { number: known.indexOf(node.id) + 1 }) };
    return { ...node, parent, ...box, marker };
  });
  // The run order ribbon, behind the cards (drawn first), a place per step.
  const last = placedSteps.at(-1);
  if (last) {
    nodes.push({ id: RUN_ORDER, kind: "run-order", label: "Run order", changed: 0, parent, x: x + RIBBON_TAB, y: ribbonTop,
      width: RIBBON_WIDTH, height: last.y + last.height + RIBBON_TAIL - ribbonTop, markers: placedSteps.map((node) => node.marker) });
  }
  nodes.push(...placedSteps);

  const shown = new Map(nodes.map((node) => [node.id, node]));
  const edges: CanvasEdge[] = [];

  // The keys passed on: a pin per line at each end, right of the middle (clear of the
  // run order's ribbon); a line down from its write pin, across (furthest down from the leftmost pin), down
  // its track right of the steps (or across the gap, between steps next to each other), across
  // and down into its read pin.
  const stepsRight = x + stepWidth;
  const pinSpan = (count: number): number[] => spread(x + stepWidth / 2 + 14, stepsRight - 8, count);
  /** Where a box's write pins are (its bottom; a hook's before bar) and its read pins (its top; a hook's after bar). */
  const writeY = (name: string) => {
    const box = shown.get(name)!;
    return box.kind === "hook" ? box.y + headOf(box) : box.y + box.height;
  };
  const readY = (name: string) => {
    const box = shown.get(name)!;
    return box.kind === "hook" ? box.y + box.height - FOOT : box.y;
  };
  const keyPins = new Map<string, NonNullable<CanvasNode["keyPins"]>>();
  const addPin = (name: string, pin: NonNullable<CanvasNode["keyPins"]>[number]) => keyPins.set(name, [...(keyPins.get(name) ?? []), pin]);
  // What a component reads that nothing writes, and what it writes that nothing reads: a pin each, no line.
  const readKeys = (name: string) => [...new Set((byName.get(name)?.reads ?? []).map((item) => item.key))];
  const writtenKeys = (name: string) => [...new Set((byName.get(name)?.writes ?? []).map((item) => item.key))];
  const unwritten = (name: string) => readKeys(name).filter((key) => !(reaching.get(name) ?? []).some((line) => line.keys.includes(key)));
  const unread = (name: string) => writtenKeys(name).filter((key) => !(leaving.get(name) ?? []).some((line) => line.keys.includes(key)));
  const allKnown = !graph.nodes.some((node) => node.keys_unknown);
  const start = new Map<KeyLine, Point[]>();
  const finish = new Map<KeyLine, Point[]>();
  for (const name of inIteration) {
    if (!shown.has(name)) continue;
    const box = shown.get(name)!;
    const out = byBundle(leaving.get(name) ?? []);
    const spare = unread(name);
    const outXs = pinSpan(out.length + (spare.length ? 1 : 0));
    out.forEach((bundle, at) => {
      const pin = { x: outXs[at]!, y: writeY(name), anchor: name };
      for (const line of bundle) start.set(line, [pin, { x: pin.x, y: pin.y + KEY_LEVEL * (out.length - at), anchor: name }]);
      const readers = [...bundle].sort((a, b) => a.to - b.to).map((line) => line.reader);
      addPin(name, { x: pin.x - box.x, y: pin.y - box.y, writes: true, keys: bundle[0]!.keys, with: readers.join(", ") });
    });
    if (spare.length) addPin(name, { x: outXs.at(-1)! - box.x, y: writeY(name) - box.y, writes: true, keys: spare });
    const into = reaching.get(name) ?? [];
    const missing = unwritten(name);
    const inXs = pinSpan(into.length + missing.length);
    into.forEach((line, at) => {
      const pin = { x: inXs[at]!, y: readY(name), anchor: name };
      finish.set(line, [{ x: pin.x, y: pin.y - KEY_LEVEL * (into.length - at), anchor: name }, pin]);
      addPin(name, { x: pin.x - box.x, y: pin.y - box.y, writes: false, keys: line.keys, with: line.writer });
    });
    missing.forEach((key, at) => addPin(name, { x: inXs[into.length + at]! - box.x, y: readY(name) - box.y, writes: false, keys: [key], ...(allKnown ? { missing: true } : {}) }));
  }
  const iteration = wrappers[0]?.id;
  for (const line of lines) {
    const [out, into] = [start.get(line), finish.get(line)];
    if (!out || !into) continue;
    const [pin, leave] = out as [Point, Point];
    const [arrive, end] = into as [Point, Point];
    if (goesRound(line)) continue;
    const route: Point[] = line.track === null
      ? [pin, leave, { x: end.x, y: leave.y, anchor: line.reader }, end]
      : [pin, leave, ...[leave.y, arrive.y].map((y) => ({ x: stepsRight + TRACK_START + line.track! * TRACK_GAP, y, anchor: iteration })), arrive, end];
    edges.push({
      id: `reads-${line.writer}-${line.reader}`, source: line.writer, target: line.reader, kind: "reads",
      from: "bottom", to: "top", keys: line.keys, bundle: line.bundle, route, onRequest: false,
    });
  }
  // One to or from a hook that is not the innermost: round the frames inside it, through none of their bars.
  const roundable = roundLines.filter((line) => start.has(line) && finish.has(line));
  const routing = routingShapes(nodes, ({ id, x, y, width, height }) => ({ id, x, y, width, height }));
  if (roundable.length) {
    const idOfLine = (line: KeyLine) => `reads-${line.writer}-${line.reader}`;
    const routedKeys = routeWires({
      cards: routing.cards,
      frames: routing.frames,
      placed: edges.flatMap((edge) => (edge.route && !edge.bundle ? [edge.route] : [])),
      parts: edges.flatMap((edge) => (edge.route && edge.bundle ? [{ bundle: edge.bundle, points: edge.route }] : [])),
      wires: roundable.map((line) => {
        const from = { ...start.get(line)![0]!, side: "bottom" as const, node: line.writer };
        const to = { ...finish.get(line)![1]!, side: "top" as const, node: line.reader };
        return { id: idOfLine(line), bundle: line.bundle, from, to, ...framesCrossed(from, to, routing.frames, routing.framesRound) };
      }),
    });
    for (const line of roundable) {
      const points = routedKeys.get(idOfLine(line))!.points;
      const around = [line.writer, line.reader].filter((name) => wrapperAt.has(name)).sort((a, b) => depthOf(a) - depthOf(b))[0];
      edges.push({ id: idOfLine(line), source: line.writer, target: line.reader, kind: "reads", from: "bottom", to: "top", keys: line.keys, bundle: line.bundle,
        route: points.map((point, at) => ({ x: point.x, y: point.y, anchor: at === 0 ? line.writer : at === points.length - 1 ? line.reader : around })),
        onRequest: false });
    }
  }
  for (const [at, node] of nodes.entries()) if (keyPins.has(node.id)) nodes[at] = { ...node, keyPins: keyPins.get(node.id) };

  // Pins with no line: one nothing fills, and each component's spare output (to drag a new line from).
  const stubs: Stub[] = [
    ...[...(pinsOf?.keys() ?? [])].filter((name) => shown.has(name)).flatMap((name) => openPins(name).map((pin): Stub => (
      { id: `stub-${name}-${pin}`, node: name, side: framedNames.has(name) ? "right" : "top" }))),
    ...[...framedNames, ...panelOf.keys(), ...sessionHooks].filter((name) => shown.has(name) && shown.get(name)!.kind !== "role").map((name): Stub => (
      { id: `spare-${name}`, node: name, side: framedNames.has(name) ? "right" : "bottom", out: true })),
  ];
  const otherEnds = otherLinks.flatMap((link): Stub[] => [
    { id: `${link.id}-from`, node: link.consumer, side: framedNames.has(link.consumer) ? "right" : "top" },
    { id: `${link.id}-to`, node: link.provider, side: framedNames.has(link.provider) ? "right" : "bottom", out: true }]);
  // Where the tracks beside the iteration start: past any panel margin with columns they would run close to.
  const tracksFrom = (edge: number, way: 1 | -1): number => {
    const band = [edge + way * 2, edge + way * (TRACK_START + (lanes.length + 1) * LINE_GAP)].sort((a, b) => a - b);
    const near = margins.find(([low, high]) => low < band[1]! && high > band[0]!);
    return near ? tracksFrom(way > 0 ? near[1] : near[0], way) : edge;
  };
  // The edges in a panel, between the iteration and a panel, and in the iteration: each on a route of its own.
  const { routes, stubs: stubPoints, sides: chosen } = routeEdges({
    boxes: new Map(nodes.map((node) => [node.id, node])),
    frames: new Set(iterationHooks),
    panels: shapes,
    panelOf,
    links,
    lanes,
    sideLinks,
    stubs: [...otherEnds, ...stubs],
    laneTop,
    placed: edges.flatMap((edge) => (edge.route ? [edge.route] : [])),
    sides,
    iterationLeft: tracksFrom(shift, -1),
    iterationRight: tracksFrom(shift + (around ? sizes[0]!.width : stepsBlock), 1),
    iteration: wrappers[0]?.id,
    headOf: (frame) => headOf(shown.get(frame)!),
  });
  // A step needing a step or a hook: between the same pins, routed inside the frames both are in
  // (never out of one and back in), round the cards, apart from every other line.
  if (sideLinks.length || otherLinks.length) {
    const { cards, frames: frameRects, framesRound } = routing;
    const sideIds = new Set(sideLinks.map((link) => link.id));
    const placed = [...edges.flatMap((edge) => (edge.route ? [edge.route] : [])),
      ...[...routes].filter(([id]) => !sideIds.has(id)).map(([, route]) => route)];
    const wires = sideLinks.map((link): Wire => {
      const [from, to] = [routes.get(link.id)![0]!, routes.get(link.id)!.at(-1)!];
      const side = chosen.get(link.id) ?? "right";
      const ends = { from: { x: from.x, y: from.y, side, node: link.consumer }, to: { x: to.x, y: to.y, side, node: link.provider } };
      return { id: link.id, ...ends, ...framesCrossed(ends.from, ends.to, frameRects, framesRound) };
    });
    for (const link of otherLinks) {
      const [from, to] = [stubPoints.get(`${link.id}-from`)!, stubPoints.get(`${link.id}-to`)!];
      const ends = {
        from: { x: from.x, y: from.y, side: framedNames.has(link.consumer) ? "right" as const : "top" as const, node: link.consumer },
        to: { x: to.x, y: to.y, side: framedNames.has(link.provider) ? "right" as const : "bottom" as const, node: link.provider },
      };
      wires.push({ id: link.id, ...ends, ...framesCrossed(ends.from, ends.to, frameRects, framesRound) });
    }
    const routedSide = routeWires({ cards, frames: frameRects, wires, placed });
    for (const link of [...sideLinks, ...otherLinks]) {
      const points = routedSide.get(link.id)!.points;
      // Its bends move with the innermost frame round both ends.
      const shared = framesRound(link.consumer).find((frame) => framesRound(link.provider).includes(frame))
        ?? (framedNames.has(link.consumer) || framedNames.has(link.provider) ? wrappers[0]?.id : framesRound(link.consumer)[0] ?? link.consumer);
      routes.set(link.id, points.map((point, at) => ({ ...point,
        anchor: at === 0 ? link.consumer : at === points.length - 1 ? link.provider : shared })));
    }
  }
  // Each "needs" pin where its line starts (every route starts at what needs), each output where it ends.
  const on = (id: string, point: Point): { side: Side; x: number; y: number } => {
    const node = shown.get(id)!;
    const [at, across] = [{ x: point.x - node.x, y: point.y - node.y }, (a: number, b: number) => Math.abs(a - b) < 1];
    const side: Side = across(at.x, 0) ? "left" : across(at.x, node.width) ? "right" : across(at.y, 0) ? "top" : "bottom";
    return { side, ...at };
  };
  const pinPoints = new Map<string, NonNullable<CanvasNode["pinPoints"]>>();
  const outPoints = new Map<string, NonNullable<CanvasNode["outPoints"]>>();
  const pinAt = (id: string, name: string, point: Point) => pinPoints.set(id, [...(pinPoints.get(id) ?? []), { name, ...on(id, point) }]);
  const outAt = (id: string, point: Point, to?: { consumer: string; pin: string }) =>
    outPoints.set(id, [...(outPoints.get(id) ?? []), { ...(to ? { to } : {}), ...on(id, point) }]);
  for (const edge of allEdges) {
    const route = edge.kind === "requires" ? routes.get(idOf(edge)) : undefined;
    if (!route) continue;
    pinAt(edge.source, edge.asked, route[0]!);
    outAt(edge.target, route.at(-1)!, { consumer: edge.source, pin: edge.asked });
  }
  for (const stub of stubs) {
    const point = stubPoints.get(stub.id)!;
    if (stub.out) outAt(stub.node, point);
    else pinAt(stub.node, stub.id.slice(`stub-${stub.node}-`.length), point);
  }
  for (const [at, node] of nodes.entries()) {
    if (pinPoints.has(node.id) || outPoints.has(node.id)) nodes[at] = { ...node, pinPoints: pinPoints.get(node.id), outPoints: outPoints.get(node.id) };
  }

  // The graph's own edges.
  const inLane = (id: string) => shown.get(id)?.kind === "step";
  const inPanel = (id: string) => shown.get(id)?.parent?.startsWith("panel-") ?? false;
  const framed = (id: string) => inLane(id) || (shown.get(id)?.kind === "hook" && !inPanel(id));
  for (const edge of allEdges) {
    // The keys passed on are drawn above, a line per pair; what wraps what, the frames show.
    if (!shown.has(edge.source) || !shown.has(edge.target) || edge.kind === "reads" || edge.kind === "wraps") continue;
    const kind = edge.kind as EdgeKind;
    const [source, target] = [edge.source, edge.target];
    const bothPanels = inPanel(source) && inPanel(target);
    // What is needed is above what needs it, in a panel as from the iteration.
    const [from, to]: [Side, Side] = bothPanels || (framed(source) && inPanel(target))
      ? ["top", "bottom"]
      : framed(source) && framed(target)
        ? [chosen.get(idOf(edge)) ?? "right", chosen.get(idOf(edge)) ?? "right"]
        : ["right", "left"];
    const route = routes.get(idOf(edge));
    edges.push({
      id: idOf(edge),
      source,
      target,
      kind,
      from,
      to,
      ...(route ? { route } : {}),
      // What each needs is drawn, at its pin; what is brought along, when asked for.
      onRequest: kind === "companion" && !bothPanels,
      ...(kind === "requires" ? { asked: edge.asked } : {}),
      ...(kind === "requires" && expectedWires.has(`${source}\u0000${edge.asked}`) ? { expected: true } : {}),
      ...(framed(source) && framed(target) && kind !== "requires" ? { whenPointed: true } : {}),
    });
  }
  const problemsOf = input.problemsOf;
  const marked = problemsOf?.size
    ? nodes.map((node) => (problemsOf.get(node.id)?.length ? { ...node, problems: problemsOf.get(node.id) }
      : node.markers ? { ...node, markers: node.markers.map((marker) => (problemsOf.get(marker.step)?.length ? { ...marker, problem: true } : marker)) }
        : node)).map((node) => (node.marker && node.problems ? { ...node, marker: { ...node.marker, problem: true } } : node))
    : nodes;
  return { nodes: marked, edges, settings, sides: chosen };
}

/** What is wrong with each component of an edit, by instance: what its
 * node in `nodes` says (its values refused or it is not configured, the
 * dependencies nothing fills, a step nothing orders, whatever else the
 * session would refuse it for), and a problem of the
 * edit located inside its entry. */
export function componentProblems(components: SessionComponent[],
  nodes: { name: string; config_problem?: string | null; unfilled?: string[]; unplaced?: string | null; refused?: string[] }[],
  problems: Problem[]): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const add = (instance: string, problem: string) => found.set(instance, [...(found.get(instance) ?? []), problem]);
  for (const node of nodes) {
    if (node.config_problem) add(node.name, node.config_problem);
    for (const unfilled of node.unfilled ?? []) add(node.name, unfilled);
    if (node.unplaced) add(node.name, node.unplaced);
    for (const refused of node.refused ?? []) add(node.name, refused);
  }
  for (const problem of problems) {
    const at = problem.location?.path ? componentAt(components, problem.location.path as Path) : null;
    if (at) add(at.component.instance, problem.message);
  }
  return found;
}
