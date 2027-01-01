import { expect, test } from "vitest";

import { resourcesText, totalExperiments } from "./describe";

test("recipes make the experiments of each, and no count is known once one analyses checkpoints", () => {
  const sweep = { combinations: 9, combinations_run: 5, experiments: 10 };
  const analysis = { combinations: 1, combinations_run: 1, experiments: null };
  expect(totalExperiments([sweep, { ...sweep, experiments: 1 }])).toBe(11);
  expect(totalExperiments([])).toBe(0);
  expect(totalExperiments([sweep, analysis])).toBeNull();
});

test("a job's resources are said per experiment, and none when it sets none", () => {
  expect(resourcesText({ per_experiment: { gpus: 1, cpus: 8, memory: "32G", walltime: "2h" } })).toBe("1 GPU, 8 CPUs, 32G memory, up to 2h");
  expect(resourcesText({ per_experiment: { gpus: 2 } })).toBe("2 GPUs");
  expect(resourcesText({ per_experiment: {} })).toBeNull();
  expect(resourcesText({})).toBeNull();
});
