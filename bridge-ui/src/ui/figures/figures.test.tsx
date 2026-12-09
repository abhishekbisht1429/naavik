import { MantineProvider } from "@mantine/core";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import type { Across, Curves, LineBucket, RecordedValue, ValueLine } from "../../api/presentation";
import { inOrder, linePoints, withDetail } from "./data";
import { AcrossFigure, CurvesFigure, ValueFigure } from "./index";
import { acrossOption, cellsOption, curveSlots, curvesOption, drawnAsPoints, histogramOption, linesOption } from "./options";
import { figureTheme, seriesColor, withAlpha } from "./theme";

afterEach(cleanup);

function bucket(start: number, values: Partial<LineBucket> = {}): LineBucket {
  return {
    start, count: 1, nonfinite: 0, mean: start, low: start, low_iteration: start, high: start, high_iteration: start,
    first_value: start, first_value_iteration: start, last_value: start, last_value_iteration: start, ...values,
  };
}

const bandBucket = (start: number, mean: number, deviation: number | null) => ({
  start, seeds: deviation === null ? 1 : 2, missing: 0, mean, deviation, lowest_mean: mean - 1, highest_mean: mean + 1, low: mean - 2, high: mean + 2,
});

const CURVES: Curves = {
  quantity: "loss", bucket_width: 1, first_iteration: null, last_iteration: null, notes: ["a note"], cursor: "c1",
  lines: [
    { session_id: "a/s1", group: "G1", values: 2, nonfinite: 0, buckets: [bucket(1), bucket(2)], removed: [] },
    { session_id: "a/s2", group: "G1", values: 1, nonfinite: 0, buckets: [bucket(1)], removed: [] },
    { session_id: "b/s1", group: "G2", values: 1, nonfinite: 0, buckets: [bucket(1)], removed: [] },
    { session_id: "alone", group: null, values: 1, nonfinite: 0, buckets: [bucket(3)], removed: [] },
  ],
  bands: [
    { group: "G1", members: 2, buckets: [bandBucket(1, 4, 1), bandBucket(2, 3, null)], removed: [] },
    { group: "G2", members: 1, buckets: [], removed: [] },
  ],
};

interface Series { id: string; name: string; data: unknown[]; lineStyle?: { width?: number; color?: string; opacity?: number }; showSymbol?: boolean; stack?: string; areaStyle?: { color: string } }
const seriesOf = (option: unknown) => (option as { series: Series[] }).series;
const look = { theme: figureTheme("light") };

test("a line is drawn with each bucket's first, lowest, highest and last value, in iteration order", () => {
  const reduced = bucket(1, {
    count: 30, low: -2, low_iteration: 17, high: 9, high_iteration: 5, first_value: 1, first_value_iteration: 1, last_value: 4, last_value_iteration: 32,
  });
  expect(linePoints([reduced, bucket(40)])).toEqual([[1, 1], [5, 9], [17, -2], [32, 4], [40, 40]]);
  // A value that is not finite is not a point; a bucket of none has none.
  expect(linePoints([bucket(7, { count: 0, mean: null, low: null, low_iteration: null, high: null, high_iteration: null, first_value: null, last_value: null })])).toEqual([]);
  expect(linePoints([bucket(3, { first_value: null, first_value_iteration: 2 })])).toEqual([[3, 3]]);
});

test("zoomed into a long curve, the detail of the range replaces the reduced buckets there", () => {
  const overview: Curves = { ...CURVES, bucket_width: 4, lines: [{ ...CURVES.lines[0]!, buckets: [bucket(1), bucket(5), bucket(9)] }], bands: [{ ...CURVES.bands[0]!, buckets: [bandBucket(1, 1, 1), bandBucket(5, 2, 1), bandBucket(9, 3, 1)] }] };
  const detail: Curves = { ...overview, bucket_width: 1, first_iteration: 5, last_iteration: 8, lines: [{ ...overview.lines[0]!, buckets: [bucket(5), bucket(6), bucket(8)] }], bands: [{ ...overview.bands[0]!, buckets: [bandBucket(6, 9, 1)] }] };
  const shown = withDetail(overview, detail);
  expect(shown.lines[0]!.buckets.map((each) => each.start)).toEqual([1, 5, 6, 8, 9]);
  expect(shown.bands[0]!.buckets.map((each) => [each.start, each.mean])).toEqual([[1, 1], [6, 9], [9, 3]]);
  expect(withDetail(overview, null)).toBe(overview);
  expect(withDetail(overview, { ...detail, bucket_width: 4 })).toBe(overview);          // no finer than what is shown
  const open: Curves = { ...detail, first_iteration: null, last_iteration: null, lines: [], bands: [] };
  expect(withDetail(overview, open).lines[0]!.buckets).toHaveLength(3);                  // a line the detail lacks stays
});

test("a seed group with a band is one colour: its mean, its bands, its members thin; any other session its own", () => {
  const slots = curveSlots(CURVES);
  expect([...slots.ofGroup]).toEqual([["G1", 0]]);                                       // G2 has no band: its session is its own
  expect([...slots.ofSession]).toEqual([["a/s1", 0], ["a/s2", 0], ["b/s1", 1], ["alone", 2]]);
  const series = seriesOf(curvesOption(CURVES, look));
  expect(series.map((each) => each.id)).toEqual([
    "part:G1 lowest to highest:lower", "part:G1 lowest to highest:upper", "part:G1 ± deviation:lower", "part:G1 ± deviation:upper",
    "band:G1", "line:a/s1", "line:a/s2", "line:b/s1", "line:alone"]);
  const byId = Object.fromEntries(series.map((each) => [each.id, each]));
  expect(byId["band:G1"]!.lineStyle).toEqual({ width: 2, color: seriesColor(0, "light") });
  expect(byId["line:a/s1"]!.lineStyle).toEqual({ width: 1, color: withAlpha(seriesColor(0, "light"), 0.5) });
  expect(byId["line:b/s1"]!.lineStyle).toEqual({ width: 2, color: seriesColor(1, "light") });
  // A band is its lower edge and, stacked on it, the distance to its upper one.
  expect(byId["part:G1 ± deviation:lower"]!.data).toEqual([[1, 3], [2, 3]]);
  expect(byId["part:G1 ± deviation:upper"]!.data).toEqual([[1, 2], [2, 0]]);
  expect(byId["part:G1 lowest to highest:upper"]!.areaStyle).toEqual({ color: withAlpha(seriesColor(0, "light"), 0.08) });
  const option = curvesOption(CURVES, look) as { legend: { data: string[] }; yAxis: { type: string }; dataZoom: { id: string }[] };
  expect(option.legend.data).toEqual(["G1 mean", "a/s1", "a/s2", "b/s1", "alone"]);
  expect(option.dataZoom.map((each) => each.id)).toEqual(["x", "y"]);
  const reduced = curvesOption({ ...CURVES, bucket_width: 8 }, { ...look, logY: true }) as typeof option;
  expect(reduced.dataZoom.map((each) => each.id)).toEqual(["x", "y", "overview"]);       // a long curve has its overview
  expect(reduced.yAxis.type).toBe("log");
});

test("a ninth series is gray, in every theme, and a theme's scales run from its surface", () => {
  for (const scheme of ["light", "dark", "neon"] as const) {
    const theme = figureTheme(scheme);
    expect(theme.series(8)).toBe(theme.series(20));
    expect(new Set(Array.from({ length: 8 }, (_, slot) => theme.series(slot))).size).toBe(8);
    expect(theme.diverging).toHaveLength(9);
  }
  expect(figureTheme("light").sequential[0]).toBe("#cce3fd");
  expect(figureTheme("dark").sequential[0]).toBe("#0e3d7e");
});

const ACROSS: Across = {
  quantity: "acc", field: "last", x: "lr", notes: [],
  lines: [
    { name: "momentum=0", settings: { momentum: 0 }, points: [{ x: 0.1, sessions: 2, mean: 0.6, deviation: 0.1, low: 0.5, high: 0.7 }, { x: 0.5, sessions: 2, mean: 0.8, deviation: 0.2, low: 0.6, high: 1 }] },
    { name: "momentum=0.9", settings: { momentum: 0.9 }, points: [{ x: 0.1, sessions: 1, mean: 0.7, deviation: null, low: 0.7, high: 0.7 }] },
  ],
};

test("across: a marked line per combination of settings, a band where seeds merge", () => {
  const series = seriesOf(acrossOption(ACROSS, look));
  expect(series.map((each) => each.id)).toEqual(["part:momentum=0 ± deviation:lower", "part:momentum=0 ± deviation:upper", "line:momentum=0", "line:momentum=0.9"]);
  expect(series[2]!.data).toEqual([[0.1, 0.6], [0.5, 0.8]]);
  expect(series[2]!.showSymbol).toBe(true);
  expect(series[0]!.data).toEqual([[0.1, 0.5], [0.5, 0.6000000000000001]]);
});

test("values against an x that does not only rise are points, not a line", () => {
  const rising: ValueLine = { name: "a", x: [0, 1, 2], y: [1, null, 3] };
  const tangled: ValueLine = { name: "b", x: [3, 1, 2], y: [1, 2, 3] };
  expect([inOrder(rising.x), inOrder(tangled.x), inOrder([1, 1])]).toEqual([true, false, false]);
  expect([drawnAsPoints([rising]), drawnAsPoints([rising, tangled])]).toEqual([false, true]);
  const [line, points] = seriesOf(linesOption([rising, tangled], "index", look));
  expect(line!.data).toEqual([[0, 1], [1, null], [2, 3]]);
  expect(line!.lineStyle!.width).toBe(2);
  expect([points!.lineStyle!.width, points!.showSymbol]).toEqual([0, true]);
});

test("a grid is coloured by magnitude, a difference by sign either side of zero", () => {
  const cells = { rows: 2, columns: 2, values: [1, null, 3, 4], low: 1, high: 4 };
  const option = cellsOption(cells, look) as { series: { data: number[][] }[]; visualMap: { min: number; max: number; inRange: { color: string[] } } };
  expect(option.series[0]!.data).toEqual([[0, 0, 1], [0, 1, 3], [1, 1, 4]]);                // [column, row, value]; a cell not finite is blank
  expect([option.visualMap.min, option.visualMap.max]).toEqual([1, 4]);
  expect(option.visualMap.inRange.color).toEqual(look.theme.sequential);
  const difference = cellsOption({ ...cells, low: -4 }, look, true) as typeof option;
  expect(difference.visualMap.inRange.color).toEqual(look.theme.diverging);
});

test("a histogram is a bar per bin, from its lower edge to its upper one", () => {
  const option = histogramOption({ edges: [0, 0.5, 1], counts: [3, 1], nonfinite: 0 }, look) as { series: { data: number[][] }[]; xAxis: { min: number; max: number } };
  expect(option.series[0]!.data).toEqual([[0, 0.5, 3], [0.5, 1, 1]]);
  expect([option.xAxis.min, option.xAxis.max]).toEqual([0, 1]);
});

function shown(ui: React.ReactNode) {
  return render(<MantineProvider>{ui}</MantineProvider>);
}

const VALUE: RecordedValue = {
  quantity: "weights", kind: "tensor", iteration: 3, iterations: [3], shape: [2, 2], dtype: "float32", columns: null,
  view: "heatmap", views: ["line", "heatmap", "histogram", "table"], at: [], lines: [],
  cells: { rows: 2, columns: 2, values: [1, 2, 3, 4], low: 1, high: 4 }, histogram: null, image: null, table: null, notes: ["pooled"],
};

test("a figure is named, says its notes, and says so where the browser cannot draw", () => {
  // (jsdom has no canvas: the figures say so instead of drawing, and offer no controls.)
  shown(<CurvesFigure curves={CURVES} label="loss curves" />);
  const curves = screen.getByRole("figure", { name: "loss curves" });
  expect(within(curves).getByText("this browser cannot draw figures")).toBeTruthy();
  expect(within(within(curves).getByRole("list", { name: "loss curves: notes" })).getByText("a note")).toBeTruthy();
  expect(within(curves).queryByRole("button", { name: "Zoom in" })).toBeNull();
  shown(<AcrossFigure across={ACROSS} label="acc across lr" />);
  expect(screen.getByRole("figure", { name: "acc across lr" })).toBeTruthy();
  shown(<ValueFigure value={VALUE} label="weights" />);
  expect(within(screen.getByRole("figure", { name: "weights as a heatmap" })).getByText("pooled")).toBeTruthy();
  shown(<ValueFigure label="picture" value={{ ...VALUE, view: "image", cells: null, image: { width: 1, height: 1, rgba: "AAAA/w==", low: 0, high: 255 } }} />);
  const image = screen.getByRole("figure", { name: "picture as an image" });
  expect(within(image).getByText("this browser cannot draw images")).toBeTruthy();
  expect(within(image).getByText("1 × 1; 0 is black, 255 white")).toBeTruthy();
});

test("a value as a table is its rows; a histogram of nothing finite says so", () => {
  shown(<ValueFigure label="stats" value={{ ...VALUE, kind: "table", view: "table", cells: null, table: { columns: ["class", "acc"], rows: [["a", "0.5"], ["b", "0.75"]], total_rows: 5 } }} />);
  const table = screen.getByRole("table", { name: "stats as a table" });
  expect(within(table).getAllByRole("row")).toHaveLength(3);
  expect(within(table).getByText("0.75")).toBeTruthy();
  expect(screen.getByText("the first 2 of 5 rows")).toBeTruthy();
  shown(<ValueFigure label="numbers" value={{ ...VALUE, view: "table", cells: null, table: { columns: ["value"], rows: [[1.5], [null]], total_rows: 2 } }} />);
  expect(within(screen.getByRole("table", { name: "numbers as a table" })).getByText("1.5")).toBeTruthy();
  shown(<ValueFigure label="empty" value={{ ...VALUE, view: "histogram", cells: null, histogram: { edges: [], counts: [], nonfinite: 2 } }} />);
  expect(screen.getByRole("figure", { name: "empty as a histogram" }).textContent).toBe("no finite value to count");
  shown(<ValueFigure label="counted" value={{ ...VALUE, view: "histogram", cells: null, histogram: { edges: [0, 1], counts: [2], nonfinite: 3 }, notes: [] }} />);
  expect(within(screen.getByRole("figure", { name: "counted as a histogram" })).getByText("3 values not finite or outside the range left out")).toBeTruthy();
  shown(<ValueFigure label="tangled" value={{ ...VALUE, view: "line", cells: null, lines: [{ name: "y", x: [2, 1], y: [1, 2] }], notes: [] }} />);
  expect(within(screen.getByRole("figure", { name: "tangled as a line" })).getByText("x is not in order: drawn as points")).toBeTruthy();
});

test("only the figure module knows the chart engine, and pages use the module through its entry", () => {
  const sources = import.meta.glob("../../**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
  const outside = Object.entries(sources).filter(([path]) => !path.startsWith("./") && !path.startsWith("../figures/"));
  expect(outside.length).toBeGreaterThan(100);
  const imports = (text: string) => [...text.matchAll(/from\s+"([^"]+)"/g)].map((found) => found[1] as string);
  const offending = outside.flatMap(([path, text]) => imports(text)
    .filter((name) => name.startsWith("echarts") || /ui\/figures\/(?!theme$)./.test(name) || /^\.\/figures\/(?!theme$)./.test(name))
    .map((name) => `${path} imports ${name}`));
  // (`figures/theme` is the one other file read: the appearance takes the name of its schemes from it.)
  expect(offending).toEqual([]);
});
