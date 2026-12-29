import { expect, test } from "vitest";

import { hiddenConfigurations, hiddenRunsText, NOT_RUN, shownRuns, shownStateCounts } from "./runStates";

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

test("a state hidden hides its runs: a configuration keeps those shown, and says in words which are not", () => {
  const all = shownRuns(3, RUNS, []);
  expect([0, 1, 2].map((index) => all.of(index).length)).toEqual([2, 2, 0]);
  expect(hiddenRunsText(all.hiddenOf(1))).toBe("");

  const shown = shownRuns(3, RUNS, ["failed"]);
  expect(shown.of(1).map((run) => run.state)).toEqual(["running"]);
  expect(hiddenRunsText(shown.hiddenOf(1))).toBe("1 hidden (1 failed)");
  expect(shown.of(0)).toHaveLength(2);
  expect([...shown.hidden]).toEqual([]);

  const none = shownRuns(3, RUNS, ["failed", "running", NOT_RUN]);
  expect(none.of(1)).toEqual([]);
  expect(hiddenRunsText(none.hiddenOf(1))).toBe("2 hidden (1 running, 1 failed)");
  expect([...none.hidden]).toEqual([1, 2]);
});
