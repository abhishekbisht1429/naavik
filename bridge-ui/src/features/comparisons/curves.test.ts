import { expect, test } from "vitest";

import { seriesColor, withAlpha } from "../../ui/palette";
import { type Curves, tagChart } from "./curves";

const point = (step: number, value: number) => ({ step, value, wall_time: step });
const stats = (mean: number, std: number | null, min: number, max: number, n = 2) => ({ mean, std, min, max, n, nonfinite: 0, missing: 0 });

const CURVES: Curves = {
  tags: ["loss", "acc"],
  sessions: [
    { session_id: "a/s1", tag: "loss", points: [point(1, 3), point(2, 2)], nonfinite: 0, reduced_from: null },
    { session_id: "a/s2", tag: "loss", points: [point(2, 4), point(3, 1)], nonfinite: 2, reduced_from: null },
    { session_id: "b/s1", tag: "loss", points: [point(1, 5)], nonfinite: 0, reduced_from: 9000 },
    { session_id: "a/s1", tag: "acc", points: [point(1, 0.5)], nonfinite: 0, reduced_from: null },
  ],
  bands: [{ group: "A", tag: "loss", points: [{ step: 1, stats: stats(3, null, 3, 3, 1) }, { step: 2, stats: stats(3, 1, 2, 4) }], reduced_from: null }],
  problems: [],
};
const GROUPS = { "a/s1": "A", "a/s2": "A", "b/s1": "B" };

test("a tag's chart has every step once and each session's values at its own steps", () => {
  const { data } = tagChart(CURVES, "loss", GROUPS, "light");
  expect(data.steps).toEqual([1, 2, 3]);
  const line = (label: string) => data.lines.find((each) => each.label === label)!;
  expect(line("a/s1").values).toEqual([3, 2, null]);
  expect(line("a/s2").values).toEqual([null, 4, 1]);
  expect(data.lines.map((each) => each.label)).not.toContain("acc");
  expect(tagChart(CURVES, "acc", GROUPS, "light").data.lines.map((each) => each.label)).toEqual(["a/s1"]);
});

test("a seed group is a mean with a std band and a lighter min-max band, its members thin in its color", () => {
  const { data } = tagChart(CURVES, "loss", GROUPS, "light");
  const byLabel = Object.fromEntries(data.lines.map((line, index) => [line.label, { ...line, index }]));
  expect(byLabel["A mean"]!.values).toEqual([3, 3, null]);
  expect(byLabel["A +std"]!.values).toEqual([3, 4, null]);       // no std (one member): no spread
  expect(byLabel["A -std"]!.values).toEqual([3, 2, null]);
  expect(byLabel["A min"]!.values).toEqual([3, 2, null]);
  expect(data.lines.filter((line) => line.unlisted).map((line) => line.label)).toEqual(["A +std", "A -std", "A max", "A min"]);
  expect(data.bands).toEqual([
    { upper: byLabel["A +std"]!.index, lower: byLabel["A -std"]!.index, fill: withAlpha(seriesColor(0, "light"), 0.22) },
    { upper: byLabel["A max"]!.index, lower: byLabel["A min"]!.index, fill: withAlpha(seriesColor(0, "light"), 0.08) },
  ]);
  expect(byLabel["A mean"]!.color).toBe(seriesColor(0, "light"));
  expect(byLabel["a/s1"]).toMatchObject({ width: 1, color: withAlpha(seriesColor(0, "light"), 0.45) });
  // A session whose group has no band is a line of its own color.
  expect(byLabel["b/s1"]).toMatchObject({ width: 2, color: seriesColor(1, "light") });
});

test("without groups each session has its own color, the same for the same session in every chart", () => {
  const ungrouped = { ...CURVES, bands: [] };
  const loss = tagChart(ungrouped, "loss", {}, "dark").data.lines;
  expect(loss.map((line) => [line.label, line.color, line.width])).toEqual([
    ["a/s1", seriesColor(0, "dark"), 2], ["a/s2", seriesColor(1, "dark"), 2], ["b/s1", seriesColor(2, "dark"), 2],
  ]);
  expect(tagChart(ungrouped, "loss", {}, "dark").data.bands).toEqual([]);
});

test("what a chart leaves out is said", () => {
  expect(tagChart(CURVES, "loss", GROUPS, "light").notes).toEqual([
    "b/s1: 1 of 9000 points shown (reduced, its extremes kept)",
    "a/s2: 2 values not finite left out",
  ]);
  const reducedBand = { ...CURVES, bands: [{ ...CURVES.bands[0]!, reduced_from: 50 }] };
  expect(tagChart(reducedBand, "loss", GROUPS, "light").notes).toContain("A band: 2 of 50 points shown (reduced, its extremes kept)");
});

test("hues come in a fixed order and are never cycled: past the eighth a series is gray", () => {
  const hues = Array.from({ length: 8 }, (_, slot) => seriesColor(slot, "light"));
  expect(new Set(hues).size).toBe(8);
  expect(seriesColor(8, "light")).toBe(seriesColor(20, "light"));
  expect(hues).not.toContain(seriesColor(8, "light"));
  expect(seriesColor(0, "dark")).not.toBe(seriesColor(0, "light"));
  expect(withAlpha("#ff8000", 0.5)).toBe("rgba(255, 128, 0, 0.5)");
});
