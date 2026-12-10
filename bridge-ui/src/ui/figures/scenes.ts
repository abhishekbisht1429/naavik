/** What each figure is, as a scene: pure, from a presentation and a
 * theme. Nothing here draws or knows a drawing library. */

import type { Across, Curves, RecordedValue, ValueLine } from "../../api/presentation";
import { inOrder, linePoints } from "./data";
import type { LegendEntry, Scene, SceneAxis, ScenePart } from "./scene";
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

/** One value per session against a setting: a marked line per combination
 * of the other settings, with a band of ± one deviation where seeds merge. */
export function acrossScene(across: Across, look: Look): Scene {
  const { theme } = look;
  const parts: ScenePart[] = [];
  const legend: LegendEntry[] = [];
  across.lines.forEach((each, slot) => {
    const colour = theme.series(slot);
    const key = `line:${each.name}`;
    const spread = each.points.filter((point) => point.deviation !== null && point.deviation !== undefined);
    if (spread.length > 1) {
      parts.push({ kind: "band", id: `${key}:deviation`, name: `${each.name} ± deviation`, legend: key, colour, opacity: 0.18,
        x: spread.map((point) => point.x), lower: spread.map((point) => point.mean - (point.deviation as number)),
        upper: spread.map((point) => point.mean + (point.deviation as number)) });
    }
    parts.push(line(key, each.name, colour, each.points.map((point) => [point.x, point.mean]), { marked: true }));
    legend.push({ key, name: each.name, colour });
  });
  return {
    dimensions: 2, axes: { x: { name: across.x, scale: "linear" }, y: valueAxis("", look) }, parts, legend,
    readOut: "along x", zoom: "x", overview: false, colourScale: null, look: frame(look),
  };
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

/** Counts in bins as bars on a value axis, each from its bin's lower edge
 * to its upper one. */
export function histogramScene(histogram: NonNullable<RecordedValue["histogram"]>, look: Look): Scene {
  const { edges, counts } = histogram;
  return {
    dimensions: 2,
    axes: { x: { name: "value", scale: "linear", min: edges[0], max: edges[edges.length - 1] }, y: { name: "count", scale: "linear", min: 0, whole: true } },
    parts: [{ kind: "bars", id: "bins", name: "count", edges, counts, colour: look.theme.series(0) }],
    legend: [], readOut: "under", zoom: "x", overview: false, colourScale: null, look: frame(look),
  };
}
