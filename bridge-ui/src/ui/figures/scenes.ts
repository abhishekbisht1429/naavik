/** What each figure is, as a scene: pure, from a presentation and a
 * theme. Nothing here draws or knows a drawing library. */

import type { Across, Curves, RecordedValue, ValueLine, ValueOverTraining } from "../../api/presentation";
import { settingText, valueText } from "../format";
import { inOrder, linePoints } from "./data";
import type { LegendEntry, Scene, SceneAxis, SceneDots, ScenePart } from "./scene";
import type { FigureTheme } from "./theme";
import { withAlpha } from "./theme";

/** A line drawn with at most this many points marks each of them. */
export const MARKED_UNDER = 48;

export interface Look {
  theme: FigureTheme;
  /** The y axis as a logarithm. */
  logY?: boolean;
}

function frame(look: Look) {
  return { text: look.theme.text, grid: look.theme.grid, surface: look.theme.readout.surface };
}

function valueAxis(name: string, look: Look, more: Partial<SceneAxis> = {}): SceneAxis {
  return { name, scale: look.logY ? "log" : "linear", ...more };
}

function line(id: string, name: string, colour: string, points: [number, number | null][], more: Partial<ScenePart> = {}): ScenePart {
  return { kind: "line", id, name, legend: id, colour, points, width: 2, marked: points.length <= MARKED_UNDER, joined: true, readOut: true, ...more } as ScenePart;
}

/** Which colour slot each line and band takes: a seed group that has a band
 * is one identity (its members are thin lines of its colour), any other
 * session is its own. */
export function curveSlots(curves: Curves): { ofGroup: Map<string, number>; ofSession: Map<string, number> } {
  const banded = curves.bands.filter((each) => each.buckets.length > 0).map((each) => each.group);
  const ofGroup = new Map(banded.map((group, slot) => [group, slot]));
  const ofSession = new Map<string, number>();
  let next = banded.length;
  for (const each of curves.lines) {
    const inGroup = each.group !== null && each.group !== undefined ? ofGroup.get(each.group) : undefined;
    ofSession.set(each.session_id, inGroup ?? next++);
  }
  return { ofGroup, ofSession };
}

/** Curves over iterations: each seed group's mean with a band of ± one
 * deviation and a fainter one from lowest to highest, its sessions thin
 * lines of its colour; any other session a line of its own. */
export function curvesScene(curves: Curves, look: Look): Scene {
  const { theme } = look;
  const slots = curveSlots(curves);
  const parts: ScenePart[] = [];
  const legend: LegendEntry[] = [];
  for (const each of curves.bands) {
    const slot = slots.ofGroup.get(each.group);
    if (slot === undefined) continue;
    const colour = theme.series(slot);
    const key = `band:${each.group}`;
    const x = each.buckets.map((bucket) => bucket.start);
    parts.push(
      { kind: "band", id: `${key}:range`, name: `${each.group} lowest to highest`, legend: key, colour, opacity: 0.08, x,
        lower: each.buckets.map((bucket) => bucket.low), upper: each.buckets.map((bucket) => bucket.high) },
      { kind: "band", id: `${key}:deviation`, name: `${each.group} ± deviation`, legend: key, colour, opacity: 0.2, x,
        lower: each.buckets.map((bucket) => bucket.mean - (bucket.deviation ?? 0)), upper: each.buckets.map((bucket) => bucket.mean + (bucket.deviation ?? 0)) },
      line(key, `${each.group} mean`, colour, each.buckets.map((bucket) => [bucket.start, bucket.mean])),
    );
    legend.push({ key, name: `${each.group} mean`, colour });
  }
  for (const each of curves.lines) {
    const member = each.group !== null && each.group !== undefined && slots.ofGroup.has(each.group);
    const colour = theme.series(slots.ofSession.get(each.session_id) ?? 99);
    const key = `line:${each.session_id}`;
    parts.push(line(key, each.session_id, member ? withAlpha(colour, 0.5) : colour, linePoints(each.buckets), member ? { width: 1 } : {}));
    legend.push({ key, name: each.session_id, colour });
  }
  return {
    dimensions: 2, axes: { x: { name: "iteration", scale: "linear", whole: true }, y: valueAxis("", look) }, parts, legend,
    readOut: "along x", zoom: "x", overview: curves.bucket_width > 1, colourScale: null, look: frame(look),
  };
}

/** An axis whose values are all one value is centred on it, with room either side (a chart library puts a
 * lone value at an edge); else nothing is set. */
export function centredOn(values: (number | null)[]): Partial<SceneAxis> {
  const finite = values.filter((value): value is number => value !== null && Number.isFinite(value));
  if (finite.length === 0 || finite.some((value) => value !== finite[0])) return {};
  const value = finite[0]!;
  const room = Math.abs(value) / 2 || 1;
  return { min: value - room, max: value + room };
}

/** Lines drawn with more than this many are thin. */
export const THIN_PAST = 12;

/** The colour and legend entry of each line coloured by its value of `setting`: a hue per value (in
 * ascending order where they are numbers), or past the eighth value of a number, one hue from the least
 * to the greatest. */
export function colouredBy(lines: { settings: Record<string, unknown> }[], setting: string, theme: FigureTheme):
  { colours: string[]; legend: LegendEntry[]; keys: string[] } {
  const values = [...new Map(lines.map((each) => [settingText(each.settings[setting]), each.settings[setting]])).entries()];
  const numbers = values.every(([, value]) => typeof value === "number");
  if (numbers) values.sort((a, b) => (a[1] as number) - (b[1] as number));
  const scaled = numbers && values.length > 8;
  const colourOf = new Map(values.map(([text], slot) => [text, scaled
    ? theme.sequential[Math.round((slot / (values.length - 1)) * (theme.sequential.length - 1))]!
    : theme.series(slot)]));
  const keys = lines.map((each) => `value:${settingText(each.settings[setting])}`);
  return {
    colours: lines.map((each) => colourOf.get(settingText(each.settings[setting]))!),
    legend: values.map(([text]) => ({ key: `value:${text}`, name: `${setting} = ${text}`, colour: colourOf.get(text)! })),
    keys,
  };
}

/** One value per session against a setting: a marked line per combination
 * of the other settings, with a band of ± one deviation where seeds merge.
 * `colourBy`: each line coloured by its value of that setting, the legend
 * one entry per value (the read-out still names each line). */
export function acrossScene(across: Across, look: Look, colourBy: string | null = null, valueName = "", xLabels: string[] | null = null): Scene {
  const { theme } = look;
  const parts: ScenePart[] = [];
  const by = colourBy === null ? null : colouredBy(across.lines, colourBy, theme);
  const width = across.lines.length > THIN_PAST ? 1 : 2;
  const legend: LegendEntry[] = by ? by.legend : [];
  across.lines.forEach((each, slot) => {
    const colour = by ? by.colours[slot]! : theme.series(slot);
    const key = by ? by.keys[slot]! : `line:${each.name}`;
    const spread = each.points.filter((point) => point.deviation !== null && point.deviation !== undefined);
    if (spread.length > 1) {
      parts.push({ kind: "band", id: `line:${each.name}:deviation`, name: `${each.name} ± deviation`, legend: key, colour, opacity: 0.18,
        x: spread.map((point) => point.x), lower: spread.map((point) => point.mean - (point.deviation as number)),
        upper: spread.map((point) => point.mean + (point.deviation as number)) });
    }
    parts.push(line(`line:${each.name}`, each.name, colour, each.points.map((point) => [point.x, point.mean]), {
      marked: true, legend: key, width,
      about: each.points.map((point) => (point.sessions > 1
        ? `the mean of ${point.sessions} runs${point.deviation != null ? `, ± ${valueText(point.deviation)}` : ""}` : null)),
    }));
    if (!by) legend.push({ key, name: each.name, colour });
  });
  // Values only told apart are drawn at their places, named; numbers at their values, a lone one centred.
  const x: SceneAxis = xLabels ? { name: across.x, scale: "category", labels: xLabels }
    : { name: across.x, scale: "linear", ...centredOn(acrossColumns(across)) };
  return {
    dimensions: 2, axes: { x, y: valueAxis(valueName, look) }, parts, legend,
    readOut: "along x", zoom: "x", overview: false, colourScale: null, look: frame(look),
  };
}

/** The x values of `across`, least first. */
export function acrossColumns(across: Across): number[] {
  return [...new Set(across.lines.flatMap((each) => each.points.map((point) => point.x)))].sort((a, b) => a - b);
}

/** The least and greatest of `values` (null where none is a number); `diverging`: either side of zero alike. */
function valueRange(values: (number | null)[], diverging: boolean): { low: number; high: number } | null {
  const finite = values.filter((value): value is number => value !== null && Number.isFinite(value));
  if (finite.length === 0) return null;
  const low = Math.min(...finite);
  const high = Math.max(...finite);
  if (!diverging) return { low, high };
  const far = Math.max(Math.abs(low), Math.abs(high)) || 1;
  return { low: -far, high: far };
}

/** A grid of values, `rows` named down and `columns` across, on `low`..`high` (null: none had a value). */
function cellsScene(rows: GridAxes["rows"], columns: GridAxes["columns"], values: (number | null)[],
  range: { low: number; high: number } | null, look: Look, diverging: boolean): Scene {
  const { theme } = look;
  const colours = diverging ? theme.diverging : theme.sequential;
  const { low, high } = range ?? { low: 0, high: 1 };
  const count = rows.labels.length * columns.labels.length;
  return {
    dimensions: 2,
    axes: {
      x: { name: columns.name, scale: "category", labels: columns.labels },
      y: { name: rows.name, scale: "category", labels: rows.labels, reversed: true },
    },
    parts: [{ kind: "grid", id: "cells", name: "value", rows: rows.labels.length, columns: columns.labels.length, values,
      low, high, colours, gaps: count <= 2500 }],
    legend: [], readOut: "under", zoom: "both", overview: false,
    colourScale: { low, high, colours }, look: frame(look),
  };
}

/** `across` as a grid: its lines down (in the order given), its x values across, each cell a line's
 * value there (a seed group's mean; no band). `diverging`: coloured either side of zero. */
export function acrossGridScene(across: Across, look: Look, diverging = false): Scene {
  const xs = acrossColumns(across);
  const values = across.lines.flatMap((each) => {
    const at = new Map(each.points.map((point) => [point.x, point.mean]));
    return xs.map((x) => at.get(x) ?? null);
  });
  return cellsScene({ name: "run", labels: across.lines.map((each) => each.name) },
    { name: across.x, labels: xs.map((x) => valueText(x)) }, values, valueRange(values, diverging), look, diverging);
}

/** Line `line` of `overTraining` as a grid: its entries down (named by the axis), the checkpoints across,
 * coloured on the presentation's own range so every line compares. */
export function overTrainingLineScene(overTraining: ValueOverTraining, line: number, look: Look): Scene {
  const shown = overTraining.lines[line]!;
  return cellsScene({ name: overTraining.axis, labels: overTraining.entries },
    { name: "training iteration", labels: shown.checkpoints.map((checkpoint) => valueText(checkpoint)) },
    shown.values.flat(), overTrainingRange(overTraining), look, false);
}

/** Every line of `overTraining` at checkpoint `at`: lines down, entries across (null where a line has
 * no analysis there), on the presentation's own range. */
export function overTrainingAtScene(overTraining: ValueOverTraining, at: number, look: Look): Scene {
  const values = overTraining.lines.flatMap((each) => {
    const column = each.checkpoints.indexOf(at);
    return overTraining.entries.map((_, entry) => (column < 0 ? null : each.values[entry]?.[column] ?? null));
  });
  return cellsScene({ name: "run", labels: overTraining.lines.map((each) => each.name) },
    { name: overTraining.axis, labels: overTraining.entries }, values, overTrainingRange(overTraining), look, false);
}

function overTrainingRange(overTraining: ValueOverTraining): { low: number; high: number } | null {
  return overTraining.low === null || overTraining.high === null ? null : { low: overTraining.low, high: overTraining.high };
}

/** Values against an x. Where x does not only rise, the values are drawn
 * as points: a line through them would claim an order they do not have. */
export function linesScene(lines: ValueLine[], xName: string, look: Look): Scene {
  const { theme } = look;
  const parts = lines.map((each, slot) => line(`line:${each.name}`, each.name, theme.series(slot),
    each.x.map((x, index): [number, number | null] => [x, each.y[index] ?? null]), inOrder(each.x) ? {} : { joined: false, marked: true }));
  return {
    dimensions: 2, axes: { x: { name: xName, scale: "linear" }, y: valueAxis("", look) }, parts,
    legend: lines.length > 1 ? lines.map((each, slot) => ({ key: `line:${each.name}`, name: each.name, colour: theme.series(slot) })) : [],
    readOut: "along x", zoom: "x", overview: false, colourScale: null, look: frame(look),
  };
}

/** Whether a figure of `lines` is drawn as points (see `linesScene`). */
export function drawnAsPoints(lines: ValueLine[]): boolean {
  return lines.some((each) => !inOrder(each.x));
}

/** The names of a grid's rows and columns, and of their axes. */
export interface GridAxes {
  rows: { name: string; labels: string[] };
  columns: { name: string; labels: string[] };
}

/** A grid's axes when nothing names them: rows and columns by index. */
export function indexAxes(rows: number, columns: number): GridAxes {
  const numbers = (count: number) => Array.from({ length: count }, (_, index) => String(index));
  return { rows: { name: "row", labels: numbers(rows) }, columns: { name: "column", labels: numbers(columns) } };
}

/** A recorded grid's axes as the recorder declared them: their names, and their labels where it gave
 * them (else the indices). */
export function cellAxes(cells: NonNullable<RecordedValue["cells"]>): GridAxes {
  const indices = indexAxes(cells.rows, cells.columns);
  return {
    rows: { name: cells.row_axis, labels: cells.row_labels ?? indices.rows.labels },
    columns: { name: cells.column_axis, labels: cells.column_labels ?? indices.columns.labels },
  };
}

/** A grid of values coloured by magnitude, or (`diverging`: a difference)
 * by sign either side of a neutral zero. */
export function gridScene(cells: NonNullable<RecordedValue["cells"]>, look: Look, diverging = false,
  axes: GridAxes = cellAxes(cells)): Scene {
  const { theme } = look;
  const colours = diverging ? theme.diverging : theme.sequential;
  return {
    dimensions: 2,
    axes: {
      x: { name: axes.columns.name, scale: "category", labels: axes.columns.labels },
      y: { name: axes.rows.name, scale: "category", labels: axes.rows.labels, reversed: true },
    },
    parts: [{ kind: "grid", id: "cells", name: "value", rows: cells.rows, columns: cells.columns, values: cells.values,
      low: cells.low, high: cells.high, colours, gaps: cells.rows * cells.columns <= 2500 }],
    legend: [], readOut: "under", zoom: "both", overview: false,
    colourScale: { low: cells.low, high: cells.high, colours }, look: frame(look),
  };
}

/** The most classes a scatter colours apart; the rest are drawn together as "other". */
export const MOST_CLASSES = 8;

/** Recorded points: coloured by class (a legend entry each, past `MOST_CLASSES` the rest as one), by
 * number (a colour scale), or alike; `joined`: each colour's points as a path in order. In 3-D (z given)
 * only a 3-D renderer draws it. */
export function scatterScene(scatter: NonNullable<RecordedValue["scatter"]>, look: Look, joined = false): Scene {
  const { theme } = look;
  const third = scatter.z !== null;
  const kept: number[] = [];
  scatter.x.forEach((x, index) => {
    if (x !== null && scatter.y[index] !== null && (!third || scatter.z![index] !== null)) kept.push(index);
  });
  const point = (index: number) => third ? [scatter.x[index]!, scatter.y[index]!, scatter.z![index]!] : [scatter.x[index]!, scatter.y[index]!];
  const dots = (id: string, name: string, colour: string, indices: number[], extra: Partial<SceneDots> = {}): SceneDots =>
    ({ kind: "dots", id, name, colour, points: indices.map(point), index: indices, joined,
      ...(scatter.paths ? { paths: indices.map((index) => scatter.paths![index]!) } : {}), ...extra });
  let parts: SceneDots[];
  let colourScale: Scene["colourScale"] = null;
  if (scatter.labels) {
    const named = scatter.label_order.slice(0, MOST_CLASSES);
    parts = named.map((label, slot) => dots(`dots:${label}`, label, theme.series(slot), kept.filter((index) => scatter.labels![index] === label)));
    const rest = kept.filter((index) => !named.includes(scatter.labels![index]!));
    if (rest.length) parts.push(dots("dots:other", `other (${scatter.label_order.length - named.length} more)`, withAlpha(theme.text, 0.6), rest));
    for (const part of parts) part.legend = part.id;
  } else if (scatter.shades) {
    const shaded = kept.filter((index) => scatter.shades![index] !== null);
    const values = shaded.map((index) => scatter.shades![index]!);
    const [low, high] = [Math.min(...values), Math.max(...values)];
    const colours = theme.sequential;
    const colourOf = (value: number) => colours[Math.round((high > low ? (value - low) / (high - low) : 0.5) * (colours.length - 1))]!;
    parts = [dots("dots", scatter.colour_by ?? "points", colours[colours.length - 1]!, shaded, { colours: values.map(colourOf), shades: values })];
    if (values.length) colourScale = { low, high, colours };
  } else {
    parts = [dots("dots", "points", theme.series(0), kept)];
  }
  const legend: LegendEntry[] = parts.filter((part) => part.legend).map((part) => ({ key: part.id, name: part.name, colour: part.colour }));
  return {
    dimensions: 2,
    axes: {
      x: { name: scatter.x_axis, scale: "linear", ...centredOn(kept.map((index) => scatter.x[index]!)) },
      y: { name: scatter.y_axis, scale: "linear", ...centredOn(kept.map((index) => scatter.y[index]!)) },
      ...(third ? { z: { name: scatter.z_axis ?? "z", scale: "linear" as const, ...centredOn(kept.map((index) => scatter.z![index]!)) } } : {}),
    },
    parts, legend, readOut: "under", zoom: "both", overview: false, colourScale, look: frame(look),
  };
}

/** Two sessions' points in one figure: A's and B's each one colour, named in the legend. */
export function scattersComparedScene(a: NonNullable<RecordedValue["scatter"]>, b: NonNullable<RecordedValue["scatter"]>, look: Look,
  joined = false): Scene {
  const plain = { colour_by: null, labels: null, label_order: [], shades: null };
  const [sceneA, sceneB] = [a, b].map((scatter) => scatterScene({ ...scatter, ...plain }, look, joined));
  const parts = [sceneA!, sceneB!].map((scene, slot) => {
    const name = slot === 0 ? "A" : "B";
    return { ...(scene.parts[0] as SceneDots), id: `dots:${name}`, name, colour: look.theme.series(slot), legend: `dots:${name}` };
  });
  return { ...sceneA!, parts, legend: parts.map((part) => ({ key: part.id, name: part.name, colour: part.colour })) };
}

/** Counts in bins as bars on a value axis, each from its bin's lower edge
 * to its upper one. */
export function histogramScene(histogram: NonNullable<RecordedValue["histogram"]>, look: Look, valueName = "value"): Scene {
  const { edges, counts } = histogram;
  return {
    dimensions: 2,
    axes: { x: { name: valueName, scale: "linear", min: edges[0], max: edges[edges.length - 1] }, y: { name: "count", scale: "linear", min: 0, whole: true } },
    parts: [{ kind: "bars", id: "bins", name: "count", edges, counts, colour: look.theme.series(0) }],
    legend: [], readOut: "under", zoom: "x", overview: false, colourScale: null, look: frame(look),
  };
}

/** Several counts in the same bins, each its own colour and legend entry (one alone: as `histogramScene`). */
export function histogramsScene(histograms: { name: string; histogram: NonNullable<RecordedValue["histogram"]> }[], look: Look, valueName = "value"): Scene {
  const first = histograms.find((each) => each.histogram.edges.length > 0)?.histogram;
  if (histograms.length <= 1 || !first) return histogramScene(histograms[0]?.histogram ?? { edges: [], counts: [], nonfinite: 0 }, look, valueName);
  const parts: ScenePart[] = histograms.map((each, slot) => ({ kind: "bars", id: `bins:${each.name}`, name: each.name, legend: `bins:${each.name}`,
    edges: each.histogram.edges, counts: each.histogram.counts, colour: withAlpha(look.theme.series(slot), 0.7) }));
  return {
    dimensions: 2,
    axes: { x: { name: valueName, scale: "linear", min: first.edges[0], max: first.edges[first.edges.length - 1] }, y: { name: "count", scale: "linear", min: 0, whole: true } },
    parts, legend: histograms.map((each, slot) => ({ key: `bins:${each.name}`, name: each.name, colour: look.theme.series(slot) })),
    readOut: "under", zoom: "x", overview: false, colourScale: null, look: frame(look),
  };
}

/** Values in rows: each a dot, across at its value, in its row (`rows` named down, the first at the top). */
export interface Strip {
  rows: string[];
  dots: { row: number; value: number }[];
}

/** A strip: a dot per value in its row, the value across (`valueName`). */
export function stripScene(strip: Strip, look: Look, valueName: string): Scene {
  return {
    dimensions: 2,
    axes: { x: { name: valueName, scale: "linear" }, y: { name: "", scale: "category", labels: strip.rows, reversed: true } },
    parts: [{ kind: "dots", id: "values", name: valueName || "value", colour: look.theme.series(0), joined: false,
      points: strip.dots.map((each) => [each.value, each.row]), index: strip.dots.map((_, index) => index) }],
    legend: [], readOut: "under", zoom: "x", overview: false, colourScale: null, look: frame(look),
  };
}

/** One value over the values of a setting (`names`, in order, across): joined in that order. */
export function overSettingScene(names: string[], values: (number | null)[], settingName: string, valueName: string, look: Look): Scene {
  return {
    dimensions: 2,
    axes: { x: { name: settingName, scale: "category", labels: names }, y: valueAxis(valueName, look) },
    parts: [line("values", valueName || "value", look.theme.series(0), values.map((value, index): [number, number | null] => [index, value]), { marked: true })],
    legend: [], readOut: "along x", zoom: "x", overview: false, colourScale: null, look: frame(look),
  };
}
