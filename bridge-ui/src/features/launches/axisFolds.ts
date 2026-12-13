/** An axis of training with its empty stretches folded: between two checkpoints that matter (`kept`: the
 * analysed ones, say), every stretch with only other checkpoints (at least `FOLD_LEAST` places of them) is
 * drawn as a narrow break; the rest stays to scale. The folded axis is an `Axis` like any other (its places in folded
 * units), so what draws an axis draws it alike; it also says where its breaks are and what each hides. Pure. */

import { plural } from "../missions/describe";
import { type Axis, type AxisKind, axisText, type TreeRuns } from "./experimentTree";

/** A stretch is folded when it has at least this many places along training, none kept: every one. */
export const FOLD_LEAST = 1;

/** Each break's width: this share of the axis (less where there are many breaks: at most half of it in all). */
const FOLD_SHARE = 0.04;

/** A break: where it is on the folded axis; the checkpoints it hides (of every run), and the first and last
 * place along training they are at (as `Axis.kind` says). */
export interface Fold {
  from: number;
  to: number;
  checkpoints: number;
  first: number;
  last: number;
}

export interface FoldedAxis extends Axis {
  folds: Fold[];
  /** The places kept, on the folded axis, least first: where its ticks go. */
  marks: number[];
  /** The place along training (as `Axis.kind` says) a place on the folded axis stands for. */
  unfold: (at: number) => number;
}

/** A piece of the axis between two places: to scale, or folded. */
interface Piece {
  low: number;
  high: number;
  /** The places in it, none kept, least first; and how many checkpoints are at them. */
  hidden: number[];
  checkpoints: number;
  folded: boolean;
  /** Where it starts on the folded axis, and how wide it is there. */
  at: number;
  width: number;
}

/** `axis` with the stretches between the checkpoints `kept` folded where they hide at least `FOLD_LEAST`
 * places (before the first and after the last too). None kept: nothing is folded. */
export function foldedAxis(axis: Axis, made: TreeRuns, kept: (run: string, iteration: number) => boolean): FoldedAxis {
  const places = new Set<number>();
  const keptPlaces = new Set<number>();
  /** Where each checkpoint not kept is. */
  const others: number[] = [];
  for (const item of made.runs) {
    for (const checkpoint of item.checkpoints) {
      if (checkpoint.iteration === null) continue;
      const x = axis.x(item.run, checkpoint.iteration);
      if (x === null) continue;
      places.add(x);
      if (kept(item.run, checkpoint.iteration)) keptPlaces.add(x);
      else others.push(x);
    }
  }
  const anchors = [...new Set([axis.low, ...keptPlaces, axis.high])].sort((a, b) => a - b);
  const sorted = [...places].sort((a, b) => a - b);
  const pieces: Piece[] = [];
  for (let index = 1; index < anchors.length; index++) {
    const [low, high] = [anchors[index - 1]!, anchors[index]!];
    const hidden = sorted.filter((place) => place > low && place < high && !keptPlaces.has(place));
    const checkpoints = others.filter((place) => place > low && place < high && !keptPlaces.has(place)).length;
    pieces.push({ low, high, hidden, checkpoints, folded: keptPlaces.size > 0 && hidden.length >= FOLD_LEAST, at: 0, width: high - low });
  }
  const foldedCount = pieces.filter((piece) => piece.folded).length;
  const toScale = pieces.filter((piece) => !piece.folded).reduce((sum, piece) => sum + piece.width, 0);
  const share = Math.min(FOLD_SHARE, 0.5 / Math.max(1, foldedCount));
  const gap = toScale > 0 ? (share * toScale) / (1 - share * foldedCount) : 1;
  let at = 0;
  for (const piece of pieces) {
    piece.at = at;
    if (piece.folded) piece.width = gap;
    at += piece.width;
  }
  const pieceOf = (value: number) => pieces.find((piece) => value <= piece.high) ?? pieces.at(-1)!;
  const fold = (value: number) => {
    const piece = pieceOf(value);
    const span = piece.high - piece.low;
    return piece.at + (span > 0 ? ((value - piece.low) / span) * piece.width : 0);
  };
  return {
    ...axis,
    low: 0,
    high: at,
    x: (run, iteration) => {
      const value = axis.x(run, iteration);
      return value === null ? null : fold(value);
    },
    folds: pieces.filter((piece) => piece.folded).map((piece) => ({
      from: piece.at, to: piece.at + piece.width, checkpoints: piece.checkpoints, first: piece.hidden[0]!, last: piece.hidden.at(-1)!,
    })),
    marks: [...keptPlaces].sort((a, b) => a - b).map(fold),
    unfold: (place) => {
      const piece = pieces.find((each) => place <= each.at + each.width) ?? pieces.at(-1)!;
      return piece.low + (piece.width > 0 ? ((place - piece.at) / piece.width) * (piece.high - piece.low) : 0);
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
