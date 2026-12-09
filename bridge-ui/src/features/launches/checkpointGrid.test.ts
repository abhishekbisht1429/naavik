import { expect, test } from "vitest";

import type { Model } from "../../api/models";
import { ruleProblem } from "../missions/draft";
import { checkpointGrid, groupableSettings, keysIn, type Listed, matchingRule, pickedState, toggled } from "./checkpointGrid";

function checkpoint(iteration: number | null): Model<"CheckpointView"> {
  return { path: `/runs/iteration_${String(iteration)}`, iteration, total_iterations: 30, created_at: null };
}

const at = (key: string) => ({ path: [key] });

/** A sweep over lr × batch: four experiments, saved at different iterations. */
const SWEEP: Listed = {
  warnings: [],
  mission: "train-1",
  where: "here",
  experiments: [
    { experiment: "e0", variant: [{ address: at("lr"), value: 0.1 }, { address: at("batch"), value: 32 }], checkpoints: [checkpoint(10), checkpoint(20)] },
    { experiment: "e1", variant: [{ address: at("lr"), value: 0.3 }, { address: at("batch"), value: 32 }], checkpoints: [checkpoint(10), checkpoint(null)] },
    { experiment: "e2", variant: [{ address: at("lr"), value: 0.1 }, { address: at("batch"), value: 64 }], checkpoints: [checkpoint(30)] },
    { experiment: "e3", variant: [{ address: at("lr"), value: 0.3 }, { address: at("batch"), value: 64 }], checkpoints: [] },
  ],
};

test("a row per iteration any experiment saved at, a column per experiment with its settings", () => {
  const grid = checkpointGrid(SWEEP, null);
  expect(grid.iterations).toEqual([10, 20, 30]);
  expect(grid.columns.map((column) => [column.experiment, column.settings, [...column.at.keys()], column.unknown])).toEqual([
    ["e0", "lr=0.1, batch=32", [10, 20], 0],
    ["e1", "lr=0.3, batch=32", [10], 1],
    ["e2", "lr=0.1, batch=64", [30], 0],
    ["e3", "lr=0.3, batch=64", [], 0],
  ]);
  expect(grid.groups).toEqual([]);
});

test("only settings that differ can group columns", () => {
  expect(groupableSettings(SWEEP)).toEqual(["lr", "batch"]);
  const oneBatch = { ...SWEEP, experiments: SWEEP.experiments.slice(0, 2) };
  expect(groupableSettings(oneBatch)).toEqual(["lr"]);
});

test("grouped columns sit together under their setting's value and name only the other settings", () => {
  const grid = checkpointGrid(SWEEP, "lr");
  expect(grid.columns.map((column) => [column.experiment, column.group, column.settings])).toEqual([
    ["e0", "lr=0.1", "batch=32"],
    ["e2", "lr=0.1", "batch=64"],
    ["e1", "lr=0.3", "batch=32"],
    ["e3", "lr=0.3", "batch=64"],
  ]);
  expect(grid.groups).toEqual([{ group: "lr=0.1", span: 2 }, { group: "lr=0.3", span: 2 }]);
});

test("a row, column or group picks only the checkpoints that exist in it, and picks them all or none", () => {
  const grid = checkpointGrid(SWEEP, null);
  const row10 = keysIn(grid.columns, [10]);
  expect(row10).toEqual(["10@e0", "10@e1"]);
  expect(keysIn(grid.columns.slice(0, 1), grid.iterations)).toEqual(["10@e0", "20@e0"]);
  expect(keysIn(grid.columns.slice(3), grid.iterations)).toEqual([]);

  const some = new Set(["10@e0"]);
  expect(pickedState(some, row10)).toBe("some");
  const all = toggled(some, row10);
  expect([...all].sort()).toEqual(["10@e0", "10@e1"]);
  expect(pickedState(all, row10)).toBe("all");
  expect([...toggled(new Set([...all, "20@e0"]), row10)]).toEqual(["20@e0"]);
  expect(pickedState(new Set(), [])).toBe("none");
});

/** Saved every 1000 iterations to 6000, twice at 4000 (a resumed run), once without an iteration. */
const LONG: Listed = {
  ...SWEEP,
  experiments: [
    { experiment: "a", variant: [], checkpoints: [1000, 2000, 3000, 4000, 4000, 5000, 6000].map(checkpoint).concat(checkpoint(null)) },
    { experiment: "b", variant: [], checkpoints: [1500, 3000, 4500].map(checkpoint) },
  ],
};

const iterationsOf = (picked: Set<string>, experiment: string) =>
  [...picked].filter((key) => key.endsWith(`@${experiment}`)).map((key) => Number(key.split("@")[0])).sort((x, y) => x - y);

test("a rule picks each experiment's checkpoints at multiples of n, within a range, then its newest few", () => {
  const every2000 = matchingRule(LONG, { multiple_of: 2000 });
  expect([iterationsOf(every2000, "a"), iterationsOf(every2000, "b")]).toEqual([[2000, 4000, 6000], []]);
  const ranged = matchingRule(LONG, { multiple_of: 1000, at_least: 2000, at_most: 5000 });
  expect(iterationsOf(ranged, "a")).toEqual([2000, 3000, 4000, 5000]);
  expect(iterationsOf(ranged, "b")).toEqual([3000]);
  const newest = matchingRule(LONG, { at_most: 5000, latest: 2 });
  expect([iterationsOf(newest, "a"), iterationsOf(newest, "b")]).toEqual([[4000, 5000], [3000, 4500]]);
});

test("a rule over named experiments leaves the others out, and never picks a checkpoint without an iteration", () => {
  expect([...matchingRule(LONG, { latest: 1 }, ["b"])]).toEqual(["4500@b"]);
  expect(matchingRule(LONG, { at_least: 0 }).size).toBe(9);     // a's 6 iterations (4000 once) and b's 3
});

test("a rule gives at least one part, whole numbers, and a range that can match", () => {
  expect(ruleProblem({})).toBe("give at least one part of the rule");
  expect(ruleProblem({ multiple_of: 0 })).toBe("multiple_of must be a whole number of at least 1");
  expect(ruleProblem({ latest: 1.5 })).toBe("latest must be a whole number of at least 1");
  expect(ruleProblem({ at_least: -1 })).toBe("at_least must be a whole number of at least 0");
  expect(ruleProblem({ at_least: 10, at_most: 5 })).toBe("at_least is more than at_most, so nothing can match");
  expect(ruleProblem({ at_least: 0, at_most: 0, multiple_of: 1, latest: 1 })).toBeNull();
});
