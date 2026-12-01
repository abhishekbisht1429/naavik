/** The session canvas, laid out. Pure, so it is tested apart from the
 * drawing (`SessionCanvas`).
 *
 * Top to bottom: the Session settings and the hooks that run only around
 * the session; a panel per group of the other components -- **This
 * session** first, above the steps, then **Shared** (their entry comes
 * from a file this session includes) and **Framework defaults**
 * (activated, not written) -- each laid out in layers by what needs what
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
import { gapFor, LANE_GAP, type LaneLink, type Link, type PanelShape, type Point, routeEdges } from "./routes";
import { addressOf, componentAt, type ConfigNode, leaves, type Path, type Problem, type SessionComponent } from "../configs/session";

export type ExecutionGraph = Model<"ExecutionGraphView">;
export type ConfigFileGraph = Model<"ConfigFileGraphView">;

export type Group = "shared" | "own" | "defaults" | "drafts" | "roles";

export const GROUP_TITLES: Record<Group, string> = {
  shared: "Shared",
  own: "This session",
  defaults: "Framework defaults",
  drafts: "Not placed: the edit does not plan",
  roles: "Unfilled roles",
};

export type CanvasKind = "settings" | "step" | "hook" | "session-hook" | "tier" | "panel" | "resource" | "role";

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
  /** A hook's tier (`outermost`, `default`); a tier band's own. */
  tier?: string | null;
  /** The node it is drawn inside (and cannot be dragged out of). */
  parent?: string;
  /** The role this component fills (or, for an unfilled role's node, is). */
  role?: string;
  /** How many input pins it has (its declared dependencies), in edit mode. */
  pins?: number;
  /** In the edit, not in the session as last planned (shown before it plans). */
  draft?: boolean;
  /** What is wrong with it (its values refused, a value that does not apply): drawn red. */
  problems?: string[];
  x: number;
  y: number;
  width: number;
  height: number;
}

export type EdgeKind = "order" | "reads" | "requires" | "wraps" | "companion";
export type Side = "top" | "bottom" | "left" | "right";

/** Where a read between steps that are not next to each other runs: down
 * its track, `TRACK_START + track * TRACK_GAP` right of the wider step's
 * edge; its label `labelAt` of the way from its source's end to its
 * target's; each end `offset` below its step's middle (above, when
 * negative), so that the reads at one step do not start on one point. */
export interface Track {
  track: number;
  labelAt: number;
  sourceOffset: number;
  targetOffset: number;
}

export const TRACK_START = 22;
export const TRACK_GAP = 16;

/** A read between a step and a hook wrapping it: level with the step
 * (`at`: which end it is), `offset` below its middle, from the step's
 * right side to the frame's. */
export interface Across {
  at: "source" | "target";
  offset: number;
}

export interface CanvasEdge {
  id: string;
  source: string;
  target: string;
  kind: EdgeKind;
  /** Where it leaves its source and reaches its target. */
  from: Side;
  to: Side;
  label?: string;
  /** A read on a track of its own (see `Track`). */
  track?: Track;
  /** A read between a step and a hook around it (see `Across`). */
  across?: Across;
  /** Its own path, apart from every other routed edge (see `routes`). */
  route?: Point[];
  /** Drawn only when asked for (what each step and hook needs). */
  onRequest: boolean;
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
const FRAME_SIDE = 12;
/** Room in a frame's title for its chips (default, shared, changed) beside its name. */
const CHIP_ROOM = 96;
const STEP_GAP = 52;
/** A label's row in a gap between steps. */
const LABEL_ROW = 20;
const ROW_GAP = 70;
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

/** About as wide as an edge's label is drawn. */
function labelWidth(label: string): number {
  return Math.ceil(label.length * 6.4) + 12;
}

function boxHeight(node: Pick<CanvasNode, "component" | "label" | "changed" | "keysUnknown" | "group" | "role" | "pins">): number {
  const subtitle = node.component && node.component !== node.label ? 16 : 0;
  const chips = node.group || node.changed > 0 || node.keysUnknown ? 22 : 0;
  // A role's title line and its selector; room under the input pins along its top.
  const role = node.role ? 46 : 0;
  const pins = node.pins ? 6 : 0;
  return 34 + subtitle + chips + role + pins;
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
  /** Edit mode: the edit's components not in `graph` (drawn apart, as drafts). */
  drafts?: SessionComponent[];
  /** Each component's category by its registered name (for drafts). */
  kindOf?: (component: string) => "resource" | "hook" | "step" | undefined;
  /** The role each instance fills; the roles nothing fills. */
  roleOf?: Map<string, string>;
  unfilledRoles?: { name: string; category: "resource" | "hook" | "step" }[];
  /** How many input pins each instance has (edit mode). */
  pinsOf?: Map<string, number>;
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

// -- the reads between steps ------------------------------------------------------------------

/** What one step reads from another: every key, once. */
interface StepRead {
  source: string;
  target: string;
  keys: string[];
}

/** Each read on a track: the shorter nearer the steps, a track shared only
 * by reads whose spans (first step to last, both counted) do not meet; its
 * label in the gap of its span with the fewest labels so far (`slot`: how
 * many came before it there). */
function tracked(reads: StepRead[], index: Map<string, number>, gaps: number) {
  const span = (read: StepRead): [number, number] => {
    const [a, b] = [index.get(read.source)!, index.get(read.target)!];
    return [Math.min(a, b), Math.max(a, b)];
  };
  const order = [...reads].sort((a, b) => {
    const [[a0, a1], [b0, b1]] = [span(a), span(b)];
    return a1 - a0 - (b1 - b0) || a0 - b0;
  });
  const taken: [number, number][][] = [];
  const labels = Array.from({ length: gaps }, () => 0);
  const placed = new Map<StepRead, { track: number; gap: number; slot: number }>();
  for (const read of order) {
    const [first, last] = span(read);
    let track = 0;
    while ((taken[track] ?? []).some(([a, b]) => a <= last && first <= b)) track += 1;
    (taken[track] ??= []).push([first, last]);
    let gap = first;
    for (let each = first; each < last; each += 1) if (labels[each]! < labels[gap]!) gap = each;
    placed.set(read, { track, gap, slot: labels[gap]! });
    labels[gap]! += 1;
  }
  return { placed, labels };
}

// -- the layout ------------------------------------------------------------------------------

type Placed = Pick<CanvasNode, "group" | "entry" | "origin" | "sharedWith" | "changed">;
type Unplaced = Omit<CanvasNode, "x" | "y" | "width" | "height" | "parent">;

const pair = (source: string, target: string) => JSON.stringify([source, target]);

export function canvasLayout(input: CanvasInput): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  const { graph, base, sessionFile, components, files, changed, drafts = [], kindOf, roleOf, unfilledRoles = [], pinsOf } = input;
  const entries = new Map(components.map((component) => [component.instance, component.path]));
  const byName = new Map(graph.nodes.map((node) => [node.name, node]));
  const placed = (name: string): Placed => {
    const entry = entries.get(name);
    if (!entry) return { group: "defaults", changed: 0 };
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
      tier: node?.tier ?? null,
      role: roleOf?.get(name),
      pins: pinsOf?.get(name),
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
  const steps = unique(graph.steps.map((call) => call.node));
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
  const framedNames = new Set([...steps, ...iterationHooks]);
  const oriented = (edge: ExecutionGraph["edges"][number]) =>
    edge.kind === "reads" ? [edge.target, edge.source] as const : [edge.source, edge.target] as const;
  const idOf = (edge: ExecutionGraph["edges"][number]) => `${edge.kind}-${edge.source}-${edge.target}-${edge.asked}`;
  // Inside a panel: what needs, what is needed, and what activates or wraps another.
  const links: (Link & { group: Group })[] = graph.edges.flatMap((edge) => {
    const group = groupOf.get(edge.source);
    if (edge.kind === "reads" || edge.source === edge.target || !group || groupOf.get(edge.target) !== group) return [];
    return [{ id: idOf(edge), source: edge.source, target: edge.target, group }];
  });
  // Between the iteration and a panel.
  const lanes: LaneLink[] = graph.edges.flatMap((edge): LaneLink[] => {
    const [source, target] = oriented(edge);
    if (framedNames.has(source) && groupOf.has(target)) return [{ id: idOf(edge), framed: source, member: target, reversed: false }];
    if (groupOf.has(source) && framedNames.has(target)) return [{ id: idOf(edge), framed: target, member: source, reversed: true }];
    return [];
  });
  const shapes: PanelShape[] = [];
  const panelOf = new Map<string, string>();
  let panelX = 0;
  let panelsHeight = 0;
  // Unfilled roles, and what the edit adds before it plans: each a column of boxes in a panel of its own.
  const columns: [Group, Unplaced[]][] = [
    ["roles", unfilledRoles.map((role) => ({ id: `role:${role.name}`, kind: "role" as const, label: role.name, role: role.name,
      component: role.category, group: "roles" as const, changed: 0 }))],
    ["drafts", drafts.map((item) => ({ ...component(item.instance, kindOf?.(item.component) ?? "resource"),
      component: item.component, group: "drafts" as const, entry: item.path, draft: true, changed: changedUnder(changed, item.path) }))],
  ];
  for (const [group, members] of columns) {
    if (members.length === 0) continue;
    const panel = `panel-${group}`;
    const width = Math.max(MIN_WIDTH, boxWidth(GROUP_TITLES[group]), ...members.map((node) => boxWidth(node.label, node.component))) + 2 * PAD;
    let y = top + HEAD;
    const boxes = members.map((node) => {
      const height = boxHeight(node);
      const box = { ...node, parent: panel, x: panelX + PAD, y, width: width - 2 * PAD, height };
      y += height + 16;
      return box;
    });
    const height = y - top + PAD - 16;
    nodes.push({ id: panel, kind: "panel", label: GROUP_TITLES[group], group, changed: 0, x: panelX, y: top, width, height });
    nodes.push(...boxes);
    for (const box of boxes) panelOf.set(box.id, panel);
    shapes.push({ id: panel, box: { id: panel, x: panelX, y: top, width, height }, rankOf: new Map(), ranks: [], passes: new Map() });
    panelX += width + PANEL_GAP;
    panelsHeight = Math.max(panelsHeight, height);
  }
  for (const group of ["own", "shared", "defaults"] as Group[]) {
    const members = others.filter((node) => groupOf.get(node.name) === group);
    if (members.length === 0) continue;
    const panel = `panel-${group}`;
    const inside = new Map(members.map((node) => [node.name, component(node.name, node.category === "hook" ? "hook" : "resource")]));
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

  // The reads between steps, each pair once with its keys together: from
  // the step just before, on the arrow between them; else on a track.
  const index = new Map(steps.map((name, at) => [name, at]));
  const reads = new Map<string, StepRead>();
  for (const edge of graph.edges) {
    if (edge.kind !== "reads" || !index.has(edge.source) || !index.has(edge.target) || edge.source === edge.target) continue;
    const [source, target] = [edge.target, edge.source];
    const read = reads.get(pair(source, target)) ?? { source, target, keys: [] };
    if (!read.keys.includes(edge.asked)) read.keys.push(edge.asked);
    reads.set(pair(source, target), read);
  }
  const nextTo = (read: StepRead) => index.get(read.target)! - index.get(read.source)! === 1;
  const farReads = [...reads.values()].filter((read) => !nextTo(read));
  const { placed: tracks, labels } = tracked(farReads, index, Math.max(0, steps.length - 1));
  const gapHeights = labels.map((count) => Math.max(STEP_GAP, 32 + count * LABEL_ROW));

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
  const stepNodes = steps.map((name) => component(name, "step"));
  const stepWidth = Math.max(MIN_WIDTH, ...stepNodes.map((node) => boxWidth(node.label, node.component)));
  const trackRoom = Math.max(0, ...farReads.map((read) => TRACK_START + tracks.get(read)!.track * TRACK_GAP + labelWidth(read.keys.join(", ")) + 8));
  const stepsHeight = stepNodes.reduce((sum, node) => sum + boxHeight(node), 0) + gapHeights.reduce((sum, gap) => sum + gap, 0);
  const sizes: { width: number; height: number }[] = [];
  // The tracks' room on both sides, so that the steps are in the middle.
  let width = stepWidth + 2 * trackRoom;
  let height = stepsHeight;
  for (const wrapper of [...wrappers].reverse()) {
    // Its title on one line: the name (and "· before" for a hook) and its chips.
    const title = wrapper.kind === "hook" ? `${wrapper.label} · before` : wrapper.label;
    // A hook role's name and selector beside its title.
    const roleRoom = wrapper.role ? titleWidth(`role · ${wrapper.role}`) + 180 : 0;
    width = Math.max(width + 2 * FRAME_SIDE, titleWidth(title) + (wrapper.kind === "hook" ? CHIP_ROOM : 0) + roleRoom + 2 * FRAME_SIDE);
    height += FRAME_HEAD + (wrapper.kind === "hook" ? FOOT : PAD);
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
    y += FRAME_HEAD;
  });
  const x = around ? around.x + (around.width - stepWidth) / 2 : shift;
  const middles = new Map<string, number>();
  const gapTops: number[] = [];
  stepNodes.forEach((node, at) => {
    const nodeHeight = boxHeight(node);
    nodes.push({ ...node, parent, x, y, width: stepWidth, height: nodeHeight });
    middles.set(node.id, y + nodeHeight / 2);
    gapTops.push(y + nodeHeight);
    y += nodeHeight + (gapHeights[at] ?? 0);
  });

  // The edges: the run order down the lane (with what the next step reads).
  const shown = new Map(nodes.map((node) => [node.id, node]));
  const edges: CanvasEdge[] = steps.slice(1).map((name, at) => {
    const read = reads.get(pair(steps[at]!, name));
    return {
      id: `order-${steps[at]}-${name}`,
      source: steps[at]!,
      target: name,
      kind: "order" as const,
      from: "bottom" as const,
      to: "top" as const,
      ...(read ? { label: read.keys.join(", ") } : {}),
      onRequest: false,
    };
  });

  // The reads on tracks: at each step, their ends spread out by track.
  const ends = new Map<string, { key: string; track: number; source: boolean }[]>();
  for (const read of farReads) {
    for (const end of ["source", "target"] as const) {
      const list = ends.get(read[end]) ?? [];
      list.push({ key: `${end}:${pair(read.source, read.target)}`, track: tracks.get(read)!.track, source: end === "source" });
      ends.set(read[end], list);
    }
  }
  const offsets = new Map<string, number>();
  for (const [step, list] of ends) {
    const room = (shown.get(step)!.height - 12) / 2;
    list.sort((a, b) => a.track - b.track || Number(b.source) - Number(a.source));
    list.forEach((item, at) => offsets.set(item.key, Math.max(-room, Math.min(room, (at - (list.length - 1) / 2) * 8))));
  }
  for (const read of farReads) {
    const { track, gap, slot } = tracks.get(read)!;
    const sourceOffset = offsets.get(`source:${pair(read.source, read.target)}`)!;
    const targetOffset = offsets.get(`target:${pair(read.source, read.target)}`)!;
    const [start, end] = [middles.get(read.source)! + sourceOffset, middles.get(read.target)! + targetOffset];
    const labelY = gapTops[gap]! + 26 + slot * LABEL_ROW;
    edges.push({
      id: `reads-${read.source}-${read.target}`,
      source: read.source,
      target: read.target,
      kind: "reads",
      from: "right",
      to: "right",
      label: read.keys.join(", "),
      track: { track, labelAt: (labelY - start) / (end - start), sourceOffset, targetOffset },
      onRequest: false,
    });
  }

  // The edges in a panel, and between the iteration and a panel: each on a route of its own.
  const routes = routeEdges({
    boxes: new Map(nodes.map((node) => [node.id, node])),
    frames: new Set(iterationHooks),
    panels: shapes,
    panelOf,
    links,
    lanes,
    laneTop,
    iterationLeft: 0,
    iteration: wrappers[0]?.id,
    head: FRAME_HEAD,
  });

  // The graph's own edges.
  const inLane = (id: string) => shown.get(id)?.kind === "step";
  const inPanel = (id: string) => shown.get(id)?.parent?.startsWith("panel-") ?? false;
  const framed = (id: string) => inLane(id) || (shown.get(id)?.kind === "hook" && !inPanel(id));
  const frame = (id: string) => shown.get(id)?.kind === "hook" && !inPanel(id);
  const across = new Map<string, StepRead>();
  for (const edge of graph.edges) {
    if (!shown.has(edge.source) || !shown.has(edge.target)) continue;
    const kind = edge.kind as EdgeKind;
    // A read runs from the key's writer to its reader.
    const [source, target] = kind === "reads" ? [edge.target, edge.source] : [edge.source, edge.target];
    if (kind === "reads" && inLane(source) && inLane(target)) continue;
    if (kind === "reads" && ((inLane(source) && frame(target)) || (frame(source) && inLane(target)))) {
      const read = across.get(pair(source, target)) ?? { source, target, keys: [] };
      if (!read.keys.includes(edge.asked)) read.keys.push(edge.asked);
      across.set(pair(source, target), read);
      continue;
    }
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
      label: kind === "reads" ? edge.asked : undefined,
      from,
      to,
      ...(route ? { route } : {}),
      // What a step or a hook needs is many lines: drawn when asked for.
      onRequest: (kind === "requires" || kind === "companion") && !bothPanels,
      ...(framed(source) && framed(target) ? { whenPointed: true } : {}),
    });
  }
  // Level with their step, a few apart where one step has several.
  const atStep = new Map<string, StepRead[]>();
  for (const read of across.values()) {
    const step = inLane(read.source) ? read.source : read.target;
    atStep.set(step, [...(atStep.get(step) ?? []), read]);
  }
  for (const [step, list] of atStep) {
    const room = (shown.get(step)!.height - 12) / 2;
    list.forEach((read, at) => {
      edges.push({
        id: `reads-${read.source}-${read.target}`,
        source: read.source,
        target: read.target,
        kind: "reads",
        from: "right",
        to: "right",
        label: read.keys.join(", "),
        across: { at: read.source === step ? "source" : "target", offset: Math.max(-room, Math.min(room, (at - (list.length - 1) / 2) * 8)) },
        onRequest: false,
        whenPointed: true,
      });
    });
  }
  const problemsOf = input.problemsOf;
  const marked = problemsOf?.size
    ? nodes.map((node) => (problemsOf.get(node.id)?.length ? { ...node, problems: problemsOf.get(node.id) } : node))
    : nodes;
  return { nodes: marked, edges };
}

/** What is wrong with each component of an edit, by instance: its values
 * its schema refuses (`config_problem` of its node in `nodes`), a problem
 * of the edit located inside its entry, and `unplaced` (the edit does not
 * plan, so it is not drawn in its place) with why. */
export function componentProblems(components: SessionComponent[], nodes: { name: string; config_problem?: string | null }[],
  problems: Problem[], unplaced: { instances: string[]; why: string } = { instances: [], why: "" }): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const add = (instance: string, problem: string) => found.set(instance, [...(found.get(instance) ?? []), problem]);
  for (const node of nodes) if (node.config_problem) add(node.name, node.config_problem);
  for (const problem of problems) {
    const at = problem.location?.path ? componentAt(components, problem.location.path as Path) : null;
    if (at) add(at.component.instance, problem.message);
  }
  for (const instance of unplaced.instances) add(instance, unplaced.why);
  return found;
}
