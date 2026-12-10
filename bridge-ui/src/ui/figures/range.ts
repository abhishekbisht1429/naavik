/** The range of x a figure shows, and the steps a reader takes through it:
 * plain functions of numbers, the same whichever renderer draws. */

/** What a figure shows along x: from `first` to `last`, `following` the
 * latest as more arrives. null where it is used: everything. */
export interface ShownRange {
  first: number;
  last: number;
  following: boolean;
}

/** The widths offered as "the last …" of a long or running curve. */
export const RANGE_WIDTHS = [1_000, 10_000, 100_000] as const;

/** The widths of `RANGE_WIDTHS` shorter than all of x: only those show less than everything. */
export function widthsWithin(extent: [number, number]): number[] {
  return RANGE_WIDTHS.filter((width) => width < extent[1] - extent[0]);
}

/** `shown` moved by half its width (`direction` -1: back, 1: on), kept inside `extent`, its width kept. */
export function stepped(shown: { first: number; last: number }, direction: -1 | 1, extent: [number, number]): { first: number; last: number } {
  const width = shown.last - shown.first;
  const first = Math.min(Math.max(shown.first + direction * width / 2, extent[0]), Math.max(extent[0], extent[1] - width));
  return { first, last: first + width };
}

/** "the last 10,000 iterations" and the like, of a width of `RANGE_WIDTHS`. */
export function widthText(width: number): string {
  return `Last ${width >= 1000 ? `${width / 1000}k` : width}`;
}

const whole = (value: number) => Math.round(value).toLocaleString("en-US");

/** What a range row says is shown: "iterations 41,001 – 51,000 of 51,000". */
export function rangeText(shown: { first: number; last: number } | null, extent: [number, number], unit: string): string {
  if (shown === null) return `${unit} ${whole(extent[0])} – ${whole(extent[1])}, all of them`;
  return `${unit} ${whole(Math.max(shown.first, extent[0]))} – ${whole(Math.min(shown.last, extent[1]))} of ${whole(extent[1])}`;
}
