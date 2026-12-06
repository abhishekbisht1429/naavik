import { expect, test } from "vitest";

import { heatmapOption, histogramOption, lineOption } from "./charts";

const colors = { axis: "#555", series: ["#111", "#222"] };

test("a line leaves a gap at a NaN or infinite value", () => {
  const option = lineOption([{ name: "norm", x: [0, 1, 2], y: [1, NaN, Infinity] }], "index", colors) as { series: { data: unknown[] }[] };
  expect(option.series[0]!.data).toEqual([[0, 1], [1, null], [2, null]]);
});

test("a heatmap colours its finite cells from the least to the greatest", () => {
  const option = heatmapOption(Float64Array.from([1, NaN, 3, 5]), 2, 2, colors) as {
    series: { data: unknown[] }[]; visualMap: { min: number; max: number };
  };
  expect(option.series[0]!.data).toEqual([[0, 0, 1], [0, 1, 3], [1, 1, 5]]);
  expect([option.visualMap.min, option.visualMap.max]).toEqual([1, 5]);
});

test("a histogram's bars are labelled by their range", () => {
  const option = histogramOption({ edges: [0, 0.5, 1], counts: [3, 1], nonfinite: 0 }, colors) as {
    xAxis: { data: string[] }; series: { data: number[] }[];
  };
  expect(option.xAxis.data).toEqual(["0 – 0.5", "0.5 – 1"]);
  expect(option.series[0]!.data).toEqual([3, 1]);
});
