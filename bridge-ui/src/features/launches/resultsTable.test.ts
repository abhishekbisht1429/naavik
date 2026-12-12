import { expect, test } from "vitest";

import type { AnalysedRun, AnalysisCell, AnalysisSetting, AnalysisValues } from "../../api/analysis";
import type { Across } from "../../api/presentation";
import { checkpointAxis } from "./experimentTree";
import { analysesTree } from "./analysedTree";
import { analysisOfLine, type Arranged, arrangedLines, layableSettings, placeText, resultsTable, runAnalyses, runName, settingLabels, shownBy, stripOf, tableLines } from "./resultsTable";

const LR = "optimizer:optimizer.kwargs.lr";
const SEED = "session_config.rng_seed";
const SETTINGS: AnalysisSetting[] = [
  { name: SEED, of: "training", values: [1, 2], seed: true },
  { name: LR, of: "training", values: [0.1, 0.5], seed: false },
  { name: "probe.depth", of: "analysis", values: [1, 2], seed: false },
];
const RUNS: AnalysedRun[] = [[0.5, 1], [0.1, 2], [0.1, 1], [0.5, 2]].map(([lr, seed], index) => ({
  launch: "train-1", experiment: `cpu/sweep/00${index}`, settings: { [LR]: lr, [SEED]: seed }, checkpoints: [10, 20], total_iterations: null,
  analysed_with: [{ settings: { "probe.depth": 1 }, checkpoints: [10, 20] }, ...(index === 2 ? [{ settings: { "probe.depth": 2 }, checkpoints: [10] }] : [])],
}));
const ANALYSES = runAnalyses(RUNS, SETTINGS);

function cell(run: number, checkpoint: number, value: number | null, more: Partial<AnalysisCell> = {}): AnalysisCell {
  return {
    analysis: "depth=1", settings: { "probe.depth": 1 }, launch: "train-1", experiment: `cpu/sweep/00${run}`, checkpoint, entry: null,
    session_id: `eval/probe/${run}${checkpoint}`, repeats: 1, value, samples: 4, nonfinite: 0, missing_weight: 0, mean: value, deviation: null,
    low: value, high: value, file: "probe.yaml", analysis_launch: "probe-1", analysis_experiment: `eval/probe/${run}${checkpoint}`, others: [], at: checkpoint, ...more,
  };
}

/** The run analyses of `pick`; every run analysed with depth 1. */
const only = (pick: (each: (typeof ANALYSES)[number]) => boolean) => new Set(ANALYSES.filter(pick).map((each) => each.key));
const DEPTH_1 = only((each) => each.analysis["probe.depth"] === 1);

const VALUES: AnalysisValues = {
  quantity: "acc", field: "mean", role: "sample", repeats: "newest", axis: null, notes: [], along: "iteration",
  cells: [cell(0, 10, 0.4), cell(0, 20, 0.9), cell(1, 10, 0.6), cell(2, 20, 0.7), cell(3, 10, 0.6), cell(3, 30, 0.8),
    cell(2, 10, 0.1, { analysis: "depth=2", settings: { "probe.depth": 2 } })],
};

test("settings are labelled by the last part of their name, more where two would read the same; a seed is a seed", () => {
  expect([...settingLabels(SETTINGS).values()]).toEqual(["seed", "lr", "depth"]);
  const clash = settingLabels([{ name: "model.encoder.dim", of: "training", values: [], seed: false }, { name: "model.decoder.dim", of: "training", values: [], seed: false }]);
  expect([...clash.values()]).toEqual(["encoder.dim", "decoder.dim"]);
  expect(runName({ [LR]: 0.1, [SEED]: 2 }, SETTINGS.slice(0, 2).reverse(), settingLabels(SETTINGS))).toBe("lr=0.1 · seed 2");
  expect(runName({}, [], new Map())).toBe("the run");
});

test("each run with each combination of the analysis's own settings it was analysed with: a leaf of the page's tree", () => {
  expect(ANALYSES.map((each) => each.key)).toEqual(["cpu/sweep/000 · depth=1", "cpu/sweep/001 · depth=1", "cpu/sweep/002 · depth=1",
    "cpu/sweep/002 · depth=2", "cpu/sweep/003 · depth=1"]);
  expect(ANALYSES[3]!.settings).toEqual({ "probe.depth": 2, [LR]: 0.1, [SEED]: 1 });
  // Without what each run was analysed with (an older bridge): the run alone.
  expect(runAnalyses([{ ...RUNS[0]!, analysed_with: [] }], SETTINGS).map((each) => [each.key, each.checkpoints])).toEqual([["cpu/sweep/000", [10, 20]]]);
});

test("a line is shown when its settings are those of a run analysis shown; a seed group when any of its seeds is", () => {
  const isShown = shownBy(ANALYSES, only((each) => each.key === "cpu/sweep/002 · depth=1"));
  expect(isShown({ "probe.depth": 1, [LR]: 0.1, [SEED]: 1 })).toBe(true);
  expect(isShown({ "probe.depth": 2, [LR]: 0.1, [SEED]: 1 })).toBe(false);
  expect(isShown({ "probe.depth": 1, [LR]: 0.1, [SEED]: 2 })).toBe(false);
  expect(isShown({ "probe.depth": 1, [LR]: 0.1 })).toBe(true);                               // a seed group
  expect(isShown({ "probe.depth": 1, [LR]: 0.5 })).toBe(false);
});

test("the table: a row per run, a column per checkpoint, ordered by settings, ★ the best in each column", () => {
  const table = resultsTable(VALUES, { analyses: ANALYSES, shown: DEPTH_1, settings: SETTINGS, order: { settings: [LR, SEED] }, better: "higher" });
  expect(table.columns).toEqual([10, 20, 30]);
  expect(table.rows.map((row) => row.name)).toEqual(["lr=0.1 · seed 1", "lr=0.1 · seed 2", "lr=0.5 · seed 1", "lr=0.5 · seed 2"]);
  expect(table.rows.map((row) => row.cells.map((each) => each?.value ?? "—"))).toEqual([["—", 0.7, "—"], [0.6, "—", "—"], [0.4, 0.9, "—"], [0.6, "—", 0.8]]);
  expect(table.best.map((rows) => [...rows])).toEqual([[1, 3], [2], [3]]);                 // a tie: both
  const lower = resultsTable(VALUES, { analyses: ANALYSES, settings: SETTINGS, shown: only((each) => each.analysis["probe.depth"] === 1 && each.settings[LR] === 0.5), order: { settings: [] }, better: "lower" });
  expect([lower.rows.map((row) => row.analysis.run.experiment), lower.best.map((rows) => [...rows])]).toEqual([["cpu/sweep/000", "cpu/sweep/003"], [[0], [0], [1]]]);
  const depth2 = resultsTable(VALUES, { analyses: ANALYSES, shown: only((each) => each.analysis["probe.depth"] === 2), settings: SETTINGS, order: { settings: [] }, better: null });
  expect(depth2.rows.map((row) => row.cells.map((each) => each?.value))).toEqual([[0.1]]);   // only the points of that analysis
  // Both analyses of one run shown: two rows, named by the analysis's own setting too.
  const both = resultsTable(VALUES, { analyses: ANALYSES, shown: only((each) => each.run.experiment === "cpu/sweep/002"), settings: SETTINGS, order: { settings: ["probe.depth"] }, better: null });
  expect(both.rows.map((row) => [row.name, row.cells.map((each) => each?.value ?? "—")])).toEqual([
    ["depth=1 · lr=0.1 · seed 1", ["—", 0.7]], ["depth=2 · lr=0.1 · seed 1", [0.1, "—"]]]);
});

test("the table ordered by a column's values, those without one last", () => {
  const order = (ascending: boolean) => resultsTable(VALUES, { analyses: ANALYSES, shown: DEPTH_1, settings: SETTINGS, order: { column: 0, ascending }, better: null })
    .rows.map((row) => row.cells[0]?.value ?? null);
  expect(order(false)).toEqual([0.6, 0.6, 0.4, null]);
  expect(order(true)).toEqual([0.4, 0.6, 0.6, null]);
});

test("one entry of a quantity with an axis, and the table's rows as lines over training", () => {
  const entries: AnalysisValues = { ...VALUES, axis: "layer", cells: [cell(0, 10, 1, { entry: "fc1" }), cell(0, 10, 2, { entry: "fc2" }), cell(0, 20, null, { entry: "fc2" })] };
  const table = resultsTable(entries, { analyses: ANALYSES, shown: DEPTH_1, settings: SETTINGS, order: { settings: [] }, better: null, entry: "fc2" });
  expect(table.rows.map((row) => row.cells.map((each) => each?.value))).toEqual([[2, null]]);
  const lines = tableLines(table, entries);
  expect([lines.x, lines.lines[0]!.name, lines.lines[0]!.points.map((point) => [point.x, point.mean])]).toEqual(["training iteration", "lr=0.5 · seed 1", [[10, 2]]]);
});

test("lines from the core are kept, named and ordered as the table's rows", () => {
  const across: Across = { quantity: "acc", field: "mean", x: "source iteration", notes: [], lines: RUNS.map((run, index) => ({
    name: `long name ${index}`, settings: { "probe.depth": 1, ...run.settings }, points: [{ x: 10, sessions: 1, mean: index, deviation: null, low: index, high: index }],
  })) };
  const arranged = arrangedLines(across, SETTINGS, shownBy(ANALYSES, only((each) => each.settings[SEED] === 1 && each.analysis["probe.depth"] === 1)), [LR]);
  expect(arranged.lines.map((line) => line.name)).toEqual(["lr=0.1 · seed 1", "lr=0.5 · seed 1"]);
});

test("placed by share of training, the columns are where the cells stand, said as parts of training", () => {
  const share: AnalysisValues = { ...VALUES, along: "share", cells: VALUES.cells.map((each) => ({ ...each, at: each.checkpoint / 40 })) };
  const table = resultsTable(share, { analyses: ANALYSES, shown: DEPTH_1, settings: SETTINGS, order: { settings: [LR, SEED] }, better: null });
  expect(table.columns).toEqual([0.25, 0.5, 0.75]);
  expect(table.columns.map((at) => placeText(table.along, at))).toEqual(["25%", "50%", "75%"]);
  expect(tableLines(table, share).x).toBe("share of training");
  expect(placeText("iteration", 20)).toBe("20");
});

test("a run's length places its checkpoints on the tree at their share of training", () => {
  const runs = RUNS.map((run, index) => ({ ...run, total_iterations: index === 0 ? 40 : 20 }));
  const tree = analysesTree(runAnalyses(runs, SETTINGS), SETTINGS, "probe", "test").runs;
  const axis = checkpointAxis(tree, "share");
  const first = tree.runs[0]!;
  expect(first.checkpoints.map((checkpoint) => axis.x(first.run, checkpoint.iteration))).toEqual([0.25, 0.5]);
  expect(axis.unknownLength).toEqual([]);
});

test("a grid is laid out over the settings the analyses differ in, named as the core names them", () => {
  const settings: AnalysisSetting[] = [
    { name: LR, of: "training", values: [0.1, 0.5], seed: false },
    { name: SEED, of: "training", values: [1, 2], seed: true },
    { name: "probe.depth", of: "training", values: [1, 2], seed: false },
    { name: "probe.depth", of: "analysis", values: [1, 2], seed: false },
    { name: "probe.width", of: "analysis", values: [8], seed: false },
  ];
  expect(layableSettings(settings).map((each) => [each.name, each.label])).toEqual([
    ["probe.depth", "depth"], [LR, "lr"], ["training probe.depth", "training depth"]]);
});

test("a strip: a row per run shown, named and ordered as the table's, a dot per analysis with a value", () => {
  const arranged: Arranged = { analyses: ANALYSES, shown: DEPTH_1, settings: SETTINGS, order: { settings: [LR, SEED] }, better: null };
  const strip = stripOf(VALUES, arranged);
  expect(strip.rows).toEqual(resultsTable(VALUES, arranged).rows.map((row) => row.name));
  expect(strip.dots).toEqual([{ row: 0, value: 0.7 }, { row: 1, value: 0.6 }, { row: 2, value: 0.4 }, { row: 2, value: 0.9 }, { row: 3, value: 0.6 }, { row: 3, value: 0.8 }]);
});

test("a line's run analysis: the first shown whose settings it has; a seed group's, its first seed shown", () => {
  const of = (values: Record<string, unknown>, shown = DEPTH_1) => analysisOfLine(ANALYSES, shown, values)?.run.experiment ?? null;
  expect(of({ [LR]: 0.5, [SEED]: 2, "probe.depth": 1 })).toBe("cpu/sweep/003");
  expect(of({ [LR]: 0.1, "probe.depth": 1 })).toBe("cpu/sweep/001");                           // seeds averaged: the first shown
  expect(of({ [LR]: 0.1, "probe.depth": 2 })).toBe(null);                                      // depth 2 not shown
  expect(of({ [LR]: 0.1, "probe.depth": 2 }, only((each) => each.analysis["probe.depth"] === 2))).toBe("cpu/sweep/002");
});
