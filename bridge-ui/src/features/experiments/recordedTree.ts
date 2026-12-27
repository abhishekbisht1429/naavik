/** What a session recorded as a tree of its values' names, split at "/": `geometry/dice` and `geometry/iou` are
 * `geometry` with two branches. A name that is also the start of others (`loss` beside `loss/train`) is a leaf of its
 * own under its node. And where on the line of its batches each recording is. Pure: drawn by `RecordedTree`. */

import type { Model } from "../../api/models";
import { LABEL_SIZE, textWidth } from "../../ui/tree/frame";
import type { TreeLayout, TreeNode } from "../../ui/tree/layout";

export type Recorded = Model<"QuantityView">;
/** Iterations, as runs (first, last, step) of evenly spaced ones. */
export type Runs = readonly (readonly [number, number, number])[];

/** What a leaf is called whose name is also the start of others. */
export const ITSELF = "(value)";

export function recordedTree(root: string, names: readonly string[]): TreeNode {
  const build = (label: string, id: string, depth: number, under: { rest: string[]; name: string }[]): TreeNode => {
    const own = under.find(({ rest }) => rest.length === 0);
    if (own && under.length === 1 && depth > 0) return { id, level: null, label, depth, children: [], runs: [own.name], run: own.name };
    const parts = new Map<string, { rest: string[]; name: string }[]>();
    for (const { rest, name } of under) {
      if (rest.length === 0) continue;
      parts.set(rest[0]!, [...(parts.get(rest[0]!) ?? []), { rest: rest.slice(1), name }]);
    }
    const children = [
      ...(own ? [{ id: `${id}\u0000`, level: null, label: ITSELF, depth: depth + 1, children: [], runs: [own.name], run: own.name }] : []),
      ...[...parts].map(([part, held]) => build(part, `${id}/${part}`, depth + 1, held)),
    ];
    return { id, level: null, label, depth, children, runs: children.flatMap((child) => child.runs), run: null };
  };
  return build(root, "", 0, names.map((name) => ({ rest: name.split("/"), name })));
}

/** The batches the lines run over: 1 to how many the session goes through, or, not said (or a session that counts
 * on from its checkpoint), those recorded. */
export function batchRange(recorded: readonly Recorded[], total: number | null): [number, number] {
  const first = Math.min(...recorded.map((each) => each.first_iteration));
  const last = Math.max(...recorded.map((each) => each.last_iteration));
  return total !== null && last <= total ? [Math.min(1, first), total] : [first, last];
}

/** The iterations of `runs` within [low, high] to draw a dot at, at most one in `least` iterations, in order. */
export function dotsOf(runs: Runs, low: number, high: number, least: number): number[] {
  const found: number[] = [];
  for (const [first, last, step] of runs) {
    const stride = step * Math.max(1, Math.ceil(least / step));
    const from = first >= low ? first : first + Math.ceil((low - first) / step) * step;
    for (let at = from; at <= Math.min(last, high); at += stride) {
      if (found.length === 0 || at - found.at(-1)! >= least) found.push(at);
    }
  }
  return found;
}

/** Every batch any of `each` was recorded at, as runs in order of their start. */
export function together(each: readonly Recorded[]): Runs {
  const runs = new Map(each.flatMap(({ recorded_at }) => recorded_at.map((run) => [run.join(), run] as const)));
  return [...runs.values()].sort((a, b) => a[0] - b[0]);
}

/** A node of the tree drawn round its root: how far out it is (its depth's circle), at which angle (radians, clockwise
 * from the right), and its name's box. */
export interface RoundNode { node: TreeNode; radius: number; angle: number; label: string; wide: number }

export interface RoundLayout {
  nodes: RoundNode[];
  /** The leaves shown (or closed branches), in order round the circle. */
  leaves: RoundNode[];
  /** Each depth's circle, the root's children's first. */
  circles: number[];
  /** Where the lines of the batches start, past every name, and end. */
  from: number;
  to: number;
  /** The names are written along their spokes: too many to stand level without covering each other. */
  turned: boolean;
}

/** The height of a name's box, the least distance between two circles and the most looked for before names are turned. */
export const NAME_HEIGHT = 20;
const LEAST_STEP = 54;
const MOST_STEP = 112;
/** How long the lines of the batches are. */
const LINE = 150;

export const pointAt = (radius: number, angle: number) => ({ x: radius * Math.cos(angle), y: radius * Math.sin(angle) });

/** The tree round its root: each depth on a circle, the circles as far apart as each other, the leaves spread evenly
 * round (from the top, clockwise), a parent at the middle of its children. The circles are as close as leaves every
 * name readable. */
export function roundLayout(layout: TreeLayout, nameOf: (node: TreeNode) => string): RoundLayout {
  const count = layout.rows.length;
  const depth = Math.max(1, layout.depth);
  const at = layout.nodes.map(({ node, y }) => {
    const label = nameOf(node);
    return { node, label, wide: textWidth(label, LABEL_SIZE) + 14, angle: -Math.PI / 2 + (2 * Math.PI * (y + 0.5)) / count };
  });
  const placed = (step: number): RoundNode[] => at.map((each) => ({ ...each, radius: each.node.depth * step }));
  const clear = (nodes: RoundNode[]) => {
    const boxes = nodes.map(({ radius, angle, wide }) => ({ ...pointAt(radius, angle), wide }));
    return boxes.every((a, index) => boxes.slice(index + 1).every((b) =>
      Math.abs(a.x - b.x) >= (a.wide + b.wide) / 2 + 4 || Math.abs(a.y - b.y) >= NAME_HEIGHT + 4));
  };
  let step = LEAST_STEP;
  // (Names of hundreds of values never stand level: not looked for.)
  let level = count <= 60;
  while (level && !clear(placed(step))) {
    step += 6;
    if (step > MOST_STEP) level = false;
  }
  const widest = Math.max(...at.map((each) => each.wide));
  if (!level) {
    // Along its spoke a name is its height wide round the circle, and its length out from it.
    step = Math.max(LEAST_STEP, widest + 14);
    for (let deep = 1; deep <= depth; deep += 1) {
      const angles = at.filter((each) => each.node.depth === deep).map((each) => each.angle).sort((a, b) => a - b);
      const least = Math.min(...angles.slice(1).map((angle, index) => angle - angles[index]!));
      if (Number.isFinite(least)) step = Math.max(step, NAME_HEIGHT / (deep * least));
    }
  }
  const nodes = placed(step);
  const from = depth * step + widest / 2 + 12;
  const byId = new Map(nodes.map((each) => [each.node.id, each]));
  return { nodes, leaves: layout.rows.map((node) => byId.get(node.id)!), circles: Array.from({ length: depth }, (_, index) => (index + 1) * step),
    from, to: from + LINE, turned: !level };
}
