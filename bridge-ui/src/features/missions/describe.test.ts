import { expect, test } from "vitest";

import { experimentCount, resourcesText, totalExperiments } from "./describe";

test("a recipe makes one experiment per session file and combination of its vary values", () => {
  expect(experimentCount({ name: "as-is" })).toBe(1);
  expect(experimentCount({ vary: [{ path: "a", values: [1, 2, 3] }, { path: "b", values: [true, false] }] })).toBe(6);
  expect(experimentCount({ config_files: ["x.yaml", "y.yaml"], vary: [{ path: "a", values: [1, 2] }] })).toBe(4);
});

test("a recipe analysing checkpoints has no count until it is compiled, nor have its jobs", () => {
  const analysis = { from_mission: { id: "train-1" } };
  expect(experimentCount(analysis)).toBeNull();
  expect(totalExperiments([{ recipes: [{ name: "a" }, { vary: [{ path: "a", values: [1, 2] }] }] }])).toBe(3);
  expect(totalExperiments([{ recipes: [{ name: "a" }] }, { recipes: [analysis] }])).toBeNull();
});

test("a job's resources are said per experiment, and none when it sets none", () => {
  expect(resourcesText({ per_experiment: { gpus: 1, cpus: 8, memory: "32G", walltime: "2h" } })).toBe("1 GPU, 8 CPUs, 32G memory, up to 2h");
  expect(resourcesText({ per_experiment: { gpus: 2 } })).toBe("2 GPUs");
  expect(resourcesText({ per_experiment: {} })).toBeNull();
  expect(resourcesText({})).toBeNull();
});
