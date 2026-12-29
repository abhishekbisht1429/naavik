/** A chart of the analyses' values (`naavik.presentation.analysis_chart`) as
 * the shapes this module's figures already draw: pure, from the chart, the
 * form the core named for it (`check_chart`) and which slot holds what.
 *
 * - lines with their coordinate across: an `Across` (a line per series, its
 *   spread a band); up, the same points as paths;
 * - values against each other (and a 3-D path): points, a path per series in
 *   order along training;
 * - a grid (or a surface): one grid of cells per series;
 * - a spread: a strip of dots per series, or its histogram.
 *
 * A chart is the same however it is turned: only these choose what goes
 * across, up, deep and in colour. */

import type { Across, AnalysisChart, RecordedValue, ValueCells } from "../../api/presentation";
import { settingText } from "../format";
import type { Strip } from "./scenes";

/** What a slot holds: a coordinate of the chart by name, or one of its measures (an index of `measures`). */
export type ChartSlot = { coordinate: string } | { measure: number };
export type ChartSlotName = "x" | "y" | "z" | "colour";
export type ChartSlots = Partial<Record<ChartSlotName, ChartSlot>>;

type Series = AnalysisChart["series"][number];
type Point = Series["points"][number];
type Scatter = NonNullable<RecordedValue["scatter"]>;

/** The coordinate called the place along training. */
export const PLACE_ALONG_TRAINING = "place along training";

/** What coordinates are called on a page, by their names (a setting's short name): one not there is itself. */
export type CoordinateNames = ReadonlyMap<string, string>;

/** What a coordinate or measure is called on an axis: a coordinate as `names` calls it, else itself (the place
 * along training as it is placed). */
export function slotName(chart: AnalysisChart, slot: ChartSlot, names?: CoordinateNames): string {
  if ("measure" in slot) return chart.measures[slot.measure]?.name ?? "";
  const named = names?.get(slot.coordinate);
  if (named !== undefined) return named;
  if (slot.coordinate === PLACE_ALONG_TRAINING) return chart.along === "share" ? "fraction of training" : "iteration";
  return slot.coordinate;
}

function coordinateOf(chart: AnalysisChart, name: string) {
  return chart.coordinates.find((each) => each.name === name);
}

/** Whether a coordinate's values are numbers drawn at their value (else at their place among its values). */
function numeric(chart: AnalysisChart, name: string): boolean {
  return coordinateOf(chart, name)?.ordered ?? false;
}

/** A point's value of what `slot` holds, as a number to draw at: a measure's mean; a kept coordinate's value,
 * or its index among the coordinate's values when they are only told apart; null where it has none. */
export function slotValue(chart: AnalysisChart, point: Point, slot: ChartSlot): number | null {
  if ("measure" in slot) return point.measures[slot.measure]?.mean ?? null;
  const kept = chart.keep.indexOf(slot.coordinate);
  const value = kept >= 0 ? point.at[kept] : slot.coordinate === PLACE_ALONG_TRAINING ? point.place : null;
  if (value === null || value === undefined) return null;
  if (numeric(chart, slot.coordinate) && typeof value === "number") return value;
  const index = coordinateOf(chart, slot.coordinate)?.values.findIndex((each) => settingText(each) === settingText(value)) ?? -1;
  return index >= 0 ? index : null;
}

/** The labels of a coordinate drawn at its values' places (null: one drawn at its values). */
export function slotLabels(chart: AnalysisChart, slot: ChartSlot): string[] | null {
  if ("measure" in slot || numeric(chart, slot.coordinate)) return null;
  return (coordinateOf(chart, slot.coordinate)?.values ?? []).map(settingText);
}

/** Lines: `measure` against the coordinate `across`, a line per series; each point the mean of the analyses
 * there with their spread. */
export function acrossOfChart(chart: AnalysisChart, across: string, measure: number, names?: CoordinateNames): Across {
  const slot = { coordinate: across };
  return {
    quantity: chart.measures[measure]?.name ?? "", field: chart.measures[measure]?.field ?? "", x: slotName(chart, slot, names), notes: chart.notes,
    lines: chart.series.map((series) => ({
      name: series.name, settings: series.settings,
      points: series.points.flatMap((point) => {
        const x = slotValue(chart, point, slot);
        const statistic = point.measures[measure];
        if (x === null || !statistic || statistic.mean === null || statistic.low === null || statistic.high === null) return [];
        return [{ x, sessions: statistic.analyses, mean: statistic.mean, deviation: statistic.deviation, low: statistic.low, high: statistic.high }];
      }).sort((a, b) => a.x - b.x),                                                 // a line runs in its coordinate's order
    })),
  };
}

/** Points: at what `x`, `y` (and `z`) hold, a path per series in its points' order (along training); coloured
 * by what `colour` holds: a coordinate's value (a colour each), a measure or the place along training (a
 * scale), or with nothing there, by series when there are several. */
export function scatterOfChart(chart: AnalysisChart, slots: ChartSlots, names?: CoordinateNames): Scatter {
  const { x, y, z, colour } = slots;
  const xs: (number | null)[] = [];
  const ys: (number | null)[] = [];
  const zs: (number | null)[] = [];
  const paths: string[] = [];
  const labels: string[] = [];
  const shades: (number | null)[] = [];
  for (const series of chart.series) {
    for (const point of series.points) {
      xs.push(x ? slotValue(chart, point, x) : null);
      ys.push(y ? slotValue(chart, point, y) : null);
      if (z) zs.push(slotValue(chart, point, z));
      paths.push(series.name);
      // A coordinate colouring points tells the series apart: each series' value of it.
      if (colour && "coordinate" in colour && colour.coordinate !== PLACE_ALONG_TRAINING) labels.push(settingText(series.settings[colour.coordinate]));
      else if (colour) shades.push(slotValue(chart, point, colour));
      else labels.push(series.name);
    }
  }
  const byLabel = labels.length > 0 && (colour !== undefined || chart.series.length > 1);
  return {
    x_axis: x ? slotName(chart, x, names) : "", y_axis: y ? slotName(chart, y, names) : "", z_axis: z ? slotName(chart, z, names) : null,
    x: xs, y: ys, z: z ? zs : null,
    colour_by: colour ? slotName(chart, colour, names) : null,
    labels: byLabel ? labels : null, label_order: byLabel ? [...new Set(labels)] : [],
    shades: shades.length > 0 ? shades : null, recorded: xs.length, paths,
  };
}

/** Series `series` as a grid: what `y` holds down, what `x` holds across (both coordinates), each cell the
 * measure `value`; on the chart's one range of it, so every series' grid compares. */
export function cellsOfChart(chart: AnalysisChart, slots: { x: string; y: string; value: number }, series: number, names?: CoordinateNames): ValueCells {
  const columns = coordinateOf(chart, slots.x)?.values ?? [];
  const rows = coordinateOf(chart, slots.y)?.values ?? [];
  const across = chart.keep.indexOf(slots.x);
  const down = chart.keep.indexOf(slots.y);
  const at = new Map<string, number | null>();
  for (const point of chart.series[series]?.points ?? []) {
    at.set(`${settingText(point.at[down])}\u0000${settingText(point.at[across])}`, point.measures[slots.value]?.mean ?? null);
  }
  const range = chart.ranges[slots.value];
  return {
    rows: rows.length, columns: columns.length, low: range?.[0] ?? 0, high: range?.[1] ?? 1,
    values: rows.flatMap((row) => columns.map((column) => at.get(`${settingText(row)}\u0000${settingText(column)}`) ?? null)),
    row_axis: slotName(chart, { coordinate: slots.y }, names), column_axis: slotName(chart, { coordinate: slots.x }, names),
    row_labels: rows.map(settingText), column_labels: columns.map(settingText),
  };
}

/** A spread: a dot per point of each series (its row), at its value of `measure`. */
export function stripOfChart(chart: AnalysisChart, measure: number): Strip {
  return {
    rows: chart.series.map((series) => series.name),
    dots: chart.series.flatMap((series, row) => series.points.flatMap((point) => {
      const value = point.measures[measure]?.mean;
      return value === null || value === undefined ? [] : [{ row, value }];
    })),
  };
}
