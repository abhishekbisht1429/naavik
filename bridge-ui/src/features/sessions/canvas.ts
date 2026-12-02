/** The session canvas, laid out. Pure, so it is tested apart from the
 * drawing (`SessionCanvas`).
 *
 * Top to bottom: the Session settings and the hooks that run only around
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
import { endsAt, type KeyLine, keyLines, type KeyPair, type Rows } from "./keylines";
import { type Rect, routeWires } from "./orthogonal";
import { gapFor, LANE_GAP, type LaneLink, type Link, type PanelShape, type Point, routeEdges, type SideLink, spread, type Stub } from "./routes";
import { addressOf, componentAt, type ConfigNode, leaves, type Path, type Problem, type SessionComponent } from "../configs/session";

export type ExecutionGraph = Model<"ExecutionGraphView">;
export type ConfigFileGraph = Model<"ConfigFileGraphView">;

export type Group = "shared" | "own";

export const GROUP_TITLES: Record<Group, string> = {
  shared: "Shared",
  own: "This session",
};

export type CanvasKind = "settings" | "step" | "hook" | "session-hook" | "tier" | "panel" | "resource" | "role" | "run-order";

/** The run order strip's id: an ordinary node beside the steps. */
export const RUN_ORDER = "run-order";

/** A step's marker on the run order strip: its number (null: its order is
 * pending, `reason` says why), at `y` from the strip's top. */
export interface RunMarker {
  step: string;
  number: number | null;
  y: number;
  reason?: string;
  /** The step is drawn red: its marker is ringed red. */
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
  /** How many other sessions share that file. */
  sharedWith?: number;
  /** How many of its values the edit changes. */
  changed: number;
  /** Why its context keys are not known without building it. */
  keysUnknown?: string | null;
  /** Why the planner cannot place this step yet. */
  orderUnknown?: string | null;
  /** A step's place in the run order, on its order pin (null: pending). */
  runOrder?: number | null;
  /** The run order strip's markers, a step each, in run order (the pending ones last). */
  markers?: RunMarker[];
  /** A hook's tier (`outermost`, `default`); a tier band's own. */
  tier?: string | null;
  /** The node it is drawn inside (and cannot be dragged out of). */
  parent?: string;
  /** The role this component fills (or, for an unfilled role's node, is). */
  role?: string;
  /** How many input pins it has (its declared dependencies). */
  pins?: number;
  /** Where each of its "needs" pins is, by the dependency's name: on its
   * `side`, `at` from its top (left side) or its left (top side). */
  pinPoints?: { name: string; side: "right" | "top"; at: number }[];
  /** Its key pins, where they are in it: the keys it writes (`writes`) to one reader (`with`), or reads
   * from one writer; with no `with`, the keys it writes that nothing reads, or (`missing`) a key it
   * reads that nothing writes. */
  keyPins?: { x: number; y: number; writes: boolean; keys: string[]; with?: string; missing?: boolean }[];
  /** A default instance the session does not write: the values it gets
   * (its entry, once written, starts from them). */
  defaultConfig?: Record<string, unknown>;
  /** What is wrong with it (its values refused, a value that does not apply): drawn red. */
  problems?: string[];
  x: number;
  y: number;
  width: number;
  height: number;
}

export type EdgeKind = "order" | "reads" | "requires" | "wraps" | "companion";
export type Side = "top" | "bottom" | "left" | "right";

/** The run order strip: its width, its gap from the steps' tracks, the room both take, a marker's size. */
export const STRIP_WIDTH = 34;
const STRIP_GAP = 18;
const STRIP_ROOM = STRIP_WIDTH + STRIP_GAP;
export const MARKER = 22;
/** The room at the strip's top its title ("Run", "order", a line each) takes, above the first marker. */
export const STRIP_TITLE = 24;

/** A key line's track beside the steps: `TRACK_START + track * TRACK_GAP` right of them. */
export const TRACK_START = 22;
export const TRACK_GAP = 16;
/** How far apart the lines leaving (or reaching) one box run across. */
const KEY_LEVEL = 7;

export interface CanvasEdge {
  id: string;
  source: string;
  target: string;
  kind: EdgeKind;
  /** The planner cannot establish the run order of the target yet. */
  uncertain?: boolean;
  /** Where it leaves its source and reaches its target. */
  from: Side;
  to: Side;
  label?: string;
  /** The keys a "reads" line passes on (from its writer to its reader). */
  keys?: string[];
  /** Its own path, apart from every other routed edge (see `routes`). */
  route?: Point[];
  /** Drawn only when asked for. */
  onRequest: boolean;
  /** A "needs" edge's dependency, as its consumer declares it (its pin's name). */
  asked?: string;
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
/** Each frame's sides beyond the one inside it: thin, the bands carry the names. */
const FRAME_SIDE = 16;
/** Clear space between a frame's bars and its contents. */
export const FRAME_INNER_GAP = 16;
/** Room in a frame's title for its chips (default, shared, changed) beside its name. */
const CHIP_ROOM = 96;
const STEP_GAP = 56;
const ROW_GAP = 70;
/** A "needs" pin's room down a step's left side. */
const PIN_ROW = 16;
const PANEL_GAP = 60;

/** A frame title's width (xs, bold): no lower or upper bound, unlike a box's. */
function titleWidth(text: string): number {
  return Math.ceil(text.length * 7) + 16;
}

/** Wide enough for its name (and its component's) without cutting either. */
export function boxWidth(label: string, component?: string): number {
  const text = Math.max(label.length * 7.6, (component && component !== label ? component.length : 0) * 6.6);
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.ceil(text) + 32));
}

function boxHeight(node: Pick<CanvasNode, "component" | "label" | "changed" | "keysUnknown" | "group" | "role" | "pins">): number {
  const subtitle = node.component && node.component !== node.label ? 16 : 0;
  const chips = node.group || node.changed > 0 || node.keysUnknown ? 22 : 0;
  // A role's title line and its selector; a resource's pins along its top want a little room
  // under them; a step's, down its left side, a row each.
  const role = node.role ? 46 : 0;
  const pins = node.pins ? 6 : 0;
  return Math.max(34 + subtitle + chips + role + pins, PIN_ROW * ((node.pins ?? 0) + 1));
}


// -- where each entry comes from -------------------------------------------------------------

/** The files the values under `path` of the base session come from. */
export function originFiles(base: ConfigNode, path: Path): Set<string> {
  const address = addressOf(path);
  const files = new Set<string>();
  for (const leaf of leaves(base)) {
    const at = addressOf(leaf.path);
    if ((at === address || at.startsWith(`${address}.`) || at.startsWith(`${address}[`)) && leaf.scalar.origin?.file) {
      files.add(leaf.scalar.origin.file);
    }
  }
  return files;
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

export interface CanvasInput {
  graph: ExecutionGraph;
  /** The session as read (each value's origin), its file, its components. */
  base: ConfigNode;
  sessionFile: string;
  components: SessionComponent[];
  files: ConfigFileGraph | undefined;
  /** The addresses the edit changes. */
  changed: string[];
  /** The role each instance fills; the roles nothing fills. */
  roleOf?: Map<string, string>;
  unfilledRoles?: { name: string; category: "resource" | "hook" | "step"; neededBy?: string[] }[];
  /** Each instance's "needs" pins: its declared dependencies, by name. */
  pinsOf?: Map<string, string[]>;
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

type Placed = Pick<CanvasNode, "group" | "entry" | "origin" | "sharedWith" | "changed">;
type Unplaced = Omit<CanvasNode, "x" | "y" | "width" | "height" | "parent">;

const pair = (source: string, target: string) => JSON.stringify([source, target]);

/** Whether a node is drawn as a frame round others (lines cross its edges): an iteration hook's
 * frame, a tier band, a panel. */
export const isFrame = (node: CanvasNode) =>
  node.kind === "tier" || node.kind === "panel" || (node.kind === "hook" && !node.parent?.startsWith("panel-"));

/** What lines are routed round, where `place` says each node is: the cards and the run order strip, and the before and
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
        cards.push({ ...rect, height: FRAME_HEAD }, { ...rect, y: rect.y + rect.height - FOOT, height: FOOT });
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

export function canvasLayout(input: CanvasInput): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  const { graph, base, sessionFile, components, files, changed, roleOf, unfilledRoles = [], pinsOf } = input;
  const entries = new Map(components.map((component) => [component.instance, component.path]));
  const byName = new Map(graph.nodes.map((node) => [node.name, node]));
  const placed = (name: string): Placed => {
    const entry = entries.get(name);
    // Not written (a default instance, or pulled in by a dependency): the session's all the same.
    if (!entry) return { group: "own", changed: 0 };
    const origin = [...originFiles(base, entry)].find((file) => file !== sessionFile);
    if (origin === undefined) return { group: "own", entry, changed: changedUnder(changed, entry) };
    return {
      group: "shared",
      entry,
      origin,
      sharedWith: files ? sessionsSharing(files, origin, sessionFile).length : undefined,
      changed: changedUnder(changed, entry),
    };
  };
  const component = (name: string, kind: CanvasKind): Unplaced => {
    const node = byName.get(name);
    return {
      id: name,
      kind,
      label: name,
      component: node?.component,
      keysUnknown: node?.keys_unknown,
      orderUnknown: node?.unplaced,
      tier: node?.tier ?? null,
      role: roleOf?.get(name),
      pins: pinsOf?.get(name)?.length,
      defaultConfig: node?.default_config ?? undefined,
      ...placed(name),
    };
  };
  const nodes: CanvasNode[] = [];

  // The settings and the hooks around the session, in a row.
  nodes.push({
    id: SETTINGS,
    kind: "settings",
    label: "Session settings",
    entry: ["session_config"],
    changed: changedUnder(changed, ["session_config"]) + changedUnder(changed, ["role_bindings"]),
    x: 0,
    y: 0,
    width: MIN_WIDTH,
    height: 40,
  });
  const inRunOrder = unique(graph.steps.map((call) => call.node));
  const stepNames = new Set(inRunOrder);
  const placedByStep = new Set(graph.edges.filter((edge) =>
    (edge.kind === "reads" || edge.kind === "requires") && stepNames.has(edge.source) && stepNames.has(edge.target))
    .flatMap((edge) => [edge.source, edge.target]));
  const uncertainSteps = new Set(inRunOrder.filter((name) => inRunOrder.length > 1 &&
    Boolean(byName.get(name)?.keys_unknown) && !placedByStep.has(name)));
  const uncertain = (name: string) => Boolean(byName.get(name)?.unplaced) || uncertainSteps.has(name);
  const steps = [...inRunOrder.filter((name) => !uncertain(name)), ...inRunOrder.filter(uncertain)];
  const iterationHooks = unique(graph.pre_iteration.map((call) => call.node));
  const sessionHooks = unique(graph.setup.map((call) => call.node)).filter(
    (name) => byName.get(name)?.category === "hook" && !iterationHooks.includes(name),
  );
  let rowX = MIN_WIDTH + 24;
  let rowHeight = 40;
  for (const name of sessionHooks) {
    const node = component(name, "session-hook");
    const width = boxWidth(node.label, node.component);
    rowHeight = Math.max(rowHeight, boxHeight(node));
    nodes.push({ ...node, x: rowX, y: 0, width, height: boxHeight(node) });
    rowX += width + 16;
  }
  let top = rowHeight + ROW_GAP;

  // The panels in a row, this session's first: above the steps.
  const others = graph.nodes.filter(
    (node) => node.category !== "step" && !iterationHooks.includes(node.name) && !sessionHooks.includes(node.name),
  );
  const groupOf = new Map(others.map((node) => [node.name, placed(node.name).group!]));
  // A role nothing fills: a box in this session's panel, needed as a component filling it would be.
  for (const role of unfilledRoles) groupOf.set(`role:${role.name}`, "own");
  const allEdges: ExecutionGraph["edges"] = [...graph.edges, ...unfilledRoles.flatMap((role) => (role.neededBy ?? [])
    .map((consumer) => ({ source: consumer, target: `role:${role.name}`, kind: "requires", asked: role.name })))];
  const framedNames = new Set([...steps, ...iterationHooks]);
  const oriented = (edge: ExecutionGraph["edges"][number]) =>
    edge.kind === "reads" ? [edge.target, edge.source] as const : [edge.source, edge.target] as const;
  const idOf = (edge: ExecutionGraph["edges"][number]) => `${edge.kind}-${edge.source}-${edge.target}-${edge.asked}`;
  // Inside a panel: what needs, what is needed, and what activates or wraps another.
  const links: (Link & { group: Group })[] = allEdges.flatMap((edge) => {
    const group = groupOf.get(edge.source);
    if (edge.kind === "reads" || edge.source === edge.target || !group || groupOf.get(edge.target) !== group) return [];
    return [{ id: idOf(edge), source: edge.source, target: edge.target, group }];
  });
  // Between the iteration and a panel.
  const lanes: LaneLink[] = allEdges.flatMap((edge): LaneLink[] => {
    const [source, target] = oriented(edge);
    if (framedNames.has(source) && groupOf.has(target)) return [{ id: idOf(edge), framed: source, member: target, reversed: false }];
    if (groupOf.has(source) && framedNames.has(target)) return [{ id: idOf(edge), framed: target, member: source, reversed: true }];
    return [];
  });
  const shapes: PanelShape[] = [];
  const panelOf = new Map<string, string>();
  let panelX = 0;
  let panelsHeight = 0;
  // A role nothing fills: a box of its category's look in this session's panel, above what needs it.
  const roleBoxes = new Map(unfilledRoles.map((role): [string, Unplaced] => [`role:${role.name}`, {
    id: `role:${role.name}`, kind: "role", label: role.name, role: role.name, component: role.category, group: "own", changed: 0 }]));
  for (const group of ["own", "shared"] as Group[]) {
    const members = others.filter((node) => groupOf.get(node.name) === group);
    if (members.length === 0 && (group !== "own" || roleBoxes.size === 0)) continue;
    const panel = `panel-${group}`;
    const inside = new Map(members.map((node) => [node.name, component(node.name, node.category === "hook" ? "hook" : "resource")]));
    if (group === "own") for (const [id, box] of roleBoxes) inside.set(id, box);
    const own = links.filter((link) => link.group === group);
    const layered = (ranksep: number, columns: number) => {
      const graph = new dagre.graphlib.Graph({ multigraph: true });
      graph.setGraph({ rankdir: "TB", nodesep: 28, ranksep, marginx: PAD + columns * 7, marginy: PAD });
      graph.setDefaultEdgeLabel(() => ({}));
      for (const [name, node] of inside) graph.setNode(name, { width: boxWidth(node.label, node.component), height: boxHeight(node) });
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
    for (const lane of lanes.filter((item) => groupOf.get(item.member) === group)) {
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
    const panelWidth = Math.max(MIN_WIDTH + 2 * PAD, size.width ?? 0, boxWidth(GROUP_TITLES[group]) + 2 * PAD);
    const panelHeight = (size.height ?? 0) + HEAD;
    const [offsetX, offsetY] = [panelX, top + HEAD];
    nodes.push({ id: panel, kind: "panel", label: GROUP_TITLES[group], group, changed: 0, x: panelX, y: top, width: panelWidth, height: panelHeight });
    const ranks = centres.map(() => ({ top: Infinity, bottom: -Infinity }));
    for (const [name, node] of inside) {
      const at = final.node(name);
      const box = { x: offsetX + at.x - at.width / 2, y: offsetY + at.y - at.height / 2, width: at.width, height: at.height };
      nodes.push({ ...node, parent: panel, ...box });
      const rank = ranks[rankOf.get(name)!]!;
      rank.top = Math.min(rank.top, box.y);
      rank.bottom = Math.max(rank.bottom, box.y + box.height);
      panelOf.set(name, panel);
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
    shapes.push({ id: panel, box: { id: panel, x: panelX, y: top, width: panelWidth, height: panelHeight }, rankOf, ranks, passes });
    panelX += panelWidth + PANEL_GAP;
    panelsHeight = Math.max(panelsHeight, panelHeight);
  }
  // The gap under the panels has a lane for each edge from the iteration up to one.
  const laneTop = top + panelsHeight + 16;
  if (panelsHeight) top += panelsHeight + Math.max(ROW_GAP, 32 + lanes.length * LANE_GAP);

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
  // Rows, top to bottom: the hooks' before bars (outermost first), the steps, their after bars.
  const hooksCount = iterationHooks.length;
  const rows: Rows = {
    write: new Map([...iterationHooks.map((name, at) => [name, at] as const), ...steps.map((name, at) => [name, hooksCount + at] as const)]),
    read: new Map([...steps.map((name, at) => [name, hooksCount + at] as const),
      ...iterationHooks.map((name, at) => [name, hooksCount + steps.length + hooksCount - 1 - at] as const)]),
    steps: new Set(steps),
  };
  const lines = keyLines([...pairs.values()], rows);
  const leaving = endsAt(lines, "writer");
  const reaching = endsAt(lines, "reader");
  const tracksCount = Math.max(0, ...lines.map((line) => (line.track ?? -1) + 1));
  // Each gap between steps holds what leaves the one above and reaches the one below, a level each.
  const levels = (name: string | undefined) => (name ? (leaving.get(name)?.length ?? 0) : 0);
  const arriving = (name: string | undefined) => (name ? (reaching.get(name)?.length ?? 0) : 0);
  const gapHeights = steps.slice(1).map((name, at) => Math.max(STEP_GAP, 24 + KEY_LEVEL * (levels(steps[at]) + arriving(name))));
  // Room above the first step and under the last for the lines of the innermost hook.
  const innermost = iterationHooks.at(-1);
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
    wrappers.push(component(name, "hook"));
  }

  // From the inside out: the steps and their tracks, then each wrapper.
  const stepNodes = steps.map((name) => ({ ...component(name, "step"),
    orderUnknown: uncertainSteps.has(name) ? "Order known once its config reads." : byName.get(name)?.unplaced }));
  const stepWidth = Math.max(MIN_WIDTH, ...stepNodes.map((node) => boxWidth(node.label, node.component)));
  const trackRoom = tracksCount ? TRACK_START + (tracksCount - 1) * TRACK_GAP + 14 : 0;
  // The strip's title above its first marker, level with the first step's middle: the steps lower
  // when the room above them is short of it.
  const titleRoom = stepNodes.length ? Math.max(0, STRIP_TITLE + MARKER / 2 + 4 - roomAbove - boxHeight(stepNodes[0]!) / 2) : 0;
  const stepsHeight = stepNodes.reduce((sum, node) => sum + boxHeight(node), 0) + gapHeights.reduce((sum, gap) => sum + gap, 0)
    + roomAbove + titleRoom + roomBelow;
  const sizes: { width: number; height: number }[] = [];
  // The steps, their tracks right of them and the run order strip: what is in the middle.
  const stepsBlock = stepWidth + trackRoom + STRIP_ROOM;
  let width = stepsBlock;
  let height = stepsHeight;
  for (const wrapper of [...wrappers].reverse()) {
    // Its title on one line: the name (and "· before" for a hook) and its chips.
    const title = wrapper.kind === "hook" ? `${wrapper.label} · before` : wrapper.label;
    // A hook role's name and selector beside its title.
    const roleRoom = wrapper.role ? titleWidth(`role · ${wrapper.role}`) + 180 : 0;
    width = Math.max(width + 2 * FRAME_SIDE, titleWidth(title) + (wrapper.kind === "hook" ? CHIP_ROOM : 0) + roleRoom + 2 * FRAME_SIDE);
    height += FRAME_HEAD + (wrapper.kind === "hook" ? FOOT + 2 * FRAME_INNER_GAP : PAD);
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
    y += FRAME_HEAD + (wrapper.kind === "hook" ? FRAME_INNER_GAP : 0);
  });
  // The run order strip, the steps right of it and their tracks right of those, in the middle.
  const stripX = around ? around.x + (around.width - stepsBlock) / 2 : shift;
  const x = stripX + STRIP_ROOM;
  // The strip from the top of the room above the steps (its title there), the steps under that room.
  const stripTop = y;
  y += roomAbove + titleRoom;
  const known = steps.filter((name) => !uncertain(name));
  const stepsTop = y;
  stepNodes.forEach((node, at) => {
    const nodeHeight = boxHeight(node);
    const number = known.indexOf(node.id);
    nodes.push({ ...node, parent, x, y, width: stepWidth, height: nodeHeight, runOrder: number < 0 ? null : number + 1 });
    y += nodeHeight + (gapHeights[at] ?? 0);
  });
  // The run order strip: left of the steps, a marker level with each step's middle.
  const stepsBottom = Math.max(stepsTop + 2 * MARKER, ...nodes.filter((node) => node.kind === "step").map((node) => node.y + node.height));
  const middleOf = (name: string) => {
    const node = nodes.find((item) => item.id === name)!;
    return node.y + node.height / 2;
  };
  if (steps.length) {
    nodes.push({
      id: RUN_ORDER, kind: "run-order", label: "Run order", changed: 0, parent,
      x: stripX, y: stripTop, width: STRIP_WIDTH, height: stepsBottom - stripTop,
      markers: steps.map((name) => ({
        step: name, y: middleOf(name) - stripTop,
        ...(uncertain(name) ? { number: null, reason: (uncertainSteps.has(name) ? "Order known once its config reads." : byName.get(name)?.unplaced) ?? "" }
          : { number: known.indexOf(name) + 1 }),
      })),
    });
  }

  // The edges: a wire from each step whose place is known (its order pin, on its left) to its
  // marker on the strip; none for a step whose order is pending.
  const shown = new Map(nodes.map((node) => [node.id, node]));
  const edges: CanvasEdge[] = known.map((name) => ({
    id: `order-${name}`,
    source: name,
    target: RUN_ORDER,
    kind: "order" as const,
    from: "left" as const,
    to: "right" as const,
    route: [
      { x, y: middleOf(name), anchor: name },
      { x: stripX + STRIP_WIDTH / 2, y: middleOf(name), anchor: RUN_ORDER },
    ],
    onRequest: false,
  }));

  // The keys passed on: a pin per line at each end, right of the middle (the run order's arrow
  // is in it); a line down from its write pin, across (furthest down from the leftmost pin), down
  // its track right of the steps (or across the gap, between steps next to each other), across
  // and down into its read pin.
  const stepsRight = x + stepWidth;
  const pinSpan = (count: number): number[] => spread(x + stepWidth / 2 + 14, stepsRight - 8, count);
  /** Where a box's write pins are (its bottom; a hook's before bar) and its read pins (its top; a hook's after bar). */
  const writeY = (name: string) => {
    const box = shown.get(name)!;
    return box.kind === "hook" ? box.y + FRAME_HEAD : box.y + box.height;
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
  const start = new Map<KeyLine, Point[]>();
  const finish = new Map<KeyLine, Point[]>();
  for (const name of inIteration) {
    if (!shown.has(name)) continue;
    const box = shown.get(name)!;
    const out = leaving.get(name) ?? [];
    const spare = unread(name);
    const outXs = pinSpan(out.length + (spare.length ? 1 : 0));
    out.forEach((line, at) => {
      const pin = { x: outXs[at]!, y: writeY(name), anchor: name };
      start.set(line, [pin, { x: pin.x, y: pin.y + KEY_LEVEL * (out.length - at), anchor: name }]);
      addPin(name, { x: pin.x - box.x, y: pin.y - box.y, writes: true, keys: line.keys, with: line.reader });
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
    missing.forEach((key, at) => addPin(name, { x: inXs[into.length + at]! - box.x, y: readY(name) - box.y, writes: false, keys: [key], missing: true }));
  }
  const iteration = wrappers[0]?.id;
  for (const line of lines) {
    const [out, into] = [start.get(line), finish.get(line)];
    if (!out || !into) continue;
    const [pin, leave] = out as [Point, Point];
    const [arrive, end] = into as [Point, Point];
    const route: Point[] = line.track === null
      ? [pin, leave, { x: end.x, y: leave.y, anchor: line.reader }, end]
      : [pin, leave, ...[leave.y, arrive.y].map((y) => ({ x: stepsRight + TRACK_START + line.track! * TRACK_GAP, y, anchor: iteration })), arrive, end];
    edges.push({
      id: `reads-${line.writer}-${line.reader}`, source: line.writer, target: line.reader, kind: "reads",
      from: "bottom", to: "top", keys: line.keys, route, onRequest: false,
    });
  }
  for (const [at, node] of nodes.entries()) if (keyPins.has(node.id)) nodes[at] = { ...node, keyPins: keyPins.get(node.id) };

  // What a step needs of a step or a hook: along the iteration's right, as what it needs of a resource.
  const sideLinks: SideLink[] = allEdges.flatMap((edge) => (edge.kind === "requires" && edge.source !== edge.target
    && framedNames.has(edge.source) && framedNames.has(edge.target) && nodes.some((node) => node.id === edge.target)
    ? [{ id: idOf(edge), consumer: edge.source, provider: edge.target }] : []));
  // A pin nothing fills: on its side among the others, no line.
  const filledPins = new Set(allEdges.filter((edge) => edge.kind === "requires").map((edge) => `${edge.source}\u0000${edge.asked}`));
  const stubs: Stub[] = [...(pinsOf ?? [])].flatMap(([consumer, names]) => names
    .filter((name) => !filledPins.has(`${consumer}\u0000${name}`))
    .flatMap((name): Stub[] => framedNames.has(consumer) ? [{ id: `stub-${consumer}-${name}`, node: consumer, side: "right" }]
      : panelOf.has(consumer) ? [{ id: `stub-${consumer}-${name}`, node: consumer, side: "top" }] : []));
  // The edges in a panel, between the iteration and a panel, and in the iteration: each on a route of its own.
  const { routes, stubs: stubPoints } = routeEdges({
    boxes: new Map(nodes.map((node) => [node.id, node])),
    frames: new Set(iterationHooks),
    panels: shapes,
    panelOf,
    links,
    lanes,
    sideLinks,
    stubs,
    laneTop,
    iterationRight: around ? shift + sizes[0]!.width : shift + stepsBlock,
    iteration: wrappers[0]?.id,
    head: FRAME_HEAD,
  });
  // A step needing a step or a hook: between the same pins, routed inside the frames both are in
  // (never out of one and back in), round the cards, apart from every other line.
  if (sideLinks.length) {
    const { cards, frames: frameRects, framesRound } = routingShapes(nodes, ({ id, x, y, width, height }) => ({ id, x, y, width, height }));
    const sideIds = new Set(sideLinks.map((link) => link.id));
    const placed = [...edges.flatMap((edge) => (edge.route ? [edge.route] : [])),
      ...[...routes].filter(([id]) => !sideIds.has(id)).map(([, route]) => route)];
    const wires = sideLinks.map((link) => {
      const [from, to] = [routes.get(link.id)![0]!, routes.get(link.id)!.at(-1)!];
      const [aroundConsumer, aroundProvider] = [framesRound(link.consumer), framesRound(link.provider)];
      return {
        id: link.id,
        from: { x: from.x, y: from.y, side: "right" as const, node: link.consumer },
        to: { x: to.x, y: to.y, side: "right" as const, node: link.provider },
        outOf: aroundConsumer.filter((frame) => !aroundProvider.includes(frame)),
        into: aroundProvider.filter((frame) => !aroundConsumer.includes(frame)),
      };
    });
    const routedSide = routeWires({ cards, frames: frameRects, wires, placed });
    for (const link of sideLinks) {
      const points = routedSide.get(link.id)!.points;
      // Its bends move with the innermost frame round both ends.
      const shared = framesRound(link.consumer).find((frame) => framesRound(link.provider).includes(frame)) ?? wrappers[0]?.id;
      routes.set(link.id, points.map((point, at) => ({ ...point,
        anchor: at === 0 ? link.consumer : at === points.length - 1 ? link.provider : shared })));
    }
  }
  // Each "needs" pin where its line starts (every route starts at what needs).
  const pinPoints = new Map<string, NonNullable<CanvasNode["pinPoints"]>>();
  const pinAt = (consumer: string, name: string, point: Point) => {
    const node = nodes.find((item) => item.id === consumer);
    if (!node) return;
    const right = Math.abs(point.x - node.x - node.width) < 1;
    pinPoints.set(consumer, [...(pinPoints.get(consumer) ?? []),
      { name, side: right ? "right" : "top", at: right ? point.y - node.y : point.x - node.x }]);
  };
  for (const edge of allEdges) {
    const route = edge.kind === "requires" ? routes.get(idOf(edge)) : undefined;
    if (route?.[0]) pinAt(edge.source, edge.asked, route[0]);
  }
  for (const stub of stubs) {
    const point = stubPoints.get(stub.id);
    if (point) pinAt(stub.node, stub.id.slice(`stub-${stub.node}-`.length), point);
  }
  for (const [at, node] of nodes.entries()) if (pinPoints.has(node.id)) nodes[at] = { ...node, pinPoints: pinPoints.get(node.id) };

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
    // What the iteration needs is above it; reads and wraps inside it go round its right.
    // What is needed is above what needs it, in a panel as from the iteration.
    const [from, to]: [Side, Side] = bothPanels || (framed(source) && inPanel(target))
      ? ["top", "bottom"]
      : framed(source) && framed(target)
        ? ["right", "right"]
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
      ...(framed(source) && framed(target) && kind !== "requires" ? { whenPointed: true } : {}),
    });
  }
  const problemsOf = input.problemsOf;
  const marked = problemsOf?.size
    ? nodes.map((node) => (problemsOf.get(node.id)?.length ? { ...node, problems: problemsOf.get(node.id) }
      : node.markers ? { ...node, markers: node.markers.map((marker) => (problemsOf.get(marker.step)?.length ? { ...marker, problem: true } : marker)) }
        : node))
    : nodes;
  return { nodes: marked, edges };
}

/** What is wrong with each component of an edit, by instance: what its
 * node in `nodes` says (its values refused or it is not configured, the
 * dependencies nothing fills, a step nothing orders), and a problem of the
 * edit located inside its entry. */
export function componentProblems(components: SessionComponent[],
  nodes: { name: string; config_problem?: string | null; unfilled?: string[]; unplaced?: string | null }[],
  problems: Problem[]): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const add = (instance: string, problem: string) => found.set(instance, [...(found.get(instance) ?? []), problem]);
  for (const node of nodes) {
    if (node.config_problem) add(node.name, node.config_problem);
    for (const unfilled of node.unfilled ?? []) add(node.name, unfilled);
    if (node.unplaced) add(node.name, node.unplaced);
  }
  for (const problem of problems) {
    const at = problem.location?.path ? componentAt(components, problem.location.path as Path) : null;
    if (at) add(at.component.instance, problem.message);
  }
  return found;
}
