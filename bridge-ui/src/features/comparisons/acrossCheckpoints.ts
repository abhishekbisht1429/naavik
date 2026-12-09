/** Analyses compared across the checkpoints they analysed: whether a
 * summary compares such analyses, and the value drawn by default. The
 * figure itself is `naavik.presentation`'s `across` against the summary's
 * `source iteration` column. */

import { fieldHeader, type Summary } from "./tables";

/** The column the summary names a checkpoint's training iteration with
 * (`reporting/summary.py`: `source ` + `iteration`). */
export const SOURCE_ITERATION = "source iteration";

/** Whether the summary compares analyses of checkpoints at more than one
 * training iteration (only then does it have the column). */
export function comparesCheckpoints(summary: Summary): boolean {
  return summary.columns.some((column) => column.name === SOURCE_ITERATION);
}

/** The mean of all of a session's values of a tag: a value `across` can
 * take that a summary does not report. An analysis's own iterations are
 * samples (the batches of its data), so this is the value that speaks for
 * the whole analysis. */
export const MEAN_OF_ALL = "mean";

/** The values that can be drawn: those the summary reports, then the mean of all. */
export function fieldsDrawn(summary: Summary): string[] {
  return [...summary.fields, MEAN_OF_ALL];
}

/** What a drawn value is called: a tag's (as the table's column is), or, with an empty tag, the choice itself. */
export function drawnHeader(tag: string, field: string, lastN: number | null): string {
  return (field === MEAN_OF_ALL ? `${tag} mean of all` : fieldHeader(tag, field, lastN)).trim();
}

/** The field drawn when none is picked: the mean of the last N points when
 * reported (steadier than one point), else the last value. */
export function defaultField(summary: Summary): string {
  return summary.fields.includes("mean_last_n") ? "mean_last_n" : "last";
}
