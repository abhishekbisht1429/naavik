import { MantineProvider } from "@mantine/core";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import type { Across, AnalysisChart, Curves, LineBucket, RecordedValue, ValueLine } from "../../api/presentation";
import { inOrder, linePoints, withDetail } from "./data";
import { AcrossFigure, ChartFigure, CurvesFigure, drawnHeightIn, FigureHeight, ScatterFigure, type ShownRange, StripFigure, ValueFigure } from "./index";
import { FIGURE_PREFERENCES_KEY, preferencesOf } from "./preferences";
import { readOutAt, readOutOfPart } from "./readout";
import { fakeRenderers } from "./renderers/fake";
import { RenderersContext } from "./renderers/registry";
import type { Scene, SceneBand, SceneDots, SceneGrid, SceneLine } from "./scene";
import { pathsOf, withoutHidden, xExtent } from "./scene";
import { acrossGridScene, acrossScene, curveSlots, curvesScene, withGroupNames, drawnAsPoints, gridScene, histogramScene, linesScene, MOST_CLASSES, scatterScene, stripScene } from "./scenes";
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

const look = { theme: figureTheme("light") };
const byId = (scene: Scene) => Object.fromEntries(scene.parts.map((part) => [part.id, part]));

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
  const scene = curvesScene(CURVES, look);
  expect(scene.parts.map((each) => each.id)).toEqual([
    "band:G1:range", "band:G1:deviation", "band:G1", "line:a/s1", "line:a/s2", "line:b/s1", "line:alone"]);
  const parts = byId(scene);
  const [mean, member, other] = [parts["band:G1"], parts["line:a/s1"], parts["line:b/s1"]] as SceneLine[];
  expect([mean!.colour, mean!.width]).toEqual([seriesColor(0, "light"), 2]);
  expect([member!.colour, member!.width]).toEqual([withAlpha(seriesColor(0, "light"), 0.5), 1]);
  expect([other!.colour, other!.width]).toEqual([seriesColor(1, "light"), 2]);
  const deviation = parts["band:G1:deviation"] as SceneBand;
  expect([deviation.x, deviation.lower, deviation.upper]).toEqual([[1, 2], [3, 3], [5, 3]]);
  expect((parts["band:G1:range"] as SceneBand).opacity).toBe(0.08);
  // A group's bands are shown and hidden with its mean.
  expect(new Set(scene.parts.filter((part) => part.legend === "band:G1").map((part) => part.id))).toEqual(new Set(["band:G1:range", "band:G1:deviation", "band:G1"]));
  expect(scene.legend.map((entry) => entry.name)).toEqual(["G1 mean", "a/s1", "a/s2", "b/s1", "alone"]);
  expect([scene.overview, scene.axes.y.scale, scene.readOut, scene.zoom]).toEqual([false, "linear", "along x", "x"]);
  const reduced = curvesScene({ ...CURVES, bucket_width: 8 }, { ...look, logY: true });
  expect([reduced.overview, reduced.axes.y.scale]).toEqual([true, "log"]);              // a long curve has its overview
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
  const scene = acrossScene(ACROSS, look);
  expect(scene.parts.map((each) => each.id)).toEqual(["line:momentum=0:deviation", "line:momentum=0", "line:momentum=0.9"]);
  const line = scene.parts[1] as SceneLine;
  expect([line.points, line.marked]).toEqual([[[0.1, 0.6], [0.5, 0.8]], true]);
  expect((scene.parts[0] as SceneBand).lower).toEqual([0.5, 0.6000000000000001]);
  expect(scene.axes.x.name).toBe("lr");
  expect([scene.axes.y.name, acrossScene(ACROSS, look, null, "acc (mean)").axes.y.name]).toEqual(["", "acc (mean)"]);   // named when asked
});

test("values against an x that does not only rise are points, not a line", () => {
  const rising: ValueLine = { name: "a", x: [0, 1, 2], y: [1, null, 3] };
  const tangled: ValueLine = { name: "b", x: [3, 1, 2], y: [1, 2, 3] };
  expect([inOrder(rising.x), inOrder(tangled.x), inOrder([1, 1])]).toEqual([true, false, false]);
  expect([drawnAsPoints([rising]), drawnAsPoints([rising, tangled])]).toEqual([false, true]);
  const [line, points] = linesScene([rising, tangled], "index", look).parts as SceneLine[];
  expect([line!.points, line!.joined]).toEqual([[[0, 1], [1, null], [2, 3]], true]);
  expect([points!.joined, points!.marked]).toEqual([false, true]);
  expect(linesScene([rising], "index", look).legend).toEqual([]);                        // one line needs no legend
});

test("a grid is coloured by magnitude, a difference by sign either side of zero; its axes name rows and columns", () => {
  const cells = { rows: 2, columns: 2, values: [1, null, 3, 4], low: 1, high: 4, row_axis: "row", column_axis: "column", row_labels: null, column_labels: null };
  const scene = gridScene(cells, look);
  expect(scene.parts[0]).toMatchObject({ kind: "grid", rows: 2, columns: 2, values: [1, null, 3, 4], colours: look.theme.sequential, gaps: true });
  expect(scene.colourScale).toEqual({ low: 1, high: 4, colours: look.theme.sequential });
  expect([scene.axes.x.labels, scene.axes.y.reversed, scene.zoom, scene.readOut]).toEqual([["0", "1"], true, "both", "under"]);
  expect(gridScene({ ...cells, low: -4 }, look, true).colourScale!.colours).toEqual(look.theme.diverging);
  const named = gridScene(cells, look, false, { rows: { name: "layer", labels: ["l0", "l1"] }, columns: { name: "head", labels: ["h0", "h1"] } });
  expect(readOutAt(named, 1, 1)).toEqual({ heading: "layer l1, head h1", rows: [{ colour: null, value: "4", name: "value" }] });
  expect(readOutAt(named, 1, 0)).toBeNull();                                              // not finite there: nothing to read
  expect(readOutAt(named, 5, 0)).toBeNull();                                              // off the grid
});

test("a histogram is a bar per bin; the read-out says the bin under the pointer", () => {
  const scene = histogramScene({ edges: [0, 0.5, 1], counts: [3, 1], nonfinite: 0 }, look);
  expect(scene.parts[0]).toMatchObject({ kind: "bars", edges: [0, 0.5, 1], counts: [3, 1] });
  expect([scene.axes.x.min, scene.axes.x.max]).toEqual([0, 1]);
  expect(readOutAt(scene, 0.7, 0)).toEqual({ heading: "from 0.5 to 1", rows: [{ colour: look.theme.series(0), value: "1", name: "count" }] });
  expect(readOutAt(scene, 2, 0)).toBeNull();
});

test("along x, the read-out gives each line's value nearest the pointer", () => {
  const scene = curvesScene(CURVES, look);
  const read = readOutAt(scene, 1.8, 0)!;
  expect(read.heading).toBe("iteration 2");
  expect(read.rows.map((row) => [row.name, row.value])).toEqual([["G1 mean", "3"], ["a/s1", "2"], ["a/s2", "1"], ["b/s1", "1"], ["alone", "3"]]);
  expect(readOutAt({ ...scene, parts: [] }, 1, 0)).toBeNull();
});

function shown(ui: React.ReactNode, renderers = fakeRenderers()) {
  return { ...render(<MantineProvider><RenderersContext.Provider value={renderers.renderers}>{ui}</RenderersContext.Provider></MantineProvider>), drawings: renderers.drawings };
}

test("a figure draws its scene with the renderer, and its controls, legend and read-out are its own", async () => {
  let looked: ShownRange | null = null;
  const { drawings, unmount } = shown(<CurvesFigure curves={CURVES} label="loss curves" onShown={(range) => { looked = range; }} />);
  const figure = screen.getByRole("figure", { name: "loss curves" });
  await within(figure).findByRole("button", { name: "Zoom in" });
  const drawing = drawings[0]!;
  expect(drawing.scenes.at(-1)!.parts).toHaveLength(7);

  for (const name of ["Zoom in", "Zoom out", "Drag to select what to zoom to", "Show everything"]) fireEvent.click(within(figure).getByRole("button", { name }));
  expect(drawing.commands).toEqual(["zoomBy 0.5", "zoomBy 2", "selectToZoom true", "reset"]);
  fireEvent.click(within(figure).getByRole("button", { name: "Logarithmic y axis" }));
  expect(drawing.scenes.at(-1)!.axes.y.scale).toBe("log");

  // The legend: pressed while shown; pressing a group's entry hides its mean and both its bands.
  const legend = within(figure).getByRole("group", { name: "loss curves: legend" });
  const group = within(legend).getByRole("button", { name: "G1 mean" });
  expect(group.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(group);
  expect(group.getAttribute("aria-pressed")).toBe("false");
  expect(drawing.scenes.at(-1)!.parts.map((part) => part.id)).toEqual(["line:a/s1", "line:a/s2", "line:b/s1", "line:alone"]);
  fireEvent.click(group);
  expect(drawing.scenes.at(-1)!.parts).toHaveLength(7);

  // The read-out follows the pointer, and goes with it.
  act(() => drawing.point({ left: 10, top: 20, x: 3, y: 0 }));
  expect(within(figure).getByRole("status", { name: "loss curves: read-out" }).textContent).toContain("iteration 3");
  act(() => drawing.point({ left: 10, top: 20 }));                                         // off the plot
  expect(within(figure).queryByRole("status")).toBeNull();
  act(() => drawing.point({ left: 10, top: 20, x: 3, y: 0 }));
  act(() => drawing.point(null));
  expect(within(figure).queryByRole("status")).toBeNull();

  act(() => drawing.move({ first: 2, last: 9 }));
  expect(looked).toEqual({ first: 2, last: 9, following: false });
  expect(within(figure).queryByRole("group", { name: "loss curves: range" })).toBeNull();   // short and finished: no range row
  unmount();
  expect(drawing.disposed).toBe(true);
});

test("a figure says so where the browser cannot draw, and offers no controls", async () => {
  shown(<CurvesFigure curves={CURVES} label="loss curves" />, fakeRenderers(false));
  const curves = screen.getByRole("figure", { name: "loss curves" });
  expect(await within(curves).findByText("this browser cannot draw figures")).toBeTruthy();
  expect(within(within(curves).getByRole("list", { name: "loss curves: notes" })).getByText("a note")).toBeTruthy();
  expect(within(curves).queryByRole("button", { name: "Zoom in" })).toBeNull();
  cleanup();
  // The real renderer, in a browser without a canvas (jsdom), says the same.
  render(<MantineProvider><AcrossFigure across={ACROSS} label="acc across lr" /></MantineProvider>);
  expect(await within(screen.getByRole("figure", { name: "acc across lr" })).findByText("this browser cannot draw figures")).toBeTruthy();
});

test("a figure with nothing of value to draw says so, not empty axes", async () => {
  const none = { ...ACROSS, lines: ACROSS.lines.map((line) => ({ ...line, points: [] })) };          // runs shown, none with a value
  shown(<><AcrossFigure across={none} label="no values" /><AcrossFigure across={ACROSS} label="values" /></>);
  expect((await within(screen.getByRole("figure", { name: "no values" })).findByRole("status")).textContent)
    .toBe("no value to draw: none of what is shown has one");
  expect(within(screen.getByRole("figure", { name: "values" })).queryByRole("status")).toBeNull();
});

const VALUE: RecordedValue = {
  quantity: "weights", kind: "tensor", iteration: 3, iterations: [3], shape: [2, 2], dtype: "float32", columns: null,
  view: "heatmap", views: ["line", "heatmap", "histogram", "table"], at: [], lines: [],
  cells: { rows: 2, columns: 2, values: [1, 2, 3, 4], low: 1, high: 4, row_axis: "row", column_axis: "column", row_labels: null, column_labels: null }, histogram: null, image: null, table: null, scatter: null, picture: null, notes: ["pooled"],
  combine: null, batches: null,
};

test("a recorded value is drawn as its view: a grid with its colours, an image with its own controls", async () => {
  const fake = fakeRenderers();
  shown(<><ValueFigure value={VALUE} label="weights" /><ValueFigure label="difference" value={VALUE} diverging /></>, fake);
  const grid = screen.getByRole("figure", { name: "weights as a heatmap" });
  expect(within(grid).getByText("pooled")).toBeTruthy();
  expect(await within(grid).findByRole("img", { name: "weights as a heatmap: colours" })).toBeTruthy();
  await screen.findByRole("img", { name: "difference as a heatmap: colours" });
  const [magnitude, difference] = fake.drawings.map((drawing) => drawing.scenes.at(-1)!.parts[0] as { kind: string; colours: string[] });
  expect([magnitude!.kind, difference!.kind]).toEqual(["grid", "grid"]);
  expect(difference!.colours).toHaveLength(9);                                            // either side of a neutral zero
  expect(difference!.colours).not.toEqual(magnitude!.colours);
  shown(<ValueFigure label="picture" value={{ ...VALUE, view: "image", cells: null, image: { width: 1, height: 1, rgba: "AAAA/w==", low: 0, high: 255 } }} />);
  const image = screen.getByRole("figure", { name: "picture as an image" });
  expect(within(image).getByText("this browser cannot draw images")).toBeTruthy();         // jsdom: no canvas
  expect(within(image).getByText("1 × 1; 0 is black, 255 white")).toBeTruthy();
});

test("a recorded grid says its axes as the recorder declared them, by index where it gave no labels", () => {
  const scene = gridScene({ ...VALUE.cells!, row_axis: "layer", column_axis: "head", row_labels: null, column_labels: ["q", "k"] }, look);
  expect([scene.axes.y.name, scene.axes.y.labels, scene.axes.x.name, scene.axes.x.labels]).toEqual(["layer", ["0", "1"], "head", ["q", "k"]]);
  expect(readOutAt(scene, 1, 0)!.heading).toBe("layer 0, head k");
});

test("a grid is drawn flat or as a surface, the surface turned and read from its own controls", async () => {
  const fake = fakeRenderers();
  shown(<ValueFigure value={VALUE} label="weights" />, fake);
  const figure = screen.getByRole("figure", { name: "weights as a heatmap" });
  await within(figure).findByRole("button", { name: "Zoom in" });
  const flat = fake.drawings[0]!;
  expect(within(figure).queryByRole("button", { name: "above" })).toBeNull();               // 3-D controls only on the surface
  fireEvent.click(within(figure).getByRole("radio", { name: "Surface" }));
  await within(figure).findByRole("button", { name: "Taller" });
  const surface = fake.drawings[1]!;
  expect([flat.disposed, surface.scenes.at(-1)!.parts[0]!.kind]).toEqual([true, "grid"]);   // the same scene, drawn by the other renderer
  for (const name of ["above", "front", "side", "Taller", "Flatter", "Zoom in", "Show everything"]) fireEvent.click(within(figure).getByRole("button", { name }));
  fireEvent.keyDown(within(figure).getByRole("group", { name: "weights as a heatmap: surface in 3-D; the arrow keys turn it" }), { key: "ArrowLeft" });
  expect(surface.commands).toEqual(["viewFrom above", "viewFrom front", "viewFrom side", "heightBy 1.5", `heightBy ${1 / 1.5}`, "zoomBy 0.7", "reset", "turn -15 0"]);
  expect(within(figure).getByRole("img", { name: "weights as a heatmap: colours" })).toBeTruthy();
  act(() => surface.point({ left: 5, top: 5, part: "cells", index: 3 }));                     // the cell under the pointer: row 1, column 1
  expect(within(figure).getByRole("status", { name: "weights as a heatmap: read-out" }).textContent).toBe("row 1, column 14 value");
  act(() => surface.point({ left: 5, top: 5, part: "cells", index: 9 }));
  expect(within(figure).queryByRole("status")).toBeNull();
  fireEvent.click(within(figure).getByRole("radio", { name: "Flat" }));
  await within(figure).findByRole("button", { name: "Drag to select what to zoom to" });
  expect(surface.disposed).toBe(true);
});

test("without WebGL a grid says it cannot be drawn as a surface, and stays offered flat", async () => {
  shown(<ValueFigure value={VALUE} label="weights" />, fakeRenderers(true, false));
  const figure = screen.getByRole("figure", { name: "weights as a heatmap" });
  fireEvent.click(await within(figure).findByRole("radio", { name: "Surface" }));
  expect(await within(figure).findByText("this browser cannot draw 3-D figures")).toBeTruthy();
  expect(within(figure).queryByRole("button", { name: "Taller" })).toBeNull();
  fireEvent.click(within(figure).getByRole("radio", { name: "Flat" }));
  expect(await within(figure).findByRole("button", { name: "Zoom in" })).toBeTruthy();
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

test("only a renderer's adapter knows its drawing library, and pages use the module through its entry", () => {
  const sources = import.meta.glob("../../**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
  const imports = (text: string) => [...text.matchAll(/from\s+"([^"]+)"/g)].map((found) => found[1] as string);
  const library = (name: string) => /^(echarts|echarts-gl|three|plotly)(\/|$)/.test(name);
  const outside = Object.entries(sources).filter(([path]) => !path.startsWith("./") && !path.startsWith("../figures/"));
  expect(outside.length).toBeGreaterThan(100);
  const offending = outside.flatMap(([path, text]) => imports(text)
    .filter((name) => library(name) || /ui\/figures\/(?!theme$)./.test(name) || /^\.\/figures\/(?!theme$)./.test(name))
    .map((name) => `${path} imports ${name}`));
  // (`figures/theme` is the one other file read: the appearance takes the name of its schemes from it.)
  expect(offending).toEqual([]);
  // Inside the module, only the adapters in `renderers/` import a library, each its own one.
  const libraries = Object.entries(sources).filter(([path]) => path.startsWith("./"))
    .flatMap(([path, text]) => [...new Set(imports(text).filter(library).map((name) => name.split("/")[0]))].map((name) => `${path} imports ${name}`));
  expect(libraries).toEqual(["./renderers/echarts2d.ts imports echarts", "./renderers/three3d.ts imports three"]);
});

/** Curves of `last` iterations, reduced: a bucket per 1,000. */
const long = (last: number): Curves => ({
  ...CURVES, bucket_width: 1000, bands: [],
  lines: [{ session_id: "run", group: null, values: last, nonfinite: 0, removed: [],
    buckets: Array.from({ length: Math.floor((last - 1) / 1000) + 1 }, (_, index) => bucket(index * 1000 + 1)) }],
});

test("a long running curve opens on its latest iterations and its range row steps, jumps and follows", async () => {
  localStorage.removeItem(FIGURE_PREFERENCES_KEY);
  let looked: ShownRange | null = null;
  const onShown = (range: ShownRange | null) => { looked = range; };
  const renderers = fakeRenderers();
  const drawn = (curves: Curves) => (
    <MantineProvider><RenderersContext.Provider value={renderers.renderers}><CurvesFigure curves={curves} label="loss" live onShown={onShown} /></RenderersContext.Provider></MantineProvider>
  );
  const { rerender } = render(drawn(long(50_001)));
  const drawings = renderers.drawings;
  const row = await screen.findByRole("group", { name: "loss: range" });
  const drawing = drawings[0]!;
  const pressed = (name: string) => within(row).getByRole("button", { name }).getAttribute("aria-pressed");
  expect(drawing.commands).toEqual(["follow 10000"]);                                     // longer than 10k: opens following the last 10k
  expect(within(row).getByText("iterations 40,001 – 50,001 of 50,001")).toBeTruthy();
  expect([pressed("Follow latest"), pressed("Last 10k"), pressed("Last 1k"), pressed("Everything")]).toEqual(["true", "true", "false", "false"]);
  expect(within(row).queryByRole("button", { name: "Last 100k" })).toBeNull();            // not shorter than the run
  expect(looked).toEqual({ first: 40_001, last: 50_001, following: true });

  fireEvent.click(within(row).getByRole("button", { name: "Show earlier" }));              // half a range back
  expect(drawing.commands.at(-1)).toBe("show 35001 45001");
  expect([pressed("Follow latest"), looked]).toEqual(["false", { first: 35_001, last: 45_001, following: false }]);
  expect(within(row).queryByText("new iterations")).toBeNull();
  rerender(drawn(long(60_001)));
  expect(within(row).getByText("new iterations")).toBeTruthy();                           // more arrived since the reader moved
  expect(within(row).getByText("iterations 35,001 – 45,001 of 60,001")).toBeTruthy();       // and what is shown stays
  fireEvent.click(within(row).getByRole("button", { name: "Follow latest" }));
  expect(drawing.commands.at(-1)).toBe("follow 10000");
  expect(within(row).getByText("iterations 50,001 – 60,001 of 60,001")).toBeTruthy();
  expect(within(row).queryByText("new iterations")).toBeNull();

  fireEvent.keyDown(row, { key: "Home" });
  expect(drawing.commands.at(-1)).toBe("show 1 10001");
  fireEvent.keyDown(row, { key: "ArrowRight" });
  expect(drawing.commands.at(-1)).toBe("show 5001 15001");
  fireEvent.keyDown(row, { key: "ArrowLeft" });
  fireEvent.keyDown(row, { key: "ArrowLeft" });                                             // not before the first
  expect(drawing.commands.at(-1)).toBe("show 1 10001");
  fireEvent.keyDown(row, { key: "End" });
  expect(drawing.commands.at(-1)).toBe("follow 10000");
  fireEvent.click(within(row).getByRole("button", { name: "Last 1k" }));
  expect(drawing.commands.at(-1)).toBe("follow 1000");
  fireEvent.click(within(row).getByRole("button", { name: "Everything" }));
  expect([drawing.commands.at(-1), looked]).toEqual(["reset", null]);
  expect(within(row).getByText("iterations 1 – 60,001, all of them")).toBeTruthy();
  expect(pressed("Follow latest")).toBe("true");                                           // everything grows with the run

  act(() => drawing.move({ first: 100, last: 200 }));                                      // the reader's own zoom
  expect([pressed("Follow latest"), looked]).toEqual(["false", { first: 100, last: 200, following: false }]);
});

test("a long finished curve has a range row without following; a reader's setting of how one opens is kept", async () => {
  localStorage.setItem(FIGURE_PREFERENCES_KEY, JSON.stringify({ runningOpensOn: null, pointsPerLine: 3 }));
  const { drawings } = shown(<><CurvesFigure curves={long(50_001)} label="finished" /><CurvesFigure curves={long(50_001)} label="running" live /></>);
  const finished = await screen.findByRole("group", { name: "finished: range" });
  expect(within(finished).queryByRole("button", { name: "Follow latest" })).toBeNull();
  fireEvent.click(within(finished).getByRole("button", { name: "Last 10k" }));
  expect(drawings[0]!.commands).toEqual(["show 40001 50001"]);
  expect(drawings[1]!.commands).toEqual([]);                                               // set to open on everything
  expect(within(screen.getByRole("group", { name: "running: range" })).getByText("iterations 1 – 50,001, all of them")).toBeTruthy();

  fireEvent.click(within(screen.getByRole("figure", { name: "finished" })).getByRole("button", { name: "Figure settings" }));
  const settings = await screen.findByRole("dialog", { name: "Figure settings", hidden: true });  // shown once its fade ends, which jsdom never runs
  expect((within(settings).getByRole("combobox", { name: "A long running curve opens on", hidden: true }) as HTMLInputElement).value).toBe("everything");
  expect((within(settings).getByRole("combobox", { name: "Points drawn per line", hidden: true }) as HTMLInputElement).value).toBe("2,000");   // 3 is not offered
  localStorage.removeItem(FIGURE_PREFERENCES_KEY);
});

test("preferences read from storage keep each value offered and put back the default of any other", () => {
  expect(preferencesOf({ pointsPerLine: 5000, runningEveryMs: null, comparedEveryMs: 7, runningOpensOn: "all", other: 1 }))
    .toEqual({ pointsPerLine: 5000, runningEveryMs: null, comparedEveryMs: 10_000, runningOpensOn: 10_000 });
  expect(preferencesOf("not an object")).toEqual({ pointsPerLine: 2000, runningEveryMs: 3000, comparedEveryMs: 10_000, runningOpensOn: 10_000 });
});

test("each figure moves alone: a zoom, a step or a range picked in one leaves the others where they are", async () => {
  localStorage.removeItem(FIGURE_PREFERENCES_KEY);
  const renderers = fakeRenderers();
  render(
    <MantineProvider><RenderersContext.Provider value={renderers.renderers}>
      <CurvesFigure curves={long(5_001)} label="loss" />
      <CurvesFigure curves={long(5_001)} label="grad norm" />
    </RenderersContext.Provider></MantineProvider>,
  );
  await screen.findByRole("group", { name: "grad norm: range" });
  const [loss, grad] = renderers.drawings;
  act(() => loss!.move({ first: 10, last: 20 }));                                          // the reader zooms one
  fireEvent.click(within(screen.getByRole("figure", { name: "loss" })).getByRole("button", { name: "Zoom in" }));
  fireEvent.click(within(screen.getByRole("group", { name: "loss: range" })).getByRole("button", { name: "Last 1k" }));
  expect(loss!.commands.at(-1)).toBe("show 4001 5001");
  expect(grad!.commands).toEqual([]);                                                      // the other: as it was
  fireEvent.click(within(screen.getByRole("group", { name: "grad norm: range" })).getByRole("button", { name: "Everything" }));
  expect([grad!.commands, loss!.commands.at(-1)]).toEqual([["reset"], "show 4001 5001"]);
});

type Scatter = NonNullable<RecordedValue["scatter"]>;
const SCATTER: Scatter = {
  x_axis: "pc1", y_axis: "pc2", z_axis: null, x: [0, 1, 2, null], y: [0, 10, 20, 30], z: null,
  colour_by: null, labels: null, label_order: [], shades: null, recorded: 4, paths: null,
};

test("points are coloured by class, past eight classes the rest together, or along a scale by number", () => {
  const plain = scatterScene(SCATTER, look);
  expect([plain.parts.length, (plain.parts[0] as SceneDots).points, plain.legend, plain.colourScale]).toEqual([1, [[0, 0], [1, 10], [2, 20]], [], null]);
  const classes = Array.from({ length: MOST_CLASSES + 2 }, (_, index) => `c${index}`);
  const many = scatterScene({ ...SCATTER, x: classes.map((_, index) => index), y: classes.map(() => 0), colour_by: "class", labels: classes, label_order: classes }, look);
  expect(many.legend.map((entry) => entry.name)).toEqual([...classes.slice(0, MOST_CLASSES), "other (2 more)"]);
  expect((many.parts.at(-1) as SceneDots).index).toEqual([MOST_CLASSES, MOST_CLASSES + 1]);
  const shaded = scatterScene({ ...SCATTER, colour_by: "loss", shades: [1, null, 3, 4] }, look);
  const dots = shaded.parts[0] as SceneDots;
  expect([dots.index, dots.shades, shaded.colourScale!.low, shaded.colourScale!.high]).toEqual([[0, 2], [1, 3], 1, 3]);
  expect(dots.colours).toEqual([shaded.colourScale!.colours[0], shaded.colourScale!.colours.at(-1)]);
  expect(readOutOfPart(shaded, dots.id, 1)).toEqual({ heading: "point 2", rows: [
    { colour: null, value: "2", name: "pc1" }, { colour: null, value: "20", name: "pc2" }, { colour: dots.colours![1], value: "3", name: "loss" }] });
  expect(readOutAt(many, 3.01, 0)!.rows.at(-1)!.value).toBe("c3");                            // the dot nearest the pointer, and its class
  expect(readOutAt(many, 3.5, 0)).toBeNull();                                                   // none near
  const solid = scatterScene({ ...SCATTER, z_axis: "pc3", z: [5, 6, 7, 8] }, look, true);
  expect([solid.axes.z?.name, (solid.parts[0] as SceneDots).points[0], (solid.parts[0] as SceneDots).joined]).toEqual(["pc3", [0, 0, 5], true]);
});

test("a scatter is drawn flat or, with a third coordinate, in 3-D; joined in order on asking; A and B in one figure", async () => {
  const fake = fakeRenderers();
  const value: RecordedValue = { ...VALUE, view: "scatter", views: ["scatter"], cells: null, notes: ["4 points"],
    scatter: { ...SCATTER, colour_by: "class", labels: ["a", "b", "a", "b"], label_order: ["a", "b"] } };
  shown(<ValueFigure value={value} label="latent" />, fake);
  const flat = screen.getByRole("figure", { name: "latent as a scatter" });
  expect(within(flat).getByText("coloured by class")).toBeTruthy();
  await within(flat).findByRole("button", { name: "Zoom in" });
  fireEvent.click(within(flat).getByRole("button", { name: "Join in order" }));
  expect((fake.drawings.at(-1)!.scenes.at(-1)!.parts as SceneDots[]).map((part) => [part.name, part.joined])).toEqual([["a", true], ["b", true]]);
  cleanup();
  shown(<ValueFigure value={{ ...value, scatter: { ...value.scatter!, z_axis: "pc3", z: [1, 2, 3, 4] } }} label="latent" />, fake);
  const solid = screen.getByRole("figure", { name: "latent as a scatter" });
  await within(solid).findByRole("button", { name: "Taller" });
  const drawing = fake.drawings.at(-1)!;
  fireEvent.click(within(within(solid).getByRole("group", { name: "latent as a scatter: legend" })).getByRole("button", { name: "a" }));  // a class hidden
  expect(drawing.scenes.at(-1)!.parts.map((part) => part.name)).toEqual(["b"]);
  act(() => drawing.point({ left: 5, top: 5, part: "dots:b", index: 0 }));
  expect(within(solid).getByRole("status", { name: "latent as a scatter: read-out" }).textContent).toContain("point 1");
  fireEvent.keyDown(within(solid).getByRole("group", { name: "latent as a scatter: points in 3-D; the arrow keys turn it" }), { key: "ArrowUp" });
  expect(drawing.commands).toEqual(["turn 0 10"]);
  cleanup();
  shown(<ScatterFigure scatter={SCATTER} compared={{ ...SCATTER, x: [5, 6, 7, 8] }} label="A and B" />, fake);
  await within(screen.getByRole("figure", { name: "A and B" })).findByRole("button", { name: "Zoom in" });
  expect(fake.drawings.at(-1)!.scenes.at(-1)!.parts.map((part) => [part.name, (part as SceneDots).points.length])).toEqual([["A", 3], ["B", 4]]);
});

/** `count` runs, each a line over checkpoints 10, 20, 30 at `lr` 0.1 or 0.5 by turns. */
function runs(count: number, lrs: number[] = [0.1, 0.5]): Across {
  return {
    quantity: "acc", field: "mean", x: "training iteration", notes: [],
    lines: Array.from({ length: count }, (_, index) => ({
      name: `run ${index}`, settings: { lr: lrs[index % lrs.length], seed: index },
      points: [10, 20, 30].slice(0, index === 1 ? 2 : 3).map((x) => ({ x, sessions: 1, mean: index + x / 100, deviation: null, low: 0, high: 1 })),
    })),
  };
}

test("lines coloured by a setting: a hue per value, its legend entry hides all its lines; past 8 numbers one hue scaled", () => {
  const scene = acrossScene(runs(4), look, "lr");
  expect(scene.legend.map((entry) => entry.name)).toEqual(["lr = 0.1", "lr = 0.5"]);
  const lines = scene.parts as SceneLine[];
  expect(lines.map((each) => each.legend)).toEqual(["value:0.1", "value:0.5", "value:0.1", "value:0.5"]);
  expect(lines.map((each) => each.colour)).toEqual([seriesColor(0, "light"), seriesColor(1, "light"), seriesColor(0, "light"), seriesColor(1, "light")]);
  expect(readOutAt(scene, 20, 0)!.rows.map((row) => row.name)).toContain("run 2");           // the read-out still names the run
  expect(withoutHidden(scene, new Set(["value:0.1"])).parts.map((part) => part.id)).toEqual(["line:run 1", "line:run 3"]);
  const many = acrossScene(runs(10, [5, 1, 2, 3, 4, 6, 7, 8, 9, 10]), look, "lr");
  expect(many.legend.map((entry) => entry.name).slice(0, 3)).toEqual(["lr = 1", "lr = 2", "lr = 3"]);   // least first
  expect([many.legend[0]!.colour, many.legend.at(-1)!.colour]).toEqual([look.theme.sequential[0], look.theme.sequential.at(-1)]);
  expect((acrossScene(runs(13), look).parts[0] as SceneLine).width).toBe(1);                // many lines are thin
});

test("across as a grid: its lines down in their order, its x values across, nothing where a line has no value", () => {
  const scene = acrossGridScene(runs(3), look);
  const grid = scene.parts[0] as SceneGrid;
  expect([scene.axes.y.labels, scene.axes.x.labels, scene.axes.x.name]).toEqual([["run 0", "run 1", "run 2"], ["10", "20", "30"], "training iteration"]);
  expect(grid.values).toEqual([0.1, 0.2, 0.3, 1.1, 1.2, null, 2.1, 2.2, 2.3]);
  expect([grid.low, grid.high, grid.colours]).toEqual([0.1, 2.3, look.theme.sequential]);
  expect(readOutAt(scene, 1, 2)!.heading).toBe("run run 2, training iteration 20");
  const change = acrossGridScene({ ...runs(3), lines: runs(3).lines.map((each) => ({ ...each, points: each.points.map((point) => ({ ...point, mean: -point.mean })) })) }, look, true);
  expect([(change.parts[0] as SceneGrid).low, (change.parts[0] as SceneGrid).high, (change.parts[0] as SceneGrid).colours]).toEqual([-2.3, 2.3, look.theme.diverging]);
});

test("across offers lines or a grid from 3 lines and 3 points, opening on the grid past 12 lines", async () => {
  const fake = fakeRenderers();
  shown(<><AcrossFigure across={runs(4)} label="few" colourBy="lr" /><AcrossFigure across={runs(13)} label="many" /><AcrossFigure across={runs(2)} label="two" /></>, fake);
  const few = screen.getByRole("figure", { name: "few" });
  await within(few).findByRole("button", { name: "Zoom in" });
  expect(fake.drawings[0]!.scenes.at(-1)!.parts[0]!.kind).toBe("line");
  expect(fake.drawings[1]!.scenes.at(-1)!.parts[0]!.kind).toBe("grid");
  expect(within(screen.getByRole("figure", { name: "many" })).getByRole("radiogroup", { name: "many: drawn as" })).toBeTruthy();  // flat or surface
  expect(within(screen.getByRole("figure", { name: "two" })).queryByRole("radiogroup", { name: "two: lines or grid" })).toBeNull();
  fireEvent.click(within(within(few).getByRole("radiogroup", { name: "few: lines or grid" })).getByRole("radio", { name: "Grid" }));
  await within(screen.getByRole("figure", { name: "few" })).findByRole("img", { name: "few: colours" });
  expect(fake.drawings.at(-1)!.scenes.at(-1)!.parts[0]!.kind).toBe("grid");
});

test("points on paths open joined, a path's points joined in order; without paths, all of them, when asked", async () => {
  const scatter = { x_axis: "loss", y_axis: "acc", z_axis: null, x: [1, 2, 3], y: [3, 2, 1], z: null, colour_by: null, labels: null,
    label_order: [], shades: null, recorded: 3, paths: ["lr=0.1", "lr=0.5", "lr=0.1"] };
  const [dots] = scatterScene(scatter, look, true).parts as SceneDots[];
  expect([dots!.paths, pathsOf(dots!)]).toEqual([["lr=0.1", "lr=0.5", "lr=0.1"], [[0, 2], [1]]]);
  expect(pathsOf((scatterScene({ ...scatter, paths: null }, look, true).parts as SceneDots[])[0]!)).toEqual([[0, 1, 2]]);
  shown(<><ScatterFigure scatter={scatter} label="on paths" /><ScatterFigure scatter={{ ...scatter, paths: null }} label="points" /></>);
  const join = within(screen.getByRole("figure", { name: "on paths" })).getByRole("button", { name: "Join each run's points" });
  expect(join.getAttribute("aria-pressed")).toBe("true");
  expect(within(screen.getByRole("figure", { name: "points" })).getByRole("button", { name: "Join in order" }).getAttribute("aria-pressed")).toBe("false");
});

test("a grid over two settings: its rows and columns named by them, flat or as a surface", async () => {
  const cells = { rows: 2, columns: 2, values: [1, 2, null, 4], low: 1, high: 4, row_axis: "lr", column_axis: "depth", row_labels: ["0.1", "0.5"], column_labels: ["1", "2"] };
  const scene = gridScene(cells, look);
  expect([scene.axes.y.name, scene.axes.y.labels, scene.axes.x.name, scene.axes.x.labels]).toEqual(["lr", ["0.1", "0.5"], "depth", ["1", "2"]]);
  const lr = { name: "lr", of: "setting", ordered: true, values: [0.1, 0.5], treatment: "kept", held: null };
  const depth = { name: "depth", of: "setting", ordered: true, values: [1, 2], treatment: "kept", held: null };
  const point = (at: [number, number], value: number) => ({ at, place: null, measures: [statistic(value)] });
  const overTwo: AnalysisChart = { ...CHART, measures: [measure("acc")], keep: ["lr", "depth"], coordinates: [lr, depth],
    notes: ["each cell averages over wd"], ranges: [[1, 4]],
    series: [{ name: "acc", settings: {}, histogram: null, points: [point([0.1, 1], 1), point([0.1, 2], 2), point([0.5, 2], 4)] }] };
  shown(<ChartFigure chart={overTwo} form="grid" slots={{ x: { coordinate: "depth" }, y: { coordinate: "lr" }, colour: { measure: 0 } }}
    label="acc over lr and depth" />);
  const figure = screen.getByRole("figure", { name: "acc over lr and depth" });
  expect(await within(figure).findByRole("img", { name: "acc over lr and depth: colours" })).toBeTruthy();
  expect(within(figure).getByText("each cell averages over wd")).toBeTruthy();
  expect(within(figure).getByRole("radio", { name: "Surface" })).toBeTruthy();
});

test("a strip: a dot per value in its row, the rows named down", () => {
  const strip = stripScene({ rows: ["lr=0.1", "lr=0.5"], dots: [{ row: 0, value: 2 }, { row: 1, value: 3 }, { row: 1, value: 4 }] }, look, "acc (mean)");
  expect([strip.axes.x.name, strip.axes.y.scale, strip.axes.y.labels, strip.axes.y.reversed]).toEqual(["acc (mean)", "category", ["lr=0.1", "lr=0.5"], true]);
  expect((strip.parts[0] as SceneDots).points).toEqual([[2, 0], [3, 1], [4, 1]]);
  expect(histogramScene({ edges: [0, 1], counts: [2], nonfinite: 0 }, look, "acc (mean)").axes.x.name).toBe("acc (mean)");
});

test("figures inside a FigureHeight are drawn that tall; outside, each as tall as its own", () => {
  const strip = { rows: ["a", "b"], dots: [{ row: 0, value: 1 }, { row: 1, value: 2 }] };
  const { container } = shown(<><div data-testid="own"><StripFigure strip={strip} label="own" valueName="acc" /></div>
    <div data-testid="set"><FigureHeight height={520}><StripFigure strip={strip} label="set" valueName="acc" /></FigureHeight></div></>);
  const [own, set] = ["own", "set"].map((id) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!);
  expect([drawnHeightIn(own!), drawnHeightIn(set!)]).toEqual([120 + 22 * 2, 520]);
  expect(drawnHeightIn(document.createElement("div"))).toBeNull();                            // no figure inside
});

test("a line point read alone, nearest the pointer, with what it averages; clicked, it is told as its line and place", async () => {
  const clicked: [string, number][] = [];
  const { drawings } = shown(<AcrossFigure across={ACROSS} label="acc across lr" onPoint={(line, x) => clicked.push([line.name, x])} />);
  const figure = screen.getByRole("figure", { name: "acc across lr" });
  const alone = await within(figure).findByRole("button", { name: /^Read the nearest point alone/ });
  const drawing = drawings[0]!;
  const readOut = () => within(figure).queryByRole("status", { name: "acc across lr: read-out" })?.textContent ?? null;
  act(() => drawing.point({ left: 10, top: 20, x: 0.1, y: 0.6 }));
  expect(readOut()).toContain("momentum=0.9");                                                 // every line where the pointer is
  fireEvent.click(alone);
  expect(alone.getAttribute("aria-pressed")).toBe("true");
  act(() => drawing.point({ left: 10, top: 20, x: 0.1, y: 0.6 }));
  expect(readOut()).toContain("momentum=0");
  expect(readOut()).not.toContain("momentum=0.9");                                             // the nearest alone
  expect(readOut()).toContain("the mean of 2 runs, ± 0.1");
  fireEvent.click(within(figure).getByRole("status", { name: "acc across lr: read-out" }));     // a click where the pointer is
  expect(clicked).toEqual([["momentum=0", 0.1]]);
  act(() => drawing.point({ left: 10, top: 20, x: 0.3, y: 0.1 }));                             // near no point
  expect(readOut()).toBeNull();
});

const statistic = (mean: number | null, analyses = 1) => ({ analyses, mean, deviation: analyses > 1 ? 0.1 : null, low: mean, high: mean });
const measure = (quantity: string) => ({ quantity, field: "mean", entry: null, change: null, distance: "l2", name: quantity });
const PLACE = { name: "place along training", of: "place", ordered: true, values: [2, 4], treatment: "kept", held: null };
/** Two runs (lr 1 and 2) analysed at iterations 2 and 4: acc and loss at each. */
const CHART: AnalysisChart = {
  measures: [measure("acc"), measure("loss")], keep: ["place along training"], coordinates: [PLACE, { name: "lr", of: "setting", ordered: true, values: [1, 2], treatment: "series", held: null }],
  series: [
    { name: "lr=1", settings: { lr: 1 }, histogram: null, points: [
      { at: [2], place: 2, measures: [statistic(0.5, 2), statistic(3)] }, { at: [4], place: 4, measures: [statistic(0.7, 2), statistic(2)] }] },
    { name: "lr=2", settings: { lr: 2 }, histogram: null, points: [{ at: [4], place: 4, measures: [statistic(0.6), statistic(null)] }] },
  ],
  ranges: [[0.5, 0.7], [2, 3]], bins: null, along: "iteration", repeats: "newest", notes: ["a note"],
};

/** The last scene `fake` was given, once the figure `name` is drawn. */
async function drawnScene(fake: ReturnType<typeof fakeRenderers>, name: string, control = "Zoom in") {
  await within(screen.getByRole("figure", { name })).findByRole("button", { name: control });
  return fake.drawings.at(-1)!.scenes.at(-1)!;
}

test("a chart's measure against a coordinate across is a line per series, its spread a band; turned, the same points as paths", async () => {
  const fake = fakeRenderers();
  shown(<ChartFigure chart={CHART} form="lines" slots={{ x: { coordinate: "place along training" }, y: { measure: 0 } }} label="acc" drawnAs="lines" />, fake);
  const lines = await drawnScene(fake, "acc");
  expect([lines.axes.x.name, lines.axes.y.name]).toEqual(["iteration", "acc"]);
  expect(lines.parts.filter((part) => part.kind === "line").map((part) => [part.name, (part as SceneLine).points])).toEqual([["lr=1", [[2, 0.5], [4, 0.7]]], ["lr=2", [[4, 0.6]]]]);
  expect(lines.parts.some((part) => part.kind === "band")).toBe(true);                         // two analyses averaged at a point: their spread
  cleanup();
  shown(<ChartFigure chart={CHART} form="lines" slots={{ x: { measure: 0 }, y: { coordinate: "place along training" } }} label="turned" />, fake);
  const turned = await drawnScene(fake, "turned");
  expect([turned.axes.x.name, turned.axes.y.name]).toEqual(["acc", "iteration"]);
  expect((turned.parts as SceneDots[]).map((part) => [part.name, part.points, part.joined])).toEqual([["lr=1", [[0.5, 2], [0.7, 4]], true], ["lr=2", [[0.6, 4]], true]]);
});

test("a coordinate only told apart is drawn at its places, named; a lone value across is centred, not at an edge", async () => {
  const fake = fakeRenderers();
  const optimiser = { name: "optimiser", of: "setting", ordered: false, values: ["adam", "sgd"], treatment: "kept", held: null };
  const byName: AnalysisChart = { ...CHART, keep: ["optimiser"], coordinates: [optimiser], series: [{ name: "all", settings: {}, histogram: null,
    points: [{ at: ["sgd"], place: null, measures: [statistic(0.4), statistic(1)] }, { at: ["adam"], place: null, measures: [statistic(0.6), statistic(1)] }] }] };
  shown(<ChartFigure chart={byName} form="categories" slots={{ x: { coordinate: "optimiser" }, y: { measure: 0 } }} label="by optimiser" drawnAs="lines" />, fake);
  const categories = await drawnScene(fake, "by optimiser");
  expect([categories.axes.x.scale, categories.axes.x.labels]).toEqual(["category", ["adam", "sgd"]]);
  expect((categories.parts.find((part) => part.kind === "line") as SceneLine).points).toEqual([[0, 0.6], [1, 0.4]]);
  cleanup();
  const once: AnalysisChart = { ...CHART, series: [{ ...CHART.series[1]! }] };
  shown(<ChartFigure chart={once} form="lines" slots={{ x: { coordinate: "place along training" }, y: { measure: 0 } }} label="once" drawnAs="lines" />, fake);
  const lone = await drawnScene(fake, "once");
  expect([lone.axes.x.min, lone.axes.x.max]).toEqual([2, 6]);
});

test("measures against each other are points, a path per series along training; coloured by a measure on a scale, in 3-D with a third", async () => {
  const fake = fakeRenderers();
  shown(<ChartFigure chart={CHART} form="against" slots={{ x: { measure: 0 }, y: { measure: 1 }, colour: { coordinate: "place along training" } }} label="acc and loss" />, fake);
  const flat = await drawnScene(fake, "acc and loss");
  expect(within(screen.getByRole("figure", { name: "acc and loss" })).getByText("coloured by iteration")).toBeTruthy();
  // One scale of colour; each point still on its series' path. lr=2 has no loss: no point.
  expect((flat.parts as SceneDots[]).map((part) => [part.points, part.shades, part.paths, part.joined])).toEqual([[[[0.5, 3], [0.7, 2]], [2, 4], ["lr=1", "lr=1"], true]]);
  cleanup();
  shown(<ChartFigure chart={CHART} form="path" slots={{ x: { coordinate: "place along training" }, y: { measure: 0 }, z: { measure: 1 } }} label="path" />, fake);
  const solid = await drawnScene(fake, "path", "Taller");
  expect([solid.axes.z?.name, (solid.parts[0] as SceneDots).points]).toEqual(["loss", [[2, 0.5, 3], [4, 0.7, 2]]]);
});

test("a grid of a measure over two coordinates is one per series on the chart's one range; past twelve, one at a time", async () => {
  const fake = fakeRenderers();
  const wd = { name: "wd", of: "setting", ordered: true, values: [0, 1], treatment: "kept", held: null };
  const point = (place: number, decay: number, value: number) => ({ at: [place, decay], place, measures: [statistic(value)] });
  const series = (name: string) => ({ name, settings: {}, histogram: null, points: [point(2, 0, 1), point(4, 1, 4)] });
  const grid: AnalysisChart = { ...CHART, measures: [measure("acc")], keep: ["place along training", "wd"], coordinates: [PLACE, wd],
    series: [series("a"), series("b")], ranges: [[0, 9]] };
  shown(<ChartFigure chart={grid} form="grid" slots={{ x: { coordinate: "place along training" }, y: { coordinate: "wd" }, colour: { measure: 0 } }} label="acc" />, fake);
  await drawnScene(fake, "acc: a");
  expect(screen.getByRole("figure", { name: "acc: b" })).toBeTruthy();
  const cells = fake.drawings.at(-1)!.scenes.at(-1)!.parts[0] as SceneGrid;
  expect([cells.rows, cells.columns, cells.values, cells.low, cells.high]).toEqual([2, 2, [1, null, null, 4], 0, 9]);
  cleanup();
  const many = { ...grid, series: Array.from({ length: 13 }, (_, index) => series(`s${index}`)) };
  shown(<ChartFigure chart={many} form="grid" slots={{ x: { coordinate: "place along training" }, y: { coordinate: "wd" }, colour: { measure: 0 } }} label="many" />, fake);
  expect(screen.getAllByRole("figure").map((each) => each.getAttribute("aria-label"))).toEqual(["many: s0"]);
  expect(screen.getByRole("combobox", { name: "many: the series shown" })).toBeTruthy();
});

test("a measure alone is its spread: a dot per analysis in its series' row, or each series' counts in the chart's bins", async () => {
  const fake = fakeRenderers();
  shown(<ChartFigure chart={CHART} form="spread" slots={{ x: { measure: 0 } }} label="spread" />, fake);
  const strip = await drawnScene(fake, "spread");
  expect([(strip.parts[0] as SceneDots).points, strip.axes.y.labels]).toEqual([[[0.5, 0], [0.7, 0], [0.6, 1]], ["lr=1", "lr=2"]]);
  cleanup();
  const counted: AnalysisChart = { ...CHART, bins: 2, series: CHART.series.map((each, index) => ({ ...each, histogram: { edges: [0, 0.5, 1], counts: [index, 2], nonfinite: 0 } })) };
  shown(<ChartFigure chart={counted} form="spread" slots={{ x: { measure: 0 } }} label="counted" />, fake);
  const bars = await drawnScene(fake, "counted");
  expect([bars.legend.map((entry) => entry.name), bars.axes.x.name]).toEqual([["lr=1", "lr=2"], "acc"]);
  cleanup();
  shown(<ChartFigure chart={{ ...CHART, series: [] }} form="spread" slots={{ x: { measure: 0 } }} label="none" />, fake);
  expect(screen.getByRole("figure", { name: "none" }).textContent).toBe("no analysis has a value of it");
});

test("where a curve's values are not finite it is broken, marked and read out as such, and its axis reaches them", () => {
  const nan = (start: number, nonfinite: number) => bucket(start, {
    count: 0, nonfinite, mean: null, low: null, low_iteration: null, high: null, high_iteration: null, first_value: null, last_value: null,
  });
  const curves: Curves = { ...CURVES, bucket_width: 10, bands: [], lines: [{
    session_id: "run", group: null, values: 30, nonfinite: 23, removed: [],
    buckets: [bucket(1), bucket(11, { count: 7, nonfinite: 3 }), bucket(21), nan(31, 10), nan(41, 10), bucket(51)],
  }] };
  const scene = curvesScene(curves, look);
  const line = byId(scene)["line:run"] as SceneLine;
  expect(line.points.find(([x]) => x === 31)).toEqual([31, null]);                 // not joined across them
  expect(byId(scene)["line:run:not-finite"]).toMatchObject({ kind: "spans", legend: "line:run", spans: [
    { first: 11, last: 20, count: 3, none: false },                                 // some of a bucket
    { first: 31, last: 50, count: 20, none: true },                                 // buckets of none in a row: one stretch
  ] });

  const gone = curvesScene({ ...curves, lines: [{ ...curves.lines[0]!, buckets: [bucket(1), nan(11, 10), nan(21, 10)] }] }, look);
  expect(xExtent(gone)).toEqual([1, 30]);                                            // to the last iteration recorded
  const inside = readOutAt(gone, 25, 0)!;
  expect(inside.heading).toBe("iteration 11–30");
  expect(inside.rows).toEqual([{ colour: figureTheme("light").notFinite, value: "20 not finite", name: "run, iterations 11–30" }]);
  // A hidden line's marks go with it.
  expect(withoutHidden(gone, new Set(["line:run"])).parts).toEqual([]);
});

test("curves: the y axis is named by the quantity drawn, as the x axis by the iteration", () => {
  const scene = curvesScene({ ...CURVES, quantity: "KL" }, look);
  expect([scene.axes.x.name, scene.axes.y.name]).toEqual(["iteration", "KL"]);
});

test("curves named alike by the reader stay apart: each line and each group its own", () => {
  const named = withGroupNames(CURVES, () => "A2", () => "A2 run");
  const scene = curvesScene(named, look);
  const ids = scene.parts.map((part) => part.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(new Set(named.lines.map((line) => line.session_id)).size).toBe(CURVES.lines.length);
  expect(new Set(named.bands.map((band) => band.group)).size).toBe(CURVES.bands.length);
});

test("a seed group of one run is that run: one line of its own, no mean of one beside it", () => {
  const alone: Curves = {
    ...CURVES, lines: CURVES.lines.filter((line) => line.session_id === "a/s1"),
    bands: [{ ...CURVES.bands[0]!, members: 1 }],
  };
  const scene = curvesScene(alone, look);
  expect(scene.parts.map((part) => part.id)).toEqual(["line:a/s1"]);
  expect(scene.legend.map((entry) => entry.name)).toEqual(["a/s1"]);
  const [run] = scene.parts as SceneLine[];
  expect([run!.colour, run!.width]).toEqual([seriesColor(0, "light"), 2]);                 // drawn as a run of its own is
});

test("curves' seed groups can be named as the reader knows their runs: its band, mean and members alike", () => {
  const named = withGroupNames(CURVES, (group) => `A2 ${group}`);
  const scene = curvesScene(named, look);
  expect(scene.legend.map((entry) => entry.name)).toContain("A2 G1 mean");
  expect(named.lines.filter((line) => line.group !== null).every((line) => line.group!.startsWith("A2 "))).toBe(true);
});
