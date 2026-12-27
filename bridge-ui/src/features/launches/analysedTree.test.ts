import { expect, test } from "vitest";

import type { AnalysedRun, AnalysisSetting } from "../../api/analysis";
import type { Model } from "../../api/models";
import { analysesTree, checkpointsOf, listedTree, keptSelection, markOf, shownOf, type Standing, withStanding } from "./analysedTree";
import type { Listed } from "./checkpointSelection";
import { experimentTree, runsOfListing, type TreeNode } from "./experimentTree";
import { runAnalyses } from "./resultsTable";
import { withSettings } from "./listedForTests";

const LR = "optimizer:optimizer.kwargs.lr";
const SEED = "session_config.rng_seed";
const SETTINGS: AnalysisSetting[] = [
  { name: SEED, of: "training", values: [1, 2], seed: true },
  { name: LR, of: "training", values: [0.1, 0.5], seed: false },
  { name: "probe.depth", of: "analysis", values: [1, 2], seed: false },
];

/** The launch train-1 as its listing has it: lr 0.1 and 0.5, two seeds each, checkpoints at 100 and 200. */
const LISTED: Listed = {
  warnings: [], mission: "train-1", where: "here",
  experiments: [[0.1, 1], [0.1, 2], [0.5, 1], [0.5, 2]].map(([lr, seed], index) => withSettings({
    experiment: `cpu/sweep/00${index}`,
    variant: [{ address: { component: "optimizer", path: ["optimizer", "kwargs", "lr"] }, value: lr }, { address: { path: ["session_config", "rng_seed"] }, value: seed }],
    checkpoints: [100, 200].map((iteration) => ({ path: `/p/${index}/${iteration}`, iteration, total_iterations: 200, created_at: null })),
  })),
};

const run = (experiment: string, withs: [number, number[]][], launch = "train-1"): AnalysedRun => ({
  launch, experiment, settings: {}, checkpoints: [...new Set(withs.flatMap(([, at]) => at))], total_iterations: 200,
  analysed_with: withs.map(([depth, checkpoints]) => ({ settings: { "probe.depth": depth }, checkpoints })),
});
// 000 analysed with depth 1 and 2; 001 with depth 1, once at 300 (no longer listed); 002 and 003 not analysed.
const RUNS = [run("cpu/sweep/000", [[1, [100, 200]], [2, [100]]]), run("cpu/sweep/001", [[1, [200, 300]]])];

const labels = (node: TreeNode): unknown => (node.children.length ? [node.label, node.children.map(labels)] : node.label);

test("the launch's own tree, each run analysed split by the analysis's settings under its own; only analysed checkpoints selectable", () => {
  const made = listedTree(runsOfListing(LISTED), runAnalyses(RUNS, SETTINGS), SETTINGS);
  // The launch's levels (lr, then seed) as on its Analyse page; the analysis's setting last, for every run analysed
  // (001, analysed with depth 1 alone, shows it in that column too).
  expect(labels(experimentTree(made.runs))).toEqual(["train-1", [
    ["0.1", [["1", ["1", "2"]], ["2", ["1"]]]],
    ["0.5", ["1", "2"]],
  ]]);
  expect(made.runs.names.get("analysis\u0000probe.depth")).toBe("analysis: depth");
  expect(made.runs.keptAs).toBe("train-1");                                                    // kept as the Analyse page's
  expect(made.runs.runs.map((each) => each.run)).toEqual(
    ["cpu/sweep/000 · depth=1", "cpu/sweep/000 · depth=2", "cpu/sweep/001 · depth=1", "cpu/sweep/002", "cpu/sweep/003"]);
  expect(made.runs.runs[2]!.checkpoints.map((each) => each.iteration)).toEqual([100, 200, 300]);   // its analysis at 300 stays
  expect([...made.selectable].sort()).toEqual(["100@cpu/sweep/000 · depth=1", "100@cpu/sweep/000 · depth=2",
    "200@cpu/sweep/000 · depth=1", "200@cpu/sweep/001 · depth=1", "300@cpu/sweep/001 · depth=1"]);
  expect(made.unlisted).toEqual([]);
});

test("an analysis that does not vary its settings keeps the launch's run keys: the Analyse page's tree exactly", () => {
  const plain = SETTINGS.map((each) => (each.of === "analysis" ? { ...each, values: [1] } : each));
  const runs = [run("cpu/sweep/000", [[1, [100]]]), run("cpu/sweep/003", [[1, [200]]])];
  const made = listedTree(runsOfListing(LISTED), runAnalyses(runs, plain), plain);
  expect(made.runs.runs.map((each) => each.run)).toEqual(runsOfListing(LISTED).runs.map((each) => each.run));
  expect(labels(experimentTree(made.runs))).toEqual(labels(experimentTree(runsOfListing(LISTED))));
  expect([...made.selectable]).toEqual(["100@cpu/sweep/000", "200@cpu/sweep/003"]);
});

test("a run analysed that the launch's listing does not have is a row of its own, its analysed checkpoints selectable", () => {
  const runs = [...RUNS, run("cpu/sweep/000", [[1, [100]]], "train-2"), run("cpu/gone/009", [[1, [50]]])];
  const made = listedTree(runsOfListing(LISTED), runAnalyses(runs, SETTINGS), SETTINGS);
  expect(made.unlisted.map((each) => `${each.run.launch} ${each.run.experiment}`)).toEqual(["train-2 cpu/sweep/000", "train-1 cpu/gone/009"]);
  expect(made.selectable.has("50@cpu/gone/009 · depth=1")).toBe(true);
});

test("unlisted, the runs analysed alone: the training's settings, then the analysis's own", () => {
  const runs = RUNS.map((each, index) => ({ ...each, settings: { [LR]: 0.1, [SEED]: index + 1 } }));
  const made = analysesTree(runAnalyses(runs, SETTINGS), SETTINGS, "probe.yaml", "results:x");
  expect(labels(experimentTree(made.runs))).toEqual(["probe.yaml", [["1", ["1", "2"]], ["2", ["1"]]]]);
  expect([made.runs.keptAs, made.runs.names.get(LR)]).toEqual(["results:x", "lr"]);
  expect(made.selectable.size).toBe(5);
});

test("the run analyses shown are those with a checkpoint selected; a selecting that cannot be made shows nothing", () => {
  const made = listedTree(runsOfListing(LISTED), runAnalyses(RUNS, SETTINGS), SETTINGS);
  expect([...shownOf(new Set(["100@cpu/sweep/000 · depth=2", "300@cpu/sweep/001 · depth=1", "100@cpu/sweep/002"]), made)])
    .toEqual(["cpu/sweep/000 · depth=2", "cpu/sweep/001 · depth=1"]);
  expect(shownOf(new Set(), made).size).toBe(0);
});

test("the checkpoints selected are named as the analysis routes take them: run, iteration and the analysis's settings", () => {
  const made = listedTree(runsOfListing(LISTED), runAnalyses(RUNS, SETTINGS), SETTINGS);
  const selected = new Set(["100@cpu/sweep/000 · depth=2", "300@cpu/sweep/001 · depth=1", "100@cpu/sweep/002", "900@cpu/sweep/000 · depth=1"]);
  expect(checkpointsOf(selected, made)).toEqual([                                                  // the unanalysed and unknown left out
    { launch: "train-1", experiment: "cpu/sweep/000", iteration: 100, settings: { "probe.depth": 2 } },
    { launch: "train-1", experiment: "cpu/sweep/001", iteration: 300, settings: { "probe.depth": 1 } },
  ]);
  expect(checkpointsOf(new Set(), made)).toEqual([]);
});

test("a chart's own picks: its selecting keys, and every analysed checkpoint of a run it kept before checkpoints were selected", () => {
  const made = listedTree(runsOfListing(LISTED), runAnalyses(RUNS, SETTINGS), SETTINGS);
  expect([...keptSelection(["200@cpu/sweep/000 · depth=1", "cpu/sweep/001 · depth=1", "100@cpu/sweep/002", "cpu/sweep/003"], made)].sort())
    .toEqual(["200@cpu/sweep/000 · depth=1", "200@cpu/sweep/001 · depth=1", "300@cpu/sweep/001 · depth=1"]);
});

test("runs of a launch that fixed its seed are placed in the seed column by the seed the core says they trained with", () => {
  // Analyses of two launches: one varied the seed (1, 2), the other fixed it (7); the core gives every run's seed.
  const settings: AnalysisSetting[] = [
    { name: SEED, of: "training", values: [1, 2, 7], seed: true },
    { name: LR, of: "training", values: [0.1], seed: false },
    { name: "code", of: "analysis", values: ["aaa", "bbb"], seed: false },
  ];
  const analysed = (launch: string, experiment: string, seed: number, code: string): AnalysedRun => ({
    launch, experiment, settings: { [SEED]: seed, [LR]: 0.1 }, checkpoints: [100], total_iterations: 200,
    analysed_with: [{ settings: { code }, checkpoints: [100] }],
  });
  const runs = [analysed("train-1", "s/1", 1, "aaa"), analysed("train-1", "s/2", 2, "aaa"), analysed("train-2", "fixed", 7, "bbb")];
  const made = analysesTree(runAnalyses(runs, settings), settings, "probe.yaml", "results:x");
  const shape = (node: TreeNode): unknown => (node.children.length ? [node.label, node.children.map(shape)] : node.label);
  expect(shape(experimentTree(made.runs))).toEqual(["probe.yaml", [["1", ["aaa"]], ["2", ["aaa"]], ["7", ["bbb"]]]]);
  expect(experimentTree(made.runs, ["analysis\u0000code"]).children.map(shape)).toEqual([["aaa", ["1", "2"]], ["bbb", ["7"]]]);
});

test("with the launch's listing, runs of another launch are placed by the training values the core gives them too", () => {
  // train-2 fixed its seed at 7 and its lr at 0.1: the core says so (`AnalysedRun.settings`), its listing is not read.
  const settings: AnalysisSetting[] = [{ ...SETTINGS[0]!, values: [1, 2, 7] }, SETTINGS[1]!, { ...SETTINGS[2]!, values: [1] }];
  const other: AnalysedRun = { ...run("cpu/fixed/000", [[1, [100]]], "train-2"), settings: { [LR]: 0.1, [SEED]: 7 } };
  const made = listedTree(runsOfListing(LISTED), runAnalyses([other], settings), settings);
  const shape = (node: TreeNode): unknown => (node.children.length ? [node.label, node.children.map(shape)] : node.label);
  // Its recipe (fixed) apart from the listed one's (sweep); its lr and its seed 7 in the same columns as theirs.
  expect(shape(experimentTree(made.runs))).toEqual(["train-1", [["fixed", [["0.1", ["7"]]]], ["sweep", [["0.1", ["1", "2"]], ["0.5", ["1", "2"]]]]]]);
  expect(made.unlisted.map((each) => each.run.launch)).toEqual(["train-2"]);
});

const experiment = (name: string, state: string, detail = ""): Model<"ExperimentState"> => ({
  name, values: "", variant: [], settings: [], state, detail, attempt: 1, live: false, in_queue: false, waiting: null,
  config_file: null, blocked_by: null, log: null, waiting_for: null, location: null,
});

test("a state is a mark unless it ended well", () => {
  expect(["done", "running", "queued", "pending", "failed (exit 1)", "timeout", "cancelled", "no status"].map(markOf))
    .toEqual([null, "running", "queued", "queued", "failed", "failed", "stopped", "queued"]);
});

test("where a launch's analyses stand is joined to the tree: a mark where there is no result, every checkpoint it analyses on the tree", () => {
  const made = listedTree(runsOfListing(LISTED), runAnalyses(RUNS, SETTINGS), SETTINGS);
  const at = (run: string, iteration: number | null, mission = "train-1") => ({ mission, experiment: run, iteration });
  const standing: Standing = {
    mission: "eval-1", source: "train-1",
    analysed: {
      "eval/a": at("cpu/sweep/000", 200), "eval/b": at("cpu/sweep/002", 100), "eval/c": at("cpu/sweep/003", 300), "eval/d": at("cpu/sweep/003", 100),
      "eval/e": at("cpu/sweep/002", 200, "train-9"), "eval/f": at("cpu/sweep/002", null), "eval/g": at("cpu/sweep/002", 100),
    },
    experiments: [experiment("eval/a", "running"), experiment("eval/b", "queued"), experiment("eval/c", "queued"), experiment("eval/d", "done"),
      experiment("eval/e", "running"), experiment("eval/f", "queued"), experiment("eval/g", "failed (exit 1)", "boom")],
  };
  const { tree, marks, analysing } = withStanding(made, standing);
  const [deep] = [...made.analysisOf].filter(([, analysis]) => analysis.run.experiment === "cpu/sweep/000" && analysis.analysis["probe.depth"] === 2).map(([key]) => key);
  // 000 at 200: analysed with depth 1 (a result: no mark there), on its way for the row without one. 002 at 100: two
  // analyses, the failure said first. 003 at 300: not listed, on the tree all the same. Another launch's run, and a
  // checkpoint chosen later, are no dot.
  expect([...marks].map(([key, mark]) => [key, mark.state])).toEqual([
    [`200@${deep}`, "running"], ["100@cpu/sweep/002", "failed"], ["300@cpu/sweep/003", "queued"],
  ]);
  expect(marks.get("100@cpu/sweep/002")!.said).toBe("eval/b: queued\neval/g: failed (exit 1) (boom)");
  expect(tree.runs.runs.find((each) => each.run === "cpu/sweep/003")!.checkpoints.map((each) => each.iteration)).toEqual([100, 200, 300]);
  // One that ended well is among those it analyses, unmarked.
  expect(analysing.has("100@cpu/sweep/003") && !marks.has("100@cpu/sweep/003")).toBe(true);
  expect(tree.selectable).toEqual(made.selectable);
});
