/** Analyses compared across the checkpoints they analysed: whether a
 * summary compares such analyses, and the value drawn by default. The
 * figure itself is `naavik.presentation`'s `across` against the summary's
 * `source iteration` column. */

import type { Summary } from "./tables";

/** The column the summary names a checkpoint's training iteration with
 * (`reporting/summary.py`: `source ` + `iteration`). */
export const SOURCE_ITERATION = "source iteration";

/** Whether the summary compares analyses of checkpoints at more than one
 * training iteration (only then does it have the column). */
export function comparesCheckpoints(summary: Summary): boolean {
  return summary.columns.some((column) => column.name === SOURCE_ITERATION);
}

/** The field drawn when none is picked: the mean of the last N points when
 * reported (steadier than one point), else the last value. */
export function defaultField(summary: Summary): string {
  return summary.fields.includes("mean_last_n") ? "mean_last_n" : "last";
}
