import { expect, test } from "vitest";

import contract from "../../../openapi.json";
import type { Listed } from "./checkpointSelection";
import { niceTicks } from "../../ui/axis";
import {
  allExpanded, axisText, checkpointAxis, collapsed, defaultAxis, experimentTree, firstExpanded, jobAndRecipe, labelRow, levelNames, movedLevel,
  nodeOf, parents, reopened, runsOfListing, SEED_SETTINGS, strip, treeLayout,
  type TreeNode,
} from "./experimentTree";
import { withSettings } from "./listedForTests";

const LR = { component: "optimizer", path: ["optimizer", "kwargs", "lr"] };
const WD = { component: "optimizer", path: ["optimizer", "kwargs", "weight_decay"] };
const SEED = { path: ["session_config", "rng_seed"] };

type Experiment = Listed["experiments"][number];

function experiment(name: string, variant: [object, unknown][], iterations: (number | null)[] = [100, 200], total: number | null = 200): Experiment {
  return withSettings({
    experiment: name, variant: variant.map(([address, value]) => ({ address, value })),
    checkpoints: iterations.map((iteration, index) => ({ path: `/p/${name}/${index}`, iteration, total_iterations: total, created_at: null })),
  });
}

/** lr (2) x weight decay (3) x seed (2), in the order a recipe expands them (seed fastest). */
const SWEEP: Listed = {
  warnings: [], mission: "train-1", where: "here",
  experiments: [0.1, 0.01].flatMap((lr, l) => [0, 1e-4, 1e-3].flatMap((wd, w) => [1, 2].map((seed, s) =>
    experiment(`cpu/sweep/${String(l * 6 + w * 2 + s).padStart(3, "0")}`, [[LR, lr], [WD, wd], [SEED, seed]])))),
};

const labels = (nodes: TreeNode[]) => nodes.map((node) => node.label);

test("the tree splits by the setting with the fewest values first, seeds last, values in order", () => {
  const root = experimentTree(runsOfListing(SWEEP));
  expect([root.label, root.runs.length]).toEqual(["train-1", 12]);
  expect([root.children[0]!.level, labels(root.children)]).toEqual(["optimizer:optimizer.kwargs.lr", ["0.01", "0.1"]]);
  const wd = root.children[0]!.children;
  expect([wd[0]!.level, labels(wd)]).toEqual(["optimizer:optimizer.kwargs.weight_decay", ["0", "0.0001", "0.001"]]);
  const seeds = wd[0]!.children;
  expect([seeds[0]!.level, labels(seeds), seeds.map((node) => node.run)]).toEqual(["session_config.rng_seed", ["1", "2"], ["cpu/sweep/006", "cpu/sweep/007"]]);
  expect(levelNames(SWEEP).get("session_config.rng_seed")).toBe("seed");
  expect(levelNames(SWEEP).get("optimizer:optimizer.kwargs.weight_decay")).toBe("weight_decay");
  // Asked to split by weight decay first:
  expect(labels(experimentTree(runsOfListing(SWEEP), ["optimizer:optimizer.kwargs.weight_decay"]).children)).toEqual(["0", "0.0001", "0.001"]);
});

test("recipes and jobs are levels where a launch has several; each branch has the levels its experiments differ in", () => {
  const listed: Listed = { ...SWEEP, experiments: [
    experiment("cpu/sweep/000", [[LR, 0.1]]), experiment("cpu/sweep/001", [[LR, 0.2]]),
    experiment("cpu/seeds/000", [[SEED, 1]]), experiment("cpu/seeds/001", [[SEED, 2]]), experiment("cpu/seeds/002", []),
  ] };
  const root = experimentTree(runsOfListing(listed));
  expect([root.children[0]!.level, labels(root.children)]).toEqual(["recipe", ["seeds", "sweep"]]);
  expect(labels(root.children[0]!.children)).toEqual(["1", "2", "not set"]);
  expect([root.children[1]!.children[0]!.level, labels(root.children[1]!.children)]).toEqual(["optimizer:optimizer.kwargs.lr", ["0.1", "0.2"]]);
  const same: Listed = { ...SWEEP, experiments: [experiment("a/b/000", [[LR, 1]]), experiment("a/b/001", [[LR, 1]])] };
  expect(experimentTree(runsOfListing(same)).children.map((node) => [node.label, node.run])).toEqual([["a/b/000", "a/b/000"], ["a/b/001", "a/b/001"]]);
});

test("laid out: a row per leaf or collapsed node, each parent at the middle of its children", () => {
  const root = experimentTree(runsOfListing(SWEEP));
  expect(firstExpanded(root)).toEqual(allExpanded(root));                                     // 12 runs: open whole
  const big: Listed = { ...SWEEP, experiments: Array.from({ length: 3 }, () => SWEEP.experiments).flat()
    .map((item, index) => withSettings({ ...item, experiment: `cpu/sweep/${String(index).padStart(3, "0")}`, variant: [...item.variant, { address: { path: ["x"] }, value: Math.floor(index / 12) }] })) };
  const bigRoot = experimentTree(runsOfListing(big));                                                          // 36: its first path open
  const firstPath = [bigRoot, bigRoot.children[0]!, bigRoot.children[0]!.children[0]!, bigRoot.children[0]!.children[0]!.children[0]!];
  expect(firstExpanded(bigRoot)).toEqual(new Set(firstPath.filter((node) => node.children.length > 0).map((node) => node.id)));
  expect(treeLayout(bigRoot, firstExpanded(bigRoot)).rows.filter((node) => node.run !== null).length).toBe(2);   // its first two seeds
  const first = treeLayout(root, collapsed(root));
  expect([labels(first.rows), first.depth]).toEqual([["0.01", "0.1"], 1]);
  expect(first.nodes.map((placed) => [placed.node.label, placed.y])).toEqual([["train-1", 0.5], ["0.01", 0], ["0.1", 1]]);
  const open = new Set([root.id, root.children[0]!.id]);
  const some = treeLayout(root, open);
  expect(labels(some.rows)).toEqual(["0", "0.0001", "0.001", "0.1"]);
  expect(some.nodes.find((placed) => placed.node.label === "0.01")!.y).toBe(1);             // the middle of rows 0..2
  expect(some.levels).toEqual([null, "optimizer:optimizer.kwargs.lr", "optimizer:optimizer.kwargs.weight_decay"]);
  const all = treeLayout(root, allExpanded(root));
  expect([all.rows.length, all.depth, all.nodes[0]!.y, all.nodes[0]!.span]).toEqual([12, 3, 5.5, [0, 11]]);
  expect(nodeOf(root, root.children[1]!.children[2]!.id)!.runs).toEqual(["cpu/sweep/004", "cpu/sweep/005"]);
});

test("a parent's label stays in view while some of its children are", () => {
  const root = experimentTree(runsOfListing(SWEEP));
  const all = treeLayout(root, allExpanded(root));
  const top = all.nodes[0]!;                                                                   // rows 0..11, at 5.5
  expect([labelRow(top, 0, 3), labelRow(top, 4, 8), labelRow(top, 9, 20)]).toEqual([3, 5.5, 9]);
  expect(labelRow(top, 20, 30)).toBe(5.5);                                                     // none in view: where it is
});

test("checkpoints on share of training when the runs' lengths differ, on the iteration when they are the same", () => {
  expect(defaultAxis(runsOfListing(SWEEP))).toBe("iteration");
  const mixed: Listed = { ...SWEEP, experiments: [
    experiment("a/b/000", [[LR, 1]], [100, 200], 200), experiment("a/b/001", [[LR, 2]], [100, 400], 400),
    experiment("a/b/002", [[LR, 3]], [50, 150, null], null),
  ] };
  expect(defaultAxis(runsOfListing(mixed))).toBe("share");
  const share = checkpointAxis(runsOfListing(mixed), "share");
  expect([share.x("a/b/000", 100), share.x("a/b/001", 100), share.x("a/b/002", 150), share.x("a/b/002", null)]).toEqual([0.5, 0.25, 1, null]);
  expect(share.unknownLength).toEqual(["a/b/002"]);                                            // its last checkpoint stands for its end
  const iteration = checkpointAxis(runsOfListing(mixed), "iteration");
  expect([iteration.x("a/b/001", 400), iteration.high]).toEqual([400, 400]);
  // .5 and its end; .25 and its end, the bin between joined (a gap of binning, not of training):
  expect(strip(runsOfListing(mixed), ["a/b/000", "a/b/001"], share, 4)).toEqual([0, 1, 2, 2]);
  expect(strip(runsOfListing(mixed), ["a/b/001"], share, 8)).toEqual([0, 0, 1, 0, 0, 0, 0, 1]);              // far apart: a gap
});

test("the axis has round ticks and says where they are briefly", () => {
  expect(niceTicks(0, 1, 4)).toEqual([0, 0.25, 0.5, 0.75, 1]);
  expect(niceTicks(0, 83_000, 5)).toEqual([0, 20_000, 40_000, 60_000, 80_000]);
  expect(niceTicks(150, 950, 4)).toEqual([200, 400, 600, 800]);
  expect(niceTicks(5, 5, 4)).toEqual([5]);
  expect([axisText("share", 0.25), axisText("iteration", 800), axisText("iteration", 40_000), axisText("iteration", 1_500_000)])
    .toEqual(["25%", "800", "40k", "1.5M"]);
  const mixed: Listed = { ...SWEEP, experiments: [experiment("a/b/000", [[LR, 1]], [100, 200], 200)] };
  expect(strip(runsOfListing(mixed), ["a/b/000"], checkpointAxis(runsOfListing(mixed), "iteration"), 2, [150, 250])).toEqual([0, 1]);   // only what is in the range
  const root = experimentTree(runsOfListing(SWEEP));
  const leaf = root.children[0]!.children[0]!.children[0]!;
  expect(parents(root).get(leaf.id)!.label).toBe("0");
});

const LR_LEVEL = "optimizer:optimizer.kwargs.lr";
const WD_LEVEL = "optimizer:optimizer.kwargs.weight_decay";
const SEED_LEVEL = "session_config.rng_seed";

test("a level moved to another place: the tree splits by the levels in their new order", () => {
  const shown = treeLayout(experimentTree(runsOfListing(SWEEP)), allExpanded(experimentTree(runsOfListing(SWEEP)))).levels.filter((level): level is string => level !== null);
  expect(shown).toEqual([LR_LEVEL, WD_LEVEL, SEED_LEVEL]);
  const order = movedLevel(shown, WD_LEVEL, 0);
  expect(order).toEqual([WD_LEVEL, LR_LEVEL, SEED_LEVEL]);
  expect(movedLevel(shown, LR_LEVEL, 9)).toEqual([WD_LEVEL, SEED_LEVEL, LR_LEVEL]);           // past the end: last
  const root = experimentTree(runsOfListing(SWEEP), order);
  expect([root.children[0]!.level, labels(root.children)]).toEqual([WD_LEVEL, ["0", "0.0001", "0.001"]]);
  expect([root.children[0]!.children[0]!.level, root.children[0]!.runs]).toEqual([LR_LEVEL, ["cpu/sweep/006", "cpu/sweep/007", "cpu/sweep/000", "cpu/sweep/001"]]);
  // Seeds moved first are split by first, too.
  expect(experimentTree(runsOfListing(SWEEP), movedLevel(shown, SEED_LEVEL, 0)).children[0]!.level).toBe(SEED_LEVEL);
});

test("what was open stays open after the levels are reordered; all closed stays closed", () => {
  const before = experimentTree(runsOfListing(SWEEP));
  const lr = before.children.find((node) => node.label === "0.1")!;
  const lrWd = lr.children.find((node) => node.label === "0")!;
  const next = experimentTree(runsOfListing(SWEEP), [WD_LEVEL, LR_LEVEL, SEED_LEVEL]);
  const open = reopened(before, new Set([before.id, lr.id, lrWd.id]), next);
  const wd = next.children.find((node) => node.label === "0")!;
  const wdLr = wd.children.find((node) => node.label === "0.1")!;
  // lr 0.1 is no branch of its own any more; wd 0 under lr 0.1 is lr 0.1 under wd 0, and wd 0 leads to its runs, still in view.
  expect([...open].sort()).toEqual([next.id, wd.id, wdLr.id].sort());
  expect(reopened(before, collapsed(before), next)).toEqual(collapsed(next));
  // Nothing that was open has a place: opened as a tree is first.
  expect(reopened(before, new Set([before.id, lr.id]), next)).toEqual(firstExpanded(next));
});

test("any runs make a tree: the levels and which are seeds are the runs' own", () => {
  const run = (key: string, depth: number, lr: number, seed: number) => ({
    run: key, values: new Map<string, unknown>([["depth", depth], ["lr", lr], ["seed of the analysis", seed]]), checkpoints: [],
  });
  const made = {
    name: "my analysis", keptAs: "results:x", names: new Map([["depth", "depth"]]), seeds: new Set(["seed of the analysis"]),
    runs: [run("a", 1, 0.1, 1), run("b", 1, 0.1, 2), run("c", 2, 0.1, 1), run("d", 2, 0.01, 1)],
  };
  const root = experimentTree(made);
  expect([root.label, root.children[0]!.level, labels(root.children)]).toEqual(["my analysis", "depth", ["1", "2"]]);
  // The same columns in every branch: under depth 1 the runs share lr 0.1, shown, the seeds under it.
  const [shared] = root.children[0]!.children;
  expect([shared!.level, shared!.label, shared!.children.map((node) => [node.level, node.label, node.run])])
    .toEqual(["lr", "0.1", [["seed of the analysis", "1", "a"], ["seed of the analysis", "2", "b"]]]);
  expect(root.children[1]!.children.map((node) => [node.label, labels(node.children)])).toEqual([["0.01", ["1"]], ["0.1", ["1"]]]);   // each run's seed
  expect(root.children[1]!.children.map((node) => node.children[0]!.run)).toEqual(["d", "c"]);
  expect(experimentTree(made, ["seed of the analysis"]).children[0]!.level).toBe("seed of the analysis");
  expect(defaultAxis(made)).toBe("iteration");
});

test("a run is placed under its value of what other runs varied and it fixed, as the launch's plan says it", () => {
  const DEPTH = { path: ["model", "depth"] };
  const sweeps: Listed = {
    warnings: [], mission: "train-2", where: "here", experiments: [
      // job a sweeps lr (its depth fixed at 4), job b sweeps depth (its lr fixed at 0.1).
      withSettings(experiment("a/lr/000", [[LR, 0.1]]), [{ address: DEPTH, value: 4 }]),
      withSettings(experiment("a/lr/001", [[LR, 0.01]]), [{ address: DEPTH, value: 4 }]),
      withSettings(experiment("b/depth/000", [[DEPTH, 2]]), [{ address: LR, value: 0.1 }]),
      withSettings(experiment("b/depth/001", [[DEPTH, 8]]), [{ address: LR, value: 0.1 }]),
    ],
  };
  const root = experimentTree(runsOfListing(sweeps));
  const shape = (node: TreeNode): unknown => (node.children.length ? [`${node.level} ${node.label}`, node.children.map(shape)] : `${node.level} ${node.label}`);
  // Every run has a value in every column (its recipe too): job a's runs under depth 4, job b's under lr 0.1.
  expect(root.children.map(shape)).toEqual([
    ["job a", [["recipe lr", [["optimizer:optimizer.kwargs.lr 0.01", ["model.depth 4"]], ["optimizer:optimizer.kwargs.lr 0.1", ["model.depth 4"]]]]]],
    ["job b", [["recipe depth", [["optimizer:optimizer.kwargs.lr 0.1", ["model.depth 2", "model.depth 8"]]]]]],
  ]);
  // A plan compiled before plans said them: a run is placed by what it varied alone, as before.
  const earlier = { ...sweeps, experiments: sweeps.experiments.map((each) => withSettings(each)) };
  expect(experimentTree(runsOfListing(earlier)).children.map(shape)).toEqual([
    ["job a", [["recipe lr", ["optimizer:optimizer.kwargs.lr 0.01", "optimizer:optimizer.kwargs.lr 0.1"]]]],
    ["job b", [["recipe depth", ["model.depth 2", "model.depth 8"]]]],
  ]);
});

test("an experiment's name says its job and recipe when it has them: job/recipe/NNN, or longer", () => {
  expect(jobAndRecipe("probes/lr/001")).toEqual({ job: "probes", recipe: "lr" });
  expect(jobAndRecipe("probes/lr/from-sweep/001")).toEqual({ job: "probes", recipe: "lr" });
  expect(jobAndRecipe("probe-001")).toBeNull();
  expect(jobAndRecipe("probes/001")).toBeNull();
});

test("what tells replicates apart is what the bridge groups sessions by", () => {
  const asked = contract.paths["/api/v1/comparisons/summary"].get.parameters.find((parameter) => parameter.name === "seed_key");
  expect(asked?.schema).toMatchObject({ default: SEED_SETTINGS });
});
