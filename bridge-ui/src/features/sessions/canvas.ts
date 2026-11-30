/** The session canvas, laid out. Pure, so it is tested apart from the
 * drawing (`SessionCanvas`).
 *
 * On the left, the iteration, top to bottom: the steps in the order they
 * run, inside a frame per iteration hook -- the outermost is the hook whose
 * `pre_iteration_callback` runs first and `post_iteration_callback` last
 * (the engine calls them in one order, then its reverse) -- the frames of
 * one tier inside a band naming it. Above it the hooks that run only
 * around the session, and the Session settings. On the right, a panel per
 * group of the other components -- **Shared** (their entry comes from a
 * file this session includes), **This session**, **Framework defaults**
 * (activated, not written) -- laid out in layers by what each needs (what
 * is needed below what needs it). Positions are absolute; `parent` is the
 * node a node is drawn inside. */

import dagre from "@dagrejs/dagre";

import type { Model } from "../../api/models";
import { addressOf, type ConfigNode, leaves, type Path, type SessionComponent } from "../configs/session";

export type ExecutionGraph = Model<"ExecutionGraphView">;
export type ConfigFileGraph = Model<"ConfigFileGraphView">;

export type Group = "shared" | "own" | "defaults";

export const GROUP_TITLES: Record<Group, string> = {
  shared: "Shared",
  own: "This session",
  defaults: "Framework defaults",
};

export type CanvasKind = "settings" | "step" | "hook" | "session-hook" | "tier" | "panel" | "resource";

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
  /** The node it is drawn inside. */
  parent?: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export type EdgeKind = "order" | "reads" | "requires" | "wraps" | "companion";
export type Side = "top" | "bottom" | "left" | "right";

export interface CanvasEdge {
  id: string;
  source: string;
  target: string;
  kind: EdgeKind;
  /** Where it leaves its source and reaches its target. */
  from: Side;
  to: Side;
  label?: string;
  /** Drawn only when asked for (what each step and hook needs). */
  onRequest: boolean;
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
export const FOOT = 24;
const PAD = 14;
const STEP_GAP = 52;
const COLUMN_GAP = 140;
const PANEL_GAP = 60;

/** Wide enough for its name (and its component's) without cutting either. */
export function boxWidth(label: string, component?: string): number {
  const text = Math.max(label.length * 7.6, (component && component !== label ? component.length : 0) * 6.6);
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.ceil(text) + 32));
}

function boxHeight(node: Pick<CanvasNode, "component" | "label" | "changed" | "keysUnknown" | "group">): number {
  const subtitle = node.component && node.component !== node.label ? 16 : 0;
  const chips = node.group || node.changed > 0 || node.keysUnknown ? 22 : 0;
  return 34 + subtitle + chips;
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

export function canvasLayout(input: CanvasInput): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  const { graph, base, sessionFile, components, files, changed } = input;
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
      ...placed(name),
    };
  };
  const nodes: CanvasNode[] = [];

  // The settings, and the hooks around the session, above the iteration.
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
  let top = 80;

  const steps = unique(graph.steps.map((call) => call.node));
  const iterationHooks = unique(graph.pre_iteration.map((call) => call.node));
  const sessionHooks = unique(graph.setup.map((call) => call.node)).filter(
    (name) => byName.get(name)?.category === "hook" && !iterationHooks.includes(name),
  );
  if (sessionHooks.length) {
    let x = 0;
    let rowHeight = 0;
    for (const name of sessionHooks) {
      const node = component(name, "session-hook");
      const width = boxWidth(node.label, node.component);
      rowHeight = Math.max(rowHeight, boxHeight(node));
      nodes.push({ ...node, x, y: top, width, height: boxHeight(node) });
      x += width + 16;
    }
    top += rowHeight + 50;
  }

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

  // From the inside out: the steps, then each wrapper around them.
  const stepNodes = steps.map((name) => component(name, "step"));
  const stepWidth = Math.max(MIN_WIDTH, ...stepNodes.map((node) => boxWidth(node.label, node.component)));
  const stepsHeight = stepNodes.reduce((sum, node) => sum + boxHeight(node), 0) + STEP_GAP * Math.max(0, stepNodes.length - 1);
  const sizes: { width: number; height: number }[] = [];
  let width = stepWidth;
  let height = stepsHeight;
  for (const wrapper of [...wrappers].reverse()) {
    width = Math.max(width + 2 * PAD, boxWidth(wrapper.label) + 2 * PAD);
    height += HEAD + (wrapper.kind === "hook" ? FOOT : PAD);
    sizes.unshift({ width, height });
  }
  let x = 0;
  let y = top;
  let parent: string | undefined;
  wrappers.forEach((wrapper, index) => {
    nodes.push({ ...wrapper, parent, x, y, ...sizes[index]! });
    parent = wrapper.id;
    x += PAD;
    y += HEAD;
  });
  const columnWidth = sizes[0]?.width ?? stepWidth;
  const innerWidth = sizes.length ? sizes.at(-1)!.width - 2 * PAD : stepWidth;
  for (const node of stepNodes) {
    const nodeHeight = boxHeight(node);
    nodes.push({ ...node, parent, x: x + (innerWidth - stepWidth) / 2, y, width: stepWidth, height: nodeHeight });
    y += nodeHeight + STEP_GAP;
  }

  // The panels: the other components, each group laid out in layers.
  const others = graph.nodes.filter(
    (node) => node.category !== "step" && !iterationHooks.includes(node.name) && !sessionHooks.includes(node.name),
  );
  let panelX = columnWidth + COLUMN_GAP;
  for (const group of ["shared", "own", "defaults"] as Group[]) {
    const members = others.filter((node) => placed(node.name).group === group);
    if (members.length === 0) continue;
    const layered = new dagre.graphlib.Graph();
    layered.setGraph({ rankdir: "TB", nodesep: 28, ranksep: 56, marginx: PAD, marginy: PAD });
    layered.setDefaultEdgeLabel(() => ({}));
    const inside = new Map(members.map((node) => [node.name, component(node.name, node.category === "hook" ? "hook" : "resource")]));
    for (const [name, node] of inside) layered.setNode(name, { width: boxWidth(node.label, node.component), height: boxHeight(node) });
    for (const edge of graph.edges) {
      if (edge.kind === "requires" && inside.has(edge.source) && inside.has(edge.target)) layered.setEdge(edge.source, edge.target);
    }
    dagre.layout(layered);
    const size = layered.graph();
    const panel = `panel-${group}`;
    const panelWidth = Math.max(MIN_WIDTH + 2 * PAD, size.width ?? 0, boxWidth(GROUP_TITLES[group]) + 2 * PAD);
    nodes.push({ id: panel, kind: "panel", label: GROUP_TITLES[group], group, changed: 0, x: panelX, y: top, width: panelWidth, height: (size.height ?? 0) + HEAD });
    for (const [name, node] of inside) {
      const at = layered.node(name);
      nodes.push({ ...node, parent: panel, x: panelX + at.x - at.width / 2, y: top + HEAD + at.y - at.height / 2, width: at.width, height: at.height });
    }
    panelX += panelWidth + PANEL_GAP;
  }

  // The edges: the run order down the lane, then the graph's own.
  const shown = new Map(nodes.map((node) => [node.id, node]));
  const inLane = (id: string) => shown.get(id)?.kind === "step";
  const inPanel = (id: string) => shown.get(id)?.parent?.startsWith("panel-") ?? false;
  const edges: CanvasEdge[] = steps.slice(1).map((name, index) => ({
    id: `order-${steps[index]}-${name}`,
    source: steps[index]!,
    target: name,
    kind: "order",
    from: "bottom",
    to: "top",
    onRequest: false,
  }));
  for (const edge of graph.edges) {
    if (!shown.has(edge.source) || !shown.has(edge.target)) continue;
    const kind = edge.kind as EdgeKind;
    // A read runs from the key's writer to its reader.
    const [source, target] = kind === "reads" ? [edge.target, edge.source] : [edge.source, edge.target];
    const vertical = (inLane(source) && inLane(target)) || (inPanel(source) && inPanel(target));
    edges.push({
      id: `${kind}-${edge.source}-${edge.target}-${edge.asked}`,
      source,
      target,
      kind,
      label: kind === "reads" ? edge.asked : undefined,
      from: vertical ? "bottom" : "right",
      to: vertical ? "top" : "left",
      // What a step or a hook needs is many lines: drawn when asked for.
      onRequest: (kind === "requires" || kind === "companion") && !(inPanel(source) && inPanel(target)),
    });
  }
  return { nodes, edges };
}
