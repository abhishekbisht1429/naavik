/** The session canvas, laid out: the steps in a centre lane in the order
 * they run, and above them a band of the other components in three groups
 * -- **Shared** (their entry comes from a file this session includes),
 * **This session** (its own file), **Framework defaults** (activated, not
 * written) -- with a Session settings node first. Pure, so it is tested
 * apart from the drawing (`SessionCanvas`). */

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

export interface CanvasNode {
  id: string;
  kind: "step" | "hook" | "resource" | "settings" | "group";
  label: string;
  /** The registered component (for a group or settings node: none). */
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
  x: number;
  y: number;
}

export interface CanvasEdge {
  id: string;
  source: string;
  target: string;
  /** `order`: the run order of the lane; the graph's kinds otherwise. */
  kind: "order" | "reads" | "requires" | "wraps" | "companion";
  label?: string;
}

export const SETTINGS = "session-settings";
const WIDTH = 210;
const ROW = 86;
const PER_ROW = 3;
const GAP = 50;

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

export function canvasLayout(input: CanvasInput): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  const { graph, base, sessionFile, components, files, changed } = input;
  const entries = new Map(components.map((component) => [component.instance, component.path]));
  const placed = (name: string): Pick<CanvasNode, "group" | "entry" | "origin" | "sharedWith" | "changed"> => {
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

  const nodes: CanvasNode[] = [
    {
      id: SETTINGS,
      kind: "settings",
      label: "Session settings",
      entry: ["session_config"],
      changed: changedUnder(changed, ["session_config"]) + changedUnder(changed, ["role_bindings"]),
      x: 0,
      y: 40,
    },
  ];
  const band = graph.nodes.filter((node) => node.category !== "step");
  let x = WIDTH + GAP;
  let rows = 1;
  for (const group of ["shared", "own", "defaults"] as Group[]) {
    const members = band.filter((node) => placed(node.name).group === group);
    if (members.length === 0) continue;
    nodes.push({ id: `group-${group}`, kind: "group", label: GROUP_TITLES[group], group, changed: 0, x, y: 0 });
    members.forEach((node, index) => {
      nodes.push({
        id: node.name,
        kind: node.category === "hook" ? "hook" : "resource",
        label: node.name,
        component: node.component,
        keysUnknown: node.keys_unknown,
        ...placed(node.name),
        x: x + (index % PER_ROW) * WIDTH,
        y: 40 + Math.floor(index / PER_ROW) * ROW,
      });
    });
    rows = Math.max(rows, Math.ceil(members.length / PER_ROW));
    x += Math.min(members.length, PER_ROW) * WIDTH + GAP;
  }
  const lane = 40 + rows * ROW + 70;
  // A step called twice (two methods) is one node.
  const steps = [...new Set(graph.steps.map((call) => call.node))];
  steps.forEach((name, index) => {
    const node = graph.nodes.find((item) => item.name === name);
    nodes.push({
      id: name,
      kind: "step",
      label: name,
      component: node?.component,
      keysUnknown: node?.keys_unknown,
      ...placed(name),
      x: index * WIDTH,
      y: lane,
    });
  });

  const shown = new Set(nodes.map((node) => node.id));
  const edges: CanvasEdge[] = steps.slice(1).map((name, index) => ({
    id: `order-${steps[index]}-${name}`,
    source: steps[index]!,
    target: name,
    kind: "order",
  }));
  for (const edge of graph.edges) {
    if (!shown.has(edge.source) || !shown.has(edge.target)) continue;
    const kind = edge.kind as CanvasEdge["kind"];
    edges.push({
      // A read runs from the key's writer to its reader.
      id: `${kind}-${edge.source}-${edge.target}-${edge.asked}`,
      source: kind === "reads" ? edge.target : edge.source,
      target: kind === "reads" ? edge.source : edge.target,
      kind,
      label: kind === "reads" ? edge.asked : undefined,
    });
  }
  return { nodes, edges };
}
