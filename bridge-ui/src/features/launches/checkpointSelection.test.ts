import { expect, test } from "vitest";

import type { Model } from "../../api/models";
import { ruleProblem } from "../missions/draft";
import { latestOf, latestOfEach, type Listed, matchingRule } from "./checkpointSelection";
import { withSettings } from "./listedForTests";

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
    withSettings({ experiment: "e0", variant: [{ address: at("lr"), value: 0.1 }, { address: at("batch"), value: 32 }], checkpoints: [checkpoint(10), checkpoint(20)] }),
    withSettings({ experiment: "e1", variant: [{ address: at("lr"), value: 0.3 }, { address: at("batch"), value: 32 }], checkpoints: [checkpoint(10), checkpoint(null)] }),
    withSettings({ experiment: "e2", variant: [{ address: at("lr"), value: 0.1 }, { address: at("batch"), value: 64 }], checkpoints: [checkpoint(30)] }),
    withSettings({ experiment: "e3", variant: [{ address: at("lr"), value: 0.3 }, { address: at("batch"), value: 64 }], checkpoints: [] }),
  ],
};

test("the latest of each is each experiment's newest checkpoint with an iteration, of the experiments named when they are", () => {
  expect([...latestOfEach(SWEEP)].sort()).toEqual([...latestOfEach(SWEEP, SWEEP.experiments.map((item) => item.experiment))].sort());
  const one = SWEEP.experiments[0]!.experiment;
  expect([...latestOfEach(SWEEP, [one])]).toEqual([...latestOf(SWEEP, one)]);
  expect(latestOfEach(SWEEP, [one]).size).toBe(1);
});

const LONG: Listed = {
  ...SWEEP,
  experiments: [
    withSettings({ experiment: "a", variant: [], checkpoints: [1000, 2000, 3000, 4000, 4000, 5000, 6000].map(checkpoint).concat(checkpoint(null)) }),
    withSettings({ experiment: "b", variant: [], checkpoints: [1500, 3000, 4500].map(checkpoint) }),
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
