/** How the launches' labels under the history fit, however many launches there are: each whole in its box while
 * every one has room; else each fitted to its column (its number, its date and what it varied as far as they fit);
 * else, too many for even a number each, a number under every few and a tick under the rest. The launch pointed at
 * is always said whole, over the others. Pure. */

/** A letter's width in the labels (px), and what a box keeps round its text. */
export const LABEL_CHAR = 6;
export const LABEL_PAD = 16;
/** The room a launch's number alone needs, marked as of another commit ("#128 ⟳"), and its number with its date
 * ("#128 · Dec 05 ⟳"). */
const NUMBER_ROOM = 44;
const DATED_ROOM = 104;
/** The fewest letters of what a launch varied worth writing. */
const VARIED_LEAST = 5;

export type LabelFit =
  /** Each label whole, in a box as wide as it needs. */
  | { mode: "whole" }
  /** Each in a box as wide as its column: its date when `date`, `varied` letters of what it varied (0: none). */
  | { mode: "fitted"; date: boolean; varied: number }
  /** A number under every `every`-th launch, a tick under each. */
  | { mode: "numbers"; every: number };

/** How labels fit `per` px a launch, the widest of them whole needing `widest` px. */
export function labelFit(per: number, widest: number): LabelFit {
  if (widest <= per - 4) return { mode: "whole" };
  if (per >= NUMBER_ROOM) {
    const letters = Math.floor((per - LABEL_PAD) / LABEL_CHAR);
    return { mode: "fitted", date: per >= DATED_ROOM, varied: letters >= VARIED_LEAST ? letters : 0 };
  }
  return { mode: "numbers", every: Math.max(2, Math.ceil(NUMBER_ROOM / Math.max(1, per))) };
}

/** The width of a label's box whole: as wide as its longer line. */
export const labelWidth = (label: string, varied: string) => Math.max(label.length, varied.length) * LABEL_CHAR + LABEL_PAD;
