/** What a session recorded as a tree of its values' names, split at "/": `geometry/dice` and `geometry/iou` are
 * `geometry` with two branches. A name that is also the start of others (`loss` beside `loss/train`) is a leaf of its
 * own under its node. And where on the line of its batches each recording is. Pure: drawn by `RecordedTree`. */

import type { Model } from "../../api/models";
import type { TreeNode } from "../../ui/tree/layout";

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
