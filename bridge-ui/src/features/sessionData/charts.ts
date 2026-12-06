/** The ECharts options of the data views: pure, from the values drawn. */

import type { EChartsCoreOption } from "echarts/core";

import { finiteRange, type Histogram } from "./views";

export interface ChartColors {
  axis: string;
  /** One per line, in order. */
  series: string[];
}

export interface LineSeries {
  name: string;
  x: ArrayLike<number>;
  y: ArrayLike<number>;
}

const valueAt = (values: ArrayLike<number>, index: number) => values[index] ?? NaN;

const number = (value: number) => (Number.isFinite(value) ? value : null);

function axis(name: string, color: string, type: "value" | "category" = "value", data?: string[]) {
  return {
    type, name, nameLocation: "middle", nameGap: 28, data, scale: type === "value",
    axisLine: { lineStyle: { color } }, axisLabel: { color }, nameTextStyle: { color },
    splitLine: { show: false },
  };
}

/** Lines of y against x; a NaN or infinite y is a gap. */
export function lineOption(lines: LineSeries[], xName: string, colors: ChartColors): EChartsCoreOption {
  return {
    animation: false,
    color: colors.series,
    grid: { left: 64, right: 24, top: lines.length > 1 ? 36 : 16, bottom: 48 },
    legend: lines.length > 1 ? { textStyle: { color: colors.axis } } : undefined,
    tooltip: { trigger: "axis" },
    dataZoom: [{ type: "inside" }],
    xAxis: axis(xName, colors.axis),
    yAxis: axis("", colors.axis),
    series: lines.map((line) => ({
      name: line.name, type: "line", showSymbol: line.x.length <= 64, connectNulls: false,
      data: Array.from({ length: line.x.length }, (_, index) => [valueAt(line.x, index), number(valueAt(line.y, index))]),
    })),
  };
}

/** A rows × columns grid of values, coloured over `over` (by default from
 * the least to the greatest finite one; a NaN or infinite cell is left blank). */
export function heatmapOption(values: ArrayLike<number> & Iterable<number>, rows: number, columns: number, colors: ChartColors,
  over: [number, number] | null = null): EChartsCoreOption {
  const range = over ?? finiteRange(values) ?? [0, 1];
  const data: [number, number, number][] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const value = valueAt(values, row * columns + column);
      if (Number.isFinite(value)) data.push([column, row, value]);
    }
  }
  const labels = (count: number) => Array.from({ length: count }, (_, index) => String(index));
  return {
    animation: false,
    grid: { left: 56, right: 96, top: 16, bottom: 48 },
    tooltip: { position: "top" },
    xAxis: { ...axis("column", colors.axis, "category", labels(columns)), splitArea: { show: false } },
    yAxis: { ...axis("row", colors.axis, "category", labels(rows)), inverse: true },
    visualMap: {
      min: range[0], max: range[1], calculable: true, orient: "vertical", right: 8, top: "center",
      textStyle: { color: colors.axis },
    },
    series: [{ type: "heatmap", data, progressive: 20000 }],
  };
}

/** A histogram's bins as bars, each labelled by its range. */
export function histogramOption(counted: Histogram, colors: ChartColors): EChartsCoreOption {
  const digits = (value: number) => Number(value.toPrecision(4)).toString();
  const labels = counted.counts.map((_, bin) => `${digits(valueAt(counted.edges, bin))} – ${digits(valueAt(counted.edges, bin + 1))}`);
  return {
    animation: false,
    color: colors.series,
    grid: { left: 64, right: 24, top: 16, bottom: 48 },
    tooltip: { trigger: "axis" },
    xAxis: { ...axis("value", colors.axis, "category", labels), axisLabel: { color: colors.axis, hideOverlap: true } },
    yAxis: axis("count", colors.axis),
    series: [{ type: "bar", data: counted.counts, barCategoryGap: "4%" }],
  };
}
