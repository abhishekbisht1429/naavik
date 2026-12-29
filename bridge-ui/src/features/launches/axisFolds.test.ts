import { expect, test } from "vitest";

import { foldedAxis, foldText, isFolded, spacedMarks } from "./axisFolds";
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

test("only the kept places are on the axis, evenly spaced; a stretch where other checkpoints are is a break saying what it hides", () => {
  const axis = foldedAxis(LINEAR, RUNS, keeping(100, 500, 1000));
  const kept = [100, 500, 1000].map((iteration) => axis.x("a", iteration)!);
  expect(kept[1]! - kept[0]!).toBeCloseTo(kept[2]! - kept[1]!);                                 // evenly, whatever lies between
  expect(axis.marks).toEqual(kept);
  // The breaks of every run: 200-400 (a: 3) and 600-900 (a: 4), each between the kept places it lies between.
  expect(axis.folds.map((each) => [each.checkpoints, each.first, each.last])).toEqual([[3, 200, 400], [4, 600, 900]]);
  expect(axis.folds.map((each) => each.at)).toEqual([(kept[0]! + kept[1]!) / 2, (kept[1]! + kept[2]!) / 2]);
  expect([axis.x("b", 500), axis.x("a", 300)]).toEqual([kept[1], axis.folds[0]!.at]);        // a place is one place, whichever run
  // b kept nothing: its checkpoints, at places a kept, are breaks on its row there (where it has no ring).
  expect(axis.foldsOf("b").map((each) => [each.at, each.checkpoints, each.first])).toEqual([[kept[0], 1, 100], [kept[1], 1, 500], [kept[2], 1, 1000]]);
  expect(axis.foldsOf("a")).toEqual(axis.folds);
  for (const iteration of [100, 500, 1000]) expect(axis.unfold(axis.x("a", iteration)!)).toBeCloseTo(iteration);
  expect([axis.low < kept[0]!, axis.high > kept[2]!, axis.x("a", null), isFolded(axis), isFolded(LINEAR)]).toEqual([true, true, null, true, false]);
});

test("a run's own breaks are where it hides checkpoints; one before the first kept place and after the last are breaks too", () => {
  const runs: TreeRuns = { ...RUNS, runs: [
    { run: "a", values: new Map(), checkpoints: at(200, 400, 600, 800, 1000) },
    { run: "b", values: new Map(), checkpoints: at(100, 300, 600, 900) },
  ] };
  const axis = foldedAxis(checkpointAxis(runs, "iteration"), runs, (run, iteration) => run === "a" ? iteration === 400 || iteration === 800 : iteration === 600);
  const [k400, k600, k800] = [axis.x("a", 400)!, axis.x("b", 600)!, axis.x("a", 800)!];
  expect([k600 - k400, k800 - k600]).toEqual([1, 1]);
  // a hides 200 (before 400), 600 (a place b kept: its break there, where a has no ring), 1000 (after 800); b hides 100, 300, 900.
  expect(axis.foldsOf("a").map((each) => [each.at, each.checkpoints, each.first])).toEqual([[k400 - 0.5, 1, 200], [k600, 1, 600], [k800 + 0.5, 1, 1000]]);
  expect(axis.foldsOf("b").map((each) => [each.at, each.checkpoints, each.first, each.last])).toEqual([[k400 - 0.5, 2, 100, 300], [k800 + 0.5, 1, 900, 900]]);
  expect(axis.folds.map((each) => [each.at, each.checkpoints])).toEqual([[k400 - 0.5, 3], [k800 + 0.5, 2]]);   // the scale's: between places
  expect([axis.low, axis.high]).toEqual([k400 - 0.75, k800 + 0.75]);                           // just past the outer breaks
});

test("a long stretch before the first kept place takes no more room than any other (the axis is not to scale)", () => {
  const every = Array.from({ length: 80 }, (_, index) => (index + 1) * 200);
  const runs: TreeRuns = { ...RUNS, runs: [{ run: "a", values: new Map(), checkpoints: at(...every) }] };
  const axis = foldedAxis(checkpointAxis(runs, "iteration"), runs, (_, iteration) => iteration === 200 || iteration === 15000);
  const [first, last] = [axis.x("a", 200)!, axis.x("a", 15000)!];
  expect((first - axis.low) / (axis.high - axis.low)).toBeLessThan(0.2);
  expect((last - first) / (axis.high - axis.low)).toBeGreaterThan(0.4);
});

test("kept ones side by side have no break between them; nothing kept: the axis as it is", () => {
  expect(foldedAxis(LINEAR, RUNS, keeping(100, 200, 300, 400, 500, 600, 700, 800, 900, 1000)).folds).toEqual([]);
  const none = foldedAxis(LINEAR, RUNS, () => false);
  expect([none.folds, none.foldsOf("a"), none.marks, none.x("a", 300), none.high]).toEqual([[], [], [], 300, 1000]);
});

test("ticks do not crowd: each at least so far from the last", () => {
  expect(spacedMarks([0, 1, 5, 6, 12], 4)).toEqual([0, 5, 12]);
  expect(spacedMarks([], 4)).toEqual([]);
});

test("a break says how many checkpoints it hides and where along training", () => {
  const [first, second] = foldedAxis(LINEAR, RUNS, keeping(100, 500, 1000)).folds;
  expect(foldText(first!, "iteration")).toBe("3 checkpoints not analysed (iterations 200–400)");
  expect(foldText({ ...second!, checkpoints: 1, first: 600, last: 600 }, "iteration")).toBe("1 checkpoint not analysed (iteration 600)");
  expect(foldText({ ...second!, first: 0.25, last: 0.5 }, "share")).toBe("4 checkpoints not analysed (25%–50% of training)");
});
