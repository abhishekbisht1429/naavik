import { expect, test } from "vitest";

import { FOLD_LEAST, foldedAxis, isFolded, spacedMarks } from "./axisFolds";
import { checkpointAxis, type TreeRuns } from "./experimentTree";

const at = (...iterations: number[]) => iterations.map((iteration) => ({ iteration, total_iterations: 1000 }));

// Run a: a checkpoint every 100 iterations; run b: three of them.
const RUNS: TreeRuns = {
  name: "launch", names: new Map(), seeds: new Set(), keptAs: "folds",
  runs: [
    { run: "a", values: new Map(), checkpoints: at(100, 200, 300, 400, 500, 600, 700, 800, 900, 1000) },
    { run: "b", values: new Map(), checkpoints: at(100, 500, 1000) },
  ],
};
const LINEAR = checkpointAxis(RUNS, "iteration");
const keeping = (...iterations: number[]) => (run: string, iteration: number) => run === "a" && iterations.includes(iteration);

test("a stretch of at least three places with nothing kept is folded to a narrow break; the rest stays to scale", () => {
  const axis = foldedAxis(LINEAR, RUNS, keeping(100, 500, 1000));
  expect(FOLD_LEAST).toBe(3);
  expect(axis.folds.map((each) => each.hidden)).toEqual([3, 4]);                               // 200-400, then 600-900
  for (const each of axis.folds) expect((each.to - each.from) / (axis.high - axis.low)).toBeCloseTo(0.04);
  expect(axis.x("a", 100)).toBe(100);                                                          // before the first break: to scale
  const places = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000].map((iteration) => axis.x("a", iteration)!);
  expect(places).toEqual([...places].sort((x, y) => x - y));                                    // in order still
  expect([axis.x("b", 500), axis.x("a", 500)]).toEqual([axis.x("a", 500), axis.marks[1]]);     // a place is one place, whichever run
  expect(axis.marks).toEqual([100, 500, 1000].map((iteration) => axis.x("a", iteration)));
  for (const iteration of [100, 250, 500, 750, 1000]) expect(axis.unfold(axis.x("a", iteration)!)).toBeCloseTo(iteration);
  expect([axis.x("a", null), isFolded(axis), isFolded(LINEAR)]).toEqual([null, true, false]);
});

test("fewer than three places between kept ones, or nothing kept, are not folded", () => {
  expect(foldedAxis(LINEAR, RUNS, keeping(100, 400, 700, 1000)).folds).toEqual([]);           // two places between each
  const none = foldedAxis(LINEAR, RUNS, () => false);
  expect([none.folds, none.marks, none.x("a", 300), none.high]).toEqual([[], [], 300, 1000]);
});

test("ticks do not crowd: each at least so far from the last", () => {
  expect(spacedMarks([0, 1, 5, 6, 12], 4)).toEqual([0, 5, 12]);
  expect(spacedMarks([], 4)).toEqual([]);
});
