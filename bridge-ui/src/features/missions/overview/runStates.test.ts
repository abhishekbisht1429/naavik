import { expect, test } from "vitest";

import { hiddenConfigurations, NOT_RUN, shownStateCounts } from "./runStates";

// Three configurations: one done, one with a run failed and one running, one never run.
const RUNS = [
  { configuration: 0, state: "finished" }, { configuration: 0, state: "finished" },
  { configuration: 1, state: "failed" }, { configuration: 1, state: "running" },
];

test("each state counts its runs; the configurations with none count as not run", () => {
  expect(shownStateCounts(3, RUNS).map(({ name, count }) => [name, count])).toEqual([["running", 1], ["failed", 1], ["done", 2], [NOT_RUN, 1]]);
});

test("a configuration is hidden only when none of its runs is in a state shown", () => {
  expect([...hiddenConfigurations(3, RUNS, [])]).toEqual([]);
  expect([...hiddenConfigurations(3, RUNS, ["failed"])]).toEqual([]);
  expect([...hiddenConfigurations(3, RUNS, ["failed", "running"])]).toEqual([1]);
  expect([...hiddenConfigurations(3, RUNS, ["done", NOT_RUN])]).toEqual([0, 2]);
});
