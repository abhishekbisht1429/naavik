/** How the results page's charts are laid out: a grid of 12 columns, each chart as wide as a span of them
 * (one of `SPANS`) and its figures as tall as it is set to, or as its layout says; a layout (`LAYOUTS`) sizes
 * every chart that has no size of its own. Pure: the page draws it, the resize handle sets it. */

/** The columns of the grid. */
export const GRID_COLUMNS = 12;

/** How many columns a chart can span: a quarter, a third, a half, two thirds, three quarters, all. */
export const SPANS = [3, 4, 6, 8, 9, 12] as const;

/** A chart's figures grow and shrink in steps of this many pixels, within `LEAST_HEIGHT` and `MOST_HEIGHT`. */
export const HEIGHT_STEP = 40;
export const LEAST_HEIGHT = 160;
export const MOST_HEIGHT = 1200;

/** How charts without a size of their own are laid out. */
export type ChartsLayout = "grid" | "list" | "compact";

/** A chart's size: its span, and how tall its figures are (null: each as tall as it is drawn). */
export interface ChartSize {
  span: number;
  height: number | null;
}

/** Each layout: what it is called, and the size of every chart in it. */
export const LAYOUTS: Record<ChartsLayout, { label: string } & ChartSize> = {
  grid: { label: "Grid", span: 6, height: null },
  list: { label: "List", span: 12, height: null },
  compact: { label: "Compact", span: 4, height: 240 },
};

/** A chart's own size, where it has one (null: the layout's). */
export interface OwnSize {
  span: number | null;
  height: number | null;
}

/** The size a chart is drawn at: its own, or where it has none, its layout's. */
export function sizeOf(own: OwnSize, layout: ChartsLayout): ChartSize {
  return { span: own.span ?? LAYOUTS[layout].span, height: own.height ?? LAYOUTS[layout].height };
}

/** The span nearest `width` pixels, in a grid `gridWidth` wide with `gap` pixels between columns. */
export function spanNear(width: number, gridWidth: number, gap: number): number {
  const column = (gridWidth - gap * (GRID_COLUMNS - 1)) / GRID_COLUMNS;
  const columns = (width + gap) / (column + gap);
  return SPANS.reduce((best, span) => (Math.abs(span - columns) < Math.abs(best - columns) ? span : best), SPANS[0] as number);
}

/** The span a step wider (`by` 1) or narrower (-1) than `span`; at either end, that end. */
export function spanStep(span: number, by: 1 | -1): number {
  const at = SPANS.findIndex((each) => each >= span);
  const index = at < 0 ? SPANS.length - 1 : SPANS[at] === span ? at + by : by > 0 ? at : at - 1;
  return SPANS[Math.max(0, Math.min(SPANS.length - 1, index))]!;
}

/** The height nearest `height` pixels, in steps, within the least and the most. */
export function heightNear(height: number): number {
  return Math.max(LEAST_HEIGHT, Math.min(MOST_HEIGHT, Math.round(height / HEIGHT_STEP) * HEIGHT_STEP));
}

/** The height a step taller (`by` 1) or shorter (-1) than `height`: the next of the steps that way, within
 * the least and the most. */
export function heightStep(height: number, by: 1 | -1): number {
  const next = by > 0 ? (Math.floor(height / HEIGHT_STEP) + 1) * HEIGHT_STEP : (Math.ceil(height / HEIGHT_STEP) - 1) * HEIGHT_STEP;
  return Math.max(LEAST_HEIGHT, Math.min(MOST_HEIGHT, next));
}
