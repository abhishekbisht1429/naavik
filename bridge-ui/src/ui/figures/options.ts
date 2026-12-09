/** What each figure is, as the chart engine's option: pure, from a
 * presentation and a theme. Nothing here draws. */

import type { EChartsCoreOption } from "echarts/core";

import { valueText } from "../format";
import type { Across, Curves, RecordedValue, ValueLine } from "../../api/presentation";
import { inOrder, linePoints } from "./data";
import { type FigureTheme, withAlpha } from "./theme";

/** A line drawn with at most this many points marks each of them. */
export const MARKED_UNDER = 48;

export interface Look {
  theme: FigureTheme;
  /** The y axis as a logarithm. */
  logY?: boolean;
}

function axis(name: string, theme: FigureTheme, more: object = {}) {
  return {
    type: "value", name, nameLocation: "middle", nameGap: 30, scale: true,
    axisLine: { lineStyle: { color: theme.text } }, axisLabel: { color: theme.text, formatter: (value: number) => valueText(value) },
    nameTextStyle: { color: theme.text }, splitLine: { lineStyle: { color: theme.grid, type: "solid" } }, ...more,
  };
}

/** Wheel zooms and dragging pans along x; with shift, along y. */
function zoom(y: boolean, overview = false) {
  return [
    { id: "x", type: "inside", xAxisIndex: 0, filterMode: y ? "none" : "filter" },
    { id: "y", type: "inside", yAxisIndex: 0, filterMode: "none", zoomOnMouseWheel: y ? true : "shift", moveOnMouseMove: y ? true : "shift" },
    ...(overview ? [{ id: "overview", type: "slider", xAxisIndex: 0, height: 18, bottom: 6, showDetail: false, brushSelect: false }] : []),
  ];
}

/** A read-out's box, in the theme's colours. */
function surface(theme: FigureTheme) {
  return { confine: true, backgroundColor: theme.readout.surface, borderColor: theme.grid, textStyle: { color: theme.readout.ink } };
}

/** The read-out: every series at the x under the pointer, values first.
 * Built as DOM nodes: a name is data, never markup. */
function readout(theme: FigureTheme, xName: string) {
  return {
    trigger: "axis", axisPointer: { type: "line", lineStyle: { color: theme.text, width: 1, type: "solid" } }, ...surface(theme),
    formatter: (rows: { seriesName: string; value: [number, number | null]; color: string; seriesId?: string }[]) => {
      const box = document.createElement("div");
      const head = document.createElement("div");
      head.textContent = `${xName} ${valueText(rows[0]?.value[0] ?? null)}`;
      head.style.opacity = "0.7";
      box.append(head);
      for (const row of rows) {
        if (row.seriesId?.startsWith("part:") || row.value[1] === null || row.value[1] === undefined) continue;
        const line = document.createElement("div");
        const key = document.createElement("span");
        key.style.cssText = `display:inline-block;width:12px;height:2px;margin-right:6px;vertical-align:middle;background:${row.color}`;
        const value = document.createElement("strong");
        value.textContent = valueText(row.value[1]);
        const name = document.createElement("span");
        name.textContent = ` ${row.seriesName}`;
        name.style.opacity = "0.8";
        line.append(key, value, name);
        box.append(line);
      }
      return box;
    },
  };
}

function line(id: string, name: string, color: string, data: [number, number | null][], more: object = {}) {
  return {
    id, name, type: "line", data, showSymbol: data.length <= MARKED_UNDER, symbolSize: 6, connectNulls: false,
    lineStyle: { width: 2, color }, itemStyle: { color }, emphasis: { focus: "series" }, ...more,
  };
}

/** A filled band between `lower` and `upper` (same x), as two stacked
 * series of which only the second is seen. */
function band(id: string, color: string, alpha: number, x: number[], lower: number[], upper: number[]) {
  const hidden = { type: "line", stack: id, showSymbol: false, silent: true, lineStyle: { opacity: 0 }, tooltip: { show: false }, legendHoverLink: false };
  return [
    { ...hidden, id: `part:${id}:lower`, name: id, data: x.map((at, index) => [at, lower[index]]) },
    { ...hidden, id: `part:${id}:upper`, name: id, areaStyle: { color: withAlpha(color, alpha) }, data: x.map((at, index) => [at, (upper[index] as number) - (lower[index] as number)]) },
  ];
}

function frame(look: Look, xName: string, legend: string[], overview = false) {
  return {
    animation: false,
    grid: { left: 60, right: 20, top: legend.length > 1 ? 34 : 14, bottom: overview ? 62 : 44 },
    legend: legend.length > 1 ? { type: "scroll", data: legend, textStyle: { color: look.theme.text }, top: 0, icon: "roundRect", itemHeight: 3, itemWidth: 14 } : undefined,
    tooltip: readout(look.theme, xName),
    toolbox: { show: true, left: -200, feature: { dataZoom: { yAxisIndex: "none" } } },
    dataZoom: zoom(false, overview),
  };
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

/** Curves: a line per session; per seed group its mean, a band of ± one
 * deviation, and a lighter band from the lowest to the highest value. */
export function curvesOption(curves: Curves, look: Look): EChartsCoreOption {
  const { theme } = look;
  const slots = curveSlots(curves);
  const series: object[] = [];
  const legend: string[] = [];
  for (const each of curves.bands) {
    const slot = slots.ofGroup.get(each.group);
    if (slot === undefined) continue;
    const color = theme.series(slot);
    const x = each.buckets.map((bucket) => bucket.start);
    series.push(
      ...band(`${each.group} lowest to highest`, color, 0.08, x, each.buckets.map((bucket) => bucket.low), each.buckets.map((bucket) => bucket.high)),
      ...band(`${each.group} ± deviation`, color, 0.2, x,
        each.buckets.map((bucket) => bucket.mean - (bucket.deviation ?? 0)), each.buckets.map((bucket) => bucket.mean + (bucket.deviation ?? 0))),
      line(`band:${each.group}`, `${each.group} mean`, color, each.buckets.map((bucket) => [bucket.start, bucket.mean]), { z: 3 }),
    );
    legend.push(`${each.group} mean`);
  }
  for (const each of curves.lines) {
    const member = each.group !== null && each.group !== undefined && slots.ofGroup.has(each.group);
    const color = theme.series(slots.ofSession.get(each.session_id) ?? 99);
    series.push(line(`line:${each.session_id}`, each.session_id, member ? withAlpha(color, 0.5) : color, linePoints(each.buckets),
      member ? { lineStyle: { width: 1, color: withAlpha(color, 0.5) } } : {}));
    legend.push(each.session_id);
  }
  return {
    ...frame(look, "iteration", legend, curves.bucket_width > 1),
    xAxis: axis("iteration", theme, { minInterval: 1 }),
    yAxis: axis("", theme, look.logY ? { type: "log" } : {}),
    series,
  };
}

/** One value per session against a setting: a marked line per combination
 * of the other settings, with a band of ± one deviation where seeds merge. */
export function acrossOption(across: Across, look: Look): EChartsCoreOption {
  const { theme } = look;
  const series: object[] = [];
  across.lines.forEach((each, slot) => {
    const color = theme.series(slot);
    const spread = each.points.filter((point) => point.deviation !== null && point.deviation !== undefined);
    if (spread.length > 1) {
      series.push(...band(`${each.name} ± deviation`, color, 0.18, spread.map((point) => point.x),
        spread.map((point) => point.mean - (point.deviation as number)), spread.map((point) => point.mean + (point.deviation as number))));
    }
    series.push(line(`line:${each.name}`, each.name, color, each.points.map((point) => [point.x, point.mean]), { showSymbol: true, symbolSize: 8 }));
  });
  return {
    ...frame(look, across.x, across.lines.map((each) => each.name)),
    xAxis: axis(across.x, theme),
    yAxis: axis("", theme, look.logY ? { type: "log" } : {}),
    series,
  };
}

/** Values against an x. Where x does not only rise, the values are drawn
 * as points: a line through them would claim an order they do not have. */
export function linesOption(lines: ValueLine[], xName: string, look: Look): EChartsCoreOption {
  const { theme } = look;
  return {
    ...frame(look, xName, lines.map((each) => each.name)),
    xAxis: axis(xName, theme),
    yAxis: axis("", theme, look.logY ? { type: "log" } : {}),
    series: lines.map((each, slot) => {
      const data = each.x.map((x, index): [number, number | null] => [x, each.y[index] ?? null]);
      return line(`line:${each.name}`, each.name, theme.series(slot), data,
        inOrder(each.x) ? {} : { showSymbol: true, symbolSize: 8, lineStyle: { width: 0, color: theme.series(slot) } });
    }),
  };
}

/** Whether a figure of `lines` is drawn as points (see `linesOption`). */
export function drawnAsPoints(lines: ValueLine[]): boolean {
  return lines.some((each) => !inOrder(each.x));
}

/** A grid of values coloured by magnitude, or (`diverging`: a difference)
 * by sign either side of a neutral zero. */
export function cellsOption(cells: NonNullable<RecordedValue["cells"]>, look: Look, diverging = false): EChartsCoreOption {
  const { theme } = look;
  const data: [number, number, number][] = [];
  cells.values.forEach((value, index) => {
    if (value !== null) data.push([index % cells.columns, Math.floor(index / cells.columns), value]);
  });
  const labels = (count: number) => Array.from({ length: count }, (_, index) => String(index));
  const category = (name: string, count: number, more: object = {}) => ({
    type: "category", name, nameLocation: "middle", nameGap: 28, data: labels(count),
    axisLine: { lineStyle: { color: theme.text } }, axisLabel: { color: theme.text }, nameTextStyle: { color: theme.text },
    splitArea: { show: false }, ...more,
  });
  return {
    animation: false,
    grid: { left: 56, right: 96, top: 14, bottom: 44 },
    tooltip: {
      ...surface(theme),
      formatter: (cell: { value: [number, number, number] }) => {
        const box = document.createElement("div");
        const value = document.createElement("strong");
        value.textContent = valueText(cell.value[2]);
        box.append(value, document.createTextNode(` row ${cell.value[1]}, column ${cell.value[0]}`));
        return box;
      },
    },
    xAxis: category("column", cells.columns),
    yAxis: category("row", cells.rows, { inverse: true }),
    visualMap: {
      min: cells.low, max: cells.high, calculable: true, orient: "vertical", right: 8, top: "center",
      textStyle: { color: theme.text }, inRange: { color: diverging ? theme.diverging : theme.sequential },
      formatter: (value: number) => valueText(value),
    },
    dataZoom: zoom(true),
    series: [{
      id: "cells", type: "heatmap", data, progressive: 20000, emphasis: { itemStyle: { borderColor: theme.text, borderWidth: 1 } },
      // A gap of the surface between cells while there are few enough to see one.
      itemStyle: { borderColor: theme.readout.surface, borderWidth: cells.rows * cells.columns <= 2500 ? 1 : 0 },
    }],
  };
}

/** Counts in bins as bars on a value axis, each from its bin's lower edge
 * to its upper one with a gap of the surface between neighbours. */
export function histogramOption(histogram: NonNullable<RecordedValue["histogram"]>, look: Look): EChartsCoreOption {
  const { theme } = look;
  const color = theme.series(0);
  const bars = histogram.counts.map((count, bin) => [histogram.edges[bin] as number, histogram.edges[bin + 1] as number, count]);
  return {
    animation: false,
    grid: { left: 60, right: 20, top: 14, bottom: 44 },
    tooltip: {
      ...surface(theme),
      formatter: (bar: { value: [number, number, number] }) => {
        const box = document.createElement("div");
        const value = document.createElement("strong");
        value.textContent = String(bar.value[2]);
        box.append(value, document.createTextNode(` from ${valueText(bar.value[0])} to ${valueText(bar.value[1])}`));
        return box;
      },
    },
    xAxis: axis("value", theme, { min: histogram.edges[0], max: histogram.edges[histogram.edges.length - 1], splitLine: { show: false } }),
    yAxis: axis("count", theme, { scale: false, min: 0, minInterval: 1 }),
    dataZoom: zoom(false),
    series: [{
      id: "bins", type: "custom", data: bars, encode: { x: [0, 1], y: 2 }, clip: true,
      renderItem: (_: unknown, api: { value: (index: number) => number; coord: (point: [number, number]) => [number, number] }) => {
        const [left, top] = api.coord([api.value(0), api.value(2)]);
        const [right, bottom] = api.coord([api.value(1), 0]);
        const gap = Math.min(1, (right - left) / 4);
        return {
          type: "rect", shape: { x: left + gap, y: top, width: Math.max(right - left - 2 * gap, 1), height: bottom - top, r: [2, 2, 0, 0] },
          style: { fill: color }, emphasis: { style: { fill: withAlpha(color, 0.75) } },
        };
      },
    }],
  };
}
