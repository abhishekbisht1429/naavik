import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { fakeBridge, json } from "../../api/testing";
import { routeTree } from "../../app/router";

afterEach(cleanup);

const [SOURCE, EVAL, FILE, PLACE] = ["train-1", "eval-1", "configs/probe.yaml", "place along training"];
const NONE = { items: [], next_cursor: null, unreachable_hosts: [], warnings: [] };
type Quantity = Model<"AnalysisQuantityView">;
type Measure = Model<"ChartMeasureView">;
type Body = { measures: Measure[]; keep: string[]; held?: Record<string, unknown>; checkpoints: { experiment: string; iteration: number }[] };

const quantity = (name: string, more: Partial<Quantity> = {}): Quantity => ({
  name, kind: "scalar", axis: null, entries: [], role: "sample", fields: ["mean"], weight: null, weighs: [], analyses: 2, axes: [], combine: "mean",
  combine_source: "config", combines: ["mean", "sum", "last", "concat"], sample_axis: null, batches: 3, session_file: FILE, ...more,
});
const dict = (name: string, entries: string[], more: Partial<Quantity> = {}) =>
  quantity(name, { kind: "family", axis: "metric", entries, axes: [{ name: "metric", labels: entries }], ...more });
const LABELS = { layer: ["l0", "l1"], unit: ["u0", "u1", "u2"] };
const tensor = (name: string, axes: (keyof typeof LABELS)[]) =>
  quantity(name, { kind: "tensor", axis: axes.join(" × "), axes: axes.map((axis) => ({ name: axis, labels: LABELS[axis] })) });

/** Each value at iterations 2 and 4. */
const VALUES: Record<string, [number, number]> = {
  "geometry/baseline/count": [240, 253], "geometry/baseline/iou": [0.5, 0.6], loss: [2, 1], norm: [3, 4], activity: [5, 6],
};

/** A launch's page whose analyses recorded `quantities` of one run at `iterations`; the charts asked for. */
function show(quantities: Quantity[], iterations = [2, 4]) {
  const asked: Body[] = [];
  const bridge = fakeBridge(({ pathname, searchParams }, how) => {
    if (pathname === "/api/v1/meta") return json({ naavik_version: "0.9", api_version: 1, repository: "/work/repo" });
    if (pathname === "/api/v1/missions") {
      return json(searchParams.get("active") === "true" ? NONE : { ...NONE, items: [{ mission: EVAL, created: null, one_session_file: FILE, kind: "analysis" }] });
    }
    if (pathname === `/api/v1/missions/${EVAL}`) {
      return json({ warnings: [], host: { transport: "ssh", name: "cluster" }, problem: null, experiments: [], steps: [], kind: "analysis", analysed: {},
        mission: { mission: EVAL, created: null, host: null, launched_with_host: "cluster", description: "", experiment_count: 0, status: "submitted", state: "completed",
          active: false, error: null, origin: "local", attempts: [], source_missions: [SOURCE], one_session_file: FILE } });
    }
    if (pathname === "/api/v1/presentation/analysis/quantities") {
      return json({ analysis: FILE, launches: [EVAL], notes: [], quantities, settings: [],
        runs: [{ launch: SOURCE, experiment: "run", settings: {}, checkpoints: iterations, analysed_with: [{ settings: {}, checkpoints: iterations }], total_iterations: null }] });
    }
    if (pathname === "/api/v1/presentation/analysis/chart-fields") return json({ fields: [] });
    if (pathname === "/api/v1/presentation/chart-check") {
      const { placed } = how!.body as { placed: Record<string, Model<"ChartPick"> | undefined> };
      const picks = ["x", "y", "z", "colour"].flatMap((slot) => (placed[slot] ? [placed[slot]!] : []));
      const measures = picks.flatMap(({ measure }) => (measure ? [{ quantity: measure.quantity, field: null, entry: measure.entry ?? null, change: null, distance: "l2", name: measure.quantity }] : []));
      const keep = picks.flatMap(({ coordinate }) => (coordinate ? [coordinate] : []));
      return json({ complete: true, form: keep.length === 2 ? "grid" : "lines", measures, keep, reason: null, offers: [] });
    }
    if (pathname === "/api/v1/presentation/analysis/chart") {
      const body = how!.body as Body;
      asked.push(body);
      const [measure] = body.measures;
      const recorded = quantities.find((each) => each.name === measure!.quantity)!;
      const places = body.checkpoints.map((each) => each.iteration).sort((a, b) => a - b);
      const at = body.keep.includes(PLACE) ? places : [Number(body.held?.[PLACE] ?? places.at(-1))];
      const others = body.keep.filter((name) => name !== PLACE);
      const cells = others.reduce<unknown[][]>((all, name) => all.flatMap((done) => LABELS[name as keyof typeof LABELS].map((label) => [...done, label])), [[]]);
      const entries = recorded.kind === "family" ? (measure!.entry ? [measure!.entry] : recorded.entries) : [null];
      return json({
        measures: [measure], keep: body.keep, bins: null, along: "iteration", repeats: "newest", notes: [], ranges: [[0, 300]],
        coordinates: [{ name: PLACE, of: "place", ordered: true, values: places, treatment: body.keep.includes(PLACE) ? "kept" : "held", held: body.keep.includes(PLACE) ? null : at[0] },
          ...others.map((name) => ({ name, of: "entries", ordered: false, values: LABELS[name as keyof typeof LABELS], treatment: "kept", held: null }))],
        series: entries.map((entry) => ({ name: entry ?? "run", settings: entry && !measure!.entry ? { metric: entry } : {}, histogram: null,
          points: at.flatMap((iteration) => cells.map((cell) => {
            const value = VALUES[entry ? `${recorded.name}/${entry}` : recorded.name]?.[iteration === 2 ? 0 : 1] ?? null;
            return { at: body.keep.includes(PLACE) ? [iteration, ...cell] : cell, place: null, measures: [{ analyses: 1, mean: value, deviation: null, low: value, high: value }] };
          })) })),
      });
    }
    if (pathname === "/api/v1/presentation/analysis/values") {
      const [name, entry] = [searchParams.get("quantity")!, searchParams.get("entry")];
      return json({ quantity: name, field: "mean", role: "sample", repeats: "newest", axis: null, notes: [], along: "iteration",
        cells: (how!.body as Body).checkpoints.map(({ iteration }) => ({ analysis: FILE, settings: {}, launch: SOURCE, experiment: "run", checkpoint: iteration, at: iteration,
          entry, session_id: "s", repeats: 1, value: VALUES[entry ? `${name}/${entry}` : name]![iteration === 2 ? 0 : 1], samples: 3, nonfinite: 0, missing_weight: 0,
          mean: null, deviation: null, low: null, high: null, file: FILE, analysis_launch: EVAL, analysis_experiment: "e", others: [] })) });
    }
    return undefined;
  });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [`/launches/${EVAL}`] }) });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return asked;
}

/** The tree, once the page has read its launch, its analyses and what they measured, one after another. */
const tree = async () => within(await screen.findByRole("tree", { name: "Recorded values" }, { timeout: 5_000 }));
const under = (name: string) => screen.getByRole("group", { name: `${name}: its values` });
/** The rows of text under a leaf (its dots' own titles left out). */
const rowsUnder = (name: string) => [...under(name).querySelectorAll("text")].map((each) => each.textContent);
const GEOMETRY = dict("geometry/baseline", ["count", "iou"]);

test("a dict is a tree of its entries by name, each with its own value at the one checkpoint; none is drawn as a grid", async () => {
  const asked = show([GEOMETRY], [4]);
  const names = await tree();
  expect(names.getAllByRole("treeitem").map((each) => [each.getAttribute("aria-label"), each.getAttribute("aria-level")])).toEqual([
    [EVAL, "1"], ["geometry", "2"], ["geometry/baseline", "3"], ["geometry/baseline/count", "4"], ["geometry/baseline/iou", "4"]]);
  await waitFor(() => expect(rowsUnder("geometry/baseline/count")).toEqual(["253", "4", "mean"]));
  expect(rowsUnder("geometry/baseline/iou")).toEqual(["0.6", "4", "mean"]);
  expect(asked).toHaveLength(1);                                                            // the dict's entries together
  expect(screen.queryByRole("region", { name: /^Overview: / })).toBeNull();
  expect(screen.queryByRole("figure")).toBeNull();
  fireEvent.click(names.getByRole("treeitem", { name: "geometry" }));                       // closed: it stands for them
  expect(names.queryByRole("treeitem", { name: "geometry/baseline/iou" })).toBeNull();
  expect(rowsUnder("geometry")[0]).toBe("2 values");
});

test("at several checkpoints a leaf is a line on its own scale, its highest and lowest under it", async () => {
  show([GEOMETRY]);
  await tree();
  await waitFor(() => expect(rowsUnder("geometry/baseline/count")).toEqual(["253", "240", "2–4", "mean"]));
  expect(rowsUnder("geometry/baseline/iou")).toEqual(["0.6", "0.5", "2–4", "mean"]);
  expect([...under("geometry/baseline/iou").querySelectorAll("title")].map((each) => each.textContent)).toEqual([
    "geometry/baseline/iou at 2: 0.5", "geometry/baseline/iou at 4: 0.6"]);
  const heights = (name: string) => [...under(name).querySelectorAll("circle")].map((each) => each.getAttribute("cy"));
  expect(heights("geometry/baseline/count")).toEqual(heights("geometry/baseline/iou"));     // 13 and 0.1 fill the same height
});

test("a leaf clicked is charted across the checkpoints; several stay open; clicked again it goes", async () => {
  show([GEOMETRY]);
  const names = await tree();
  const leaf = (name: string) => names.getByRole("treeitem", { name });
  fireEvent.click(leaf("geometry/baseline/iou"));
  const iou = await screen.findByRole("region", { name: "Overview: geometry/baseline[iou] vs iteration" });
  expect(await within(iou).findByRole("figure", { name: "geometry/baseline[iou] vs iteration" })).toBeTruthy();
  expect(within(iou).getByRole("combobox", { name: "geometry/baseline: combine over batches" })).toBeTruthy();
  fireEvent.click(leaf("geometry/baseline/count"));
  await screen.findByRole("region", { name: "Overview: geometry/baseline[count] vs iteration" });
  expect([leaf("geometry/baseline/iou"), leaf("geometry/baseline/count")].map((each) => each.getAttribute("aria-selected"))).toEqual(["true", "true"]);
  fireEvent.click(leaf("geometry/baseline/iou"));
  expect(screen.queryByRole("region", { name: "Overview: geometry/baseline[iou] vs iteration" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Remove geometry/baseline[count] vs iteration" }));
  expect(leaf("geometry/baseline/count").getAttribute("aria-selected")).toBe("false");
});

test("a value with no combine says so on the tree, is not asked for, and its chart offers the control", async () => {
  const asked = show([dict("geometry/baseline", ["count", "iou"], { combine: null, combine_source: null }), quantity("loss")]);
  const names = await tree();
  await waitFor(() => expect(rowsUnder("loss")[0]).toBe("2"));
  expect(rowsUnder("geometry/baseline/iou")).toEqual(["no combine", "", "", "none"]);
  expect(asked.some((body) => body.measures[0]!.quantity === "geometry/baseline")).toBe(false);
  fireEvent.click(names.getByRole("treeitem", { name: "geometry/baseline/iou" }));
  const chart = await screen.findByRole("region", { name: "Overview: geometry/baseline[iou] vs iteration" });
  expect(await within(chart).findByText("geometry/baseline has no combine; a chart across checkpoints needs one value per run")).toBeTruthy();
  expect(within(chart).getByRole("combobox", { name: "geometry/baseline: combine over batches" })).toBeTruthy();
});

test("one checkpoint: a number opens as its table, a tensor of one axis as its values along it", async () => {
  const asked = show([quantity("loss"), tensor("norm", ["layer"])], [4]);
  const names = await tree();
  const loss = await screen.findByRole("region", { name: "Overview: loss vs iteration" });
  expect(await within(loss).findByRole("table", { name: "loss: table" })).toBeTruthy();
  expect(rowsUnder("norm")[0]).toBe("layer");
  fireEvent.click(names.getByRole("treeitem", { name: "norm" }));
  expect(await screen.findByRole("figure", { name: "norm vs layer" })).toBeTruthy();
  expect(asked.at(-1)!.keep).toEqual(["layer"]);
});

test("a tensor of two axes opens as those axes at one checkpoint, the last at first; one no longer selected is not held", async () => {
  const asked = show([tensor("activity", ["layer", "unit"])]);
  const chart = await screen.findByRole("region", { name: "Overview: activity vs unit × layer" });
  await within(chart).findByRole("figure", { name: "activity vs unit × layer" });
  expect([asked.at(-1)!.keep, asked.at(-1)!.held]).toEqual([["unit", "layer"], {}]);
  const box = within(chart).getByRole("combobox", { name: "iteration" }) as HTMLInputElement;
  expect(box.value).toBe("= 4");
  fireEvent.click(box);
  fireEvent.click(await screen.findByRole("option", { name: "= 2", hidden: true }));
  await waitFor(() => expect(asked.at(-1)!.held).toEqual({ [PLACE]: 2 }));
  fireEvent.click(screen.getByRole("checkbox", { name: /^(Des|S)elect .*at 2$/ }));
  await waitFor(() => expect([asked.at(-1)!.checkpoints.map((each) => each.iteration), asked.at(-1)!.held]).toEqual([[4], {}]));
});

test("tables recorded are named, with where they are shown", async () => {
  show([quantity("loss"), quantity("worst cases", { kind: "table", combine: null })]);
  await tree();
  expect(screen.getByText("Tables recorded, shown on each analysis's own page: worst cases")).toBeTruthy();
});

test("a column is only as wide as what it holds: a long name beside a short one does not widen it", async () => {
  const long = "recall at iou 0.75";
  show([dict("geometry", ["iou", "dice", long])], [4]);
  await tree();
  const middle = (name: string) => Number(screen.getByRole("treeitem", { name: `geometry/${name}` }).querySelector("text")!.getAttribute("x"));
  const [iou, dice, recall] = [middle("iou"), middle("dice"), middle(long)];
  expect(dice - iou).toBeLessThan((recall - dice) * 0.7);
  expect(iou).toBeLessThan(40);
});
