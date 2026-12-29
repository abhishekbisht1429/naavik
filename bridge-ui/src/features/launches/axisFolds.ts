/** An axis of training folded to the checkpoints that matter (`kept`: the analysed ones, say): those places alone,
 * evenly spaced, least first; every stretch between two of them (and before the first, after the last) where other
 * checkpoints are is a break, a point on the axis that stays as narrow as it is drawn however it is zoomed. The other
 * checkpoints are not drawn: what a break hides is said (on the scale: of every run; on a run's row: of that run).
 * The folded axis is an `Axis` like any other (its places in folded units), so what draws an axis draws it alike. Pure. */

import { plural } from "../missions/describe";
import { type Axis, type AxisKind, axisText, type TreeRuns } from "./experimentTree";

/** A break: where it is on the folded axis; the checkpoints it hides, and the first and last place along training
 * they are at (as `Axis.kind` says). */
export interface Fold {
  at: number;
  checkpoints: number;
  first: number;
  last: number;
}

export interface FoldedAxis extends Axis {
  /** The breaks of every run together: where any run has checkpoints not kept. */
  folds: Fold[];
  /** A run's own breaks: where it has checkpoints not kept (at a place another run kept too). */
  foldsOf: (run: string) => Fold[];
  /** The places kept, on the folded axis, least first: where its ticks go. */
  marks: number[];
  /** The place along training (as `Axis.kind` says) a place on the folded axis stands for. */
  unfold: (at: number) => number;
}

/** How far a folded axis runs past its first and last break or place (in its units: a place's spacing). */
const EDGE = 0.25;

/** `axis` folded to the places of the checkpoints `kept`: the i-th of them (least first) at i + 1, a stretch between
 * two of them at the middle, one before the first at 1/2, one after the last half past it. None kept: nothing is
 * folded (the axis as it is, no breaks). */
export function foldedAxis(axis: Axis, made: TreeRuns, kept: (run: string, iteration: number) => boolean): FoldedAxis {
  const keptPlaces = new Set<number>();
  for (const item of made.runs) {
    for (const checkpoint of item.checkpoints) {
      if (checkpoint.iteration === null || !kept(item.run, checkpoint.iteration)) continue;
      const x = axis.x(item.run, checkpoint.iteration);
      if (x !== null) keptPlaces.add(x);
    }
  }
  const places = [...keptPlaces].sort((a, b) => a - b);
  if (places.length === 0) return { ...axis, folds: [], foldsOf: () => [], marks: [], unfold: (at) => at };
  /** Where a place along training goes: a kept one at its own; another at the stretch it is in. */
  const fold = (value: number) => {
    const index = places.findIndex((place) => place >= value);
    if (index === -1) return places.length + 0.5;
    return places[index] === value ? index + 1 : index + 0.5;
  };
  /** The breaks of `runs`' checkpoints not kept, a break per stretch; `atKept`: also one where a checkpoint not kept is
   * at a place another run kept (a run's own: where it has no ring, a break says its checkpoint there). */
  const foldsAmong = (runs: TreeRuns["runs"], atKept: boolean): Fold[] => {
    const hidden = new Map<number, number[]>();
    for (const item of runs) {
      for (const checkpoint of item.checkpoints) {
        if (checkpoint.iteration === null || kept(item.run, checkpoint.iteration)) continue;
        const x = axis.x(item.run, checkpoint.iteration);
        if (x === null || (keptPlaces.has(x) && !atKept)) continue;
        const at = fold(x);
        hidden.set(at, [...(hidden.get(at) ?? []), x]);
      }
    }
    return [...hidden].sort(([a], [b]) => a - b)
      .map(([at, xs]) => ({ at, checkpoints: xs.length, first: Math.min(...xs), last: Math.max(...xs) }));
  };
  const byRun = new Map(made.runs.map((item) => [item.run, item]));
  const ownFolds = new Map<string, Fold[]>();
  const folds = foldsAmong(made.runs, false);
  // Its ends: a little before the first break or place, a little after the last.
  const low = Math.min(1, ...folds.map((each) => each.at)) - EDGE;
  const high = Math.max(places.length, ...folds.map((each) => each.at)) + EDGE;
  return {
    ...axis,
    low,
    high,
    x: (run, iteration) => {
      const value = axis.x(run, iteration);
      return value === null ? null : fold(value);
    },
    folds,
    foldsOf: (run) => {
      if (!ownFolds.has(run)) {
        const item = byRun.get(run);
        ownFolds.set(run, item ? foldsAmong([item], true) : []);
      }
      return ownFolds.get(run)!;
    },
    marks: places.map((_, index) => index + 1),
    unfold: (at) => {
      // Between two kept places, along the stretch between them; past the ends, the axis's own ends.
      const points: [number, number][] = [[low, axis.low], ...places.map((place, index): [number, number] => [index + 1, place]),
        [high, axis.high]];
      const after = points.findIndex(([position]) => position >= at);
      if (after <= 0) return points[0]![1];
      const [[p0, v0], [p1, v1]] = [points[after - 1]!, points[after]!];
      return v0 + ((at - p0) / (p1 - p0)) * (v1 - v0);
    },
  };
}

/** What a break hides, said: "3 checkpoints not analysed (iterations 200–400)", "(25%–50% of training)". */
export function foldText(fold: Fold, kind: AxisKind): string {
  const range = fold.first === fold.last ? axisText(kind, fold.first) : `${axisText(kind, fold.first)}–${axisText(kind, fold.last)}`;
  const where = kind === "share" ? `${range} of training` : `${fold.first === fold.last ? "iteration" : "iterations"} ${range}`;
  return `${plural(fold.checkpoints, "checkpoint")} not analysed (${where})`;
}

/** Of `marks` (least first), those at least `apart` from the last one kept: ticks that do not crowd. */
export function spacedMarks(marks: readonly number[], apart: number): number[] {
  const spaced: number[] = [];
  for (const mark of marks) if (spaced.length === 0 || mark - spaced.at(-1)! >= apart) spaced.push(mark);
  return spaced;
}

/** Whether `axis` is folded. */
export function isFolded(axis: Axis): axis is FoldedAxis {
  return "folds" in axis;
}
