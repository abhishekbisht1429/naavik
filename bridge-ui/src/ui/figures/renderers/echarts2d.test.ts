/** The ECharts adapter's own test: that each part of a scene becomes the
 * ECharts series that draws it. (Whether it draws is the conformance
 * suite's to check, in a browser.) */

import { expect, test } from "vitest";

import { figureTheme } from "../theme";
import { curvesScene, gridScene, histogramScene, linesScene, scatterScene } from "../scenes";
import { optionOf } from "./echarts2d";

const look = { theme: figureTheme("light") };
interface Option {
  series: { id: string; type: string; data: unknown[]; stack?: string; lineStyle?: { width: number }; renderItem?: unknown }[];
  xAxis: { type: string; data?: string[]; inverse?: boolean; minInterval?: number };
  yAxis: { type: string; min?: number };
  dataZoom: { id: string }[];
  tooltip: { trigger: string; showContent: boolean };
  visualMap?: { min: number; max: number; show: boolean; inRange: { color: string[] } };
}
const of = (scene: Parameters<typeof optionOf>[0]) => optionOf(scene) as unknown as Option;

test("lines and bands: a band is its lower edge and, stacked on it, the distance to its upper one", () => {
  const scene = curvesScene({
    quantity: "loss", bucket_width: 8, first_iteration: null, last_iteration: null, notes: [], cursor: "c",
    lines: [{ session_id: "a", group: "G", values: 1, nonfinite: 0, removed: [], buckets: [{ start: 1, count: 1, nonfinite: 0, mean: 1, low: 1, low_iteration: 1, high: 1, high_iteration: 1, first_value: 1, first_value_iteration: 1, last_value: 1, last_value_iteration: 1 }] }],
    bands: [{ group: "G", members: 2, removed: [], buckets: [{ start: 1, seeds: 2, missing: 0, mean: 4, deviation: 1, lowest_mean: 3, highest_mean: 5, low: 2, high: 6 }] }],
  }, { ...look, logY: true });
  const option = of(scene);
  const ids = option.series.map((each) => each.id);
  expect(ids).toEqual(["band:G:range:lower", "band:G:range:upper", "band:G:deviation:lower", "band:G:deviation:upper", "band:G", "line:a"]);
  const [lower, upper] = option.series.slice(2, 4);
  expect([lower!.data, upper!.data, lower!.stack, upper!.stack]).toEqual([[[1, 3]], [[1, 2]], "band:G:deviation", "band:G:deviation"]);
  expect([option.xAxis.type, option.xAxis.minInterval, option.yAxis.type]).toEqual(["value", 1, "log"]);
  expect(option.dataZoom.map((each) => each.id)).toEqual(["x", "y", "overview"]);
  expect([option.tooltip.trigger, option.tooltip.showContent]).toEqual(["axis", false]);   // the read-out is the figure's
});

test("points that claim no order are drawn without a line", () => {
  const option = of(linesScene([{ name: "y", x: [2, 1], y: [1, 2] }], "index", look));
  expect(option.series[0]!.lineStyle!.width).toBe(0);
});

test("a grid is a heatmap of [column, row, value], its colours by value, its rows top down", () => {
  const option = of(gridScene({ rows: 2, columns: 2, values: [1, null, 3, 4], low: 1, high: 4, row_axis: "row", column_axis: "column", row_labels: null, column_labels: null }, look));
  expect(option.series[0]!.data).toEqual([[0, 0, 1], [0, 1, 3], [1, 1, 4]]);
  expect(option.visualMap).toMatchObject({ show: false, min: 1, max: 4, inRange: { color: look.theme.sequential } });
  expect([option.xAxis.type, option.xAxis.data, option.dataZoom.map((each) => each.id)]).toEqual(["category", ["0", "1"], ["x", "y"]]);
  expect(option.tooltip.trigger).toBe("item");
});

test("a histogram's bars run from each edge to the next", () => {
  const option = of(histogramScene({ edges: [0, 0.5, 1], counts: [3, 1], nonfinite: 0 }, look));
  expect(option.series[0]!.data).toEqual([[0, 0.5, 3], [0.5, 1, 1]]);
  expect([option.series[0]!.type, typeof option.series[0]!.renderItem, option.yAxis.min]).toEqual(["custom", "function", 0]);
});

test("points on paths, joined, are a line per path through its own points only, whatever their colour", () => {
  const scatter = {
    x_axis: "loss", y_axis: "acc", z_axis: null, x: [1, 2, 3, 4, 5], y: [5, 4, 3, 2, 1], z: null, colour_by: "lr",
    labels: ["0.1", "0.5", "0.1", "0.5", "0.1"], label_order: ["0.1", "0.5"], shades: null, recorded: 5, paths: ["a", "b", "a", "b", "c"],
  };
  const option = of(scatterScene(scatter, look, true));
  const lines = option.series.filter((each) => each.type === "line");
  expect(lines.map((each) => each.data)).toEqual([[[1, 5], [3, 3]], [[2, 4], [4, 2]]]);        // "c" has one point: nothing to join
  expect(of(scatterScene(scatter, look, false)).series.every((each) => each.type === "scatter")).toBe(true);
});
