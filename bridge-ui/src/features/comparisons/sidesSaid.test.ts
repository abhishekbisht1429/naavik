import { expect, test } from "vitest";

import { comparisonOf, comparisonQuery, comparisonSearch, hasSources, targetsOf } from "./search";
import { pickedSides, wholeSides, withWhole } from "./sides";
import { targetsSay } from "./sidesSay";

const SLOW = { name: "slow", targets: ["experiment:a/sweep/000", "experiment:a/sweep/001"] };
const FAST = { name: "fast", targets: ["experiment:a/sweep/004", "experiment:a/sweep/005"] };

test("sides said in an address are what is compared: launches, tags and runs picked beside them are not", () => {
  const search = comparisonSearch({ sides: [SLOW, FAST], mission: ["b"], tag: ["best"], run: ["4f2a"], lens: "overview", baseline: "fast", split: ["slow", "gone"] });
  expect(search).toEqual({ mission: [], run: [], metric: [], seed_groups: true, sides: [SLOW, FAST], lens: "overview", baseline: "fast", split: ["slow"] });
  expect(hasSources(search)).toBe(true);
  expect(targetsOf(search)).toEqual([...SLOW.targets, ...FAST.targets]);
  // The outcomes and the curves are of what the sides name: the bridge works out the sessions.
  expect(comparisonQuery(search)).toEqual({ target: [...SLOW.targets, ...FAST.targets], run: [], metric: [], seed_groups: true });
});

test("a side said needs a name and a target the bridge takes; a name is as the bridge reads one; of two of a name the first stays", () => {
  const search = comparisonSearch({ sides: [
    { name: " a=b,c ", targets: ["launch:x", "nothing", "file:configs/a,b.yaml", "tag:best", "file:configs/train.yaml"] },
    { name: "", targets: ["launch:x"] }, { name: "empty", targets: [] }, "text", null,
    { name: "a_b_c", targets: ["launch:y"] },
  ] });
  expect(search.sides).toEqual([{ name: "a_b_c", targets: ["launch:x", "tag:best", "file:configs/train.yaml"] }]);
  // None that stands: the page is as with none said.
  expect(comparisonSearch({ sides: [{ name: "x", targets: [] }], mission: "a" })).toEqual({ mission: ["a"], run: [], metric: [], seed_groups: true });
});

test("a baseline or a split of a side no longer said is dropped; a part of a side split can be the baseline", () => {
  expect(comparisonSearch({ sides: [SLOW, FAST], baseline: "gone" }).baseline).toBeUndefined();
  expect(comparisonSearch({ sides: [SLOW, FAST], baseline: "slow~train-0", split: ["slow"] })).toMatchObject({ baseline: "slow~train-0", split: ["slow"] });
});

test("comparisonOf opens the Comparisons page on its Overview lens with the sides, the baseline named when it is not the first", () => {
  expect(comparisonOf([SLOW, FAST])).toEqual({
    to: "/comparisons", search: { mission: [], run: [], metric: [], seed_groups: true, sides: [SLOW, FAST], lens: "overview" },
  });
  expect(comparisonOf([SLOW, FAST], "fast").search.baseline).toBe("fast");
});

test("sides said are the sides picked: a whole launch and a tag as when picked, any other by what its targets name", () => {
  const sides = [{ name: "base", targets: ["launch:a"] }, { name: "chosen", targets: ["tag:best"] }, FAST, { name: "file", targets: ["file:configs/train.yaml"] }];
  expect(pickedSides({ mission: [], sides })).toEqual([
    { name: "base", targets: ["launch:a"], picked: { launch: "a", experiments: 0 } },
    { name: "chosen", targets: ["tag:best"], picked: { tag: "best" } },
    { name: "fast", targets: FAST.targets, picked: { targets: FAST.targets } },
    { name: "file", targets: ["file:configs/train.yaml"], picked: { targets: ["file:configs/train.yaml"] } },
  ]);
  // The launches and tags picked form no side beside them.
  expect(pickedSides({ mission: ["b"], tag: ["t"], sides: [SLOW] }).map((side) => side.name)).toEqual(["slow"]);
});

test("the pickers show the whole launches and tags among the sides said: one picked is a side more, one taken out a side less", () => {
  const sides = [{ name: "a", targets: ["launch:a"] }, SLOW, { name: "tag:best", targets: ["tag:best"] }];
  expect(wholeSides(sides, "launch")).toEqual(["a"]);
  expect(wholeSides(sides, "tag")).toEqual(["best"]);
  expect(withWhole(sides, "launch", ["a", "b"])).toEqual([...sides, { name: "b", targets: ["launch:b"] }]);
  expect(withWhole(sides, "launch", [])).toEqual([SLOW, { name: "tag:best", targets: ["tag:best"] }]);
  expect(withWhole(sides, "tag", ["best", "new"])).toEqual([...sides, { name: "tag:new", targets: ["tag:new"] }]);
  expect(withWhole(sides, "tag", ["new"])).toEqual([{ name: "a", targets: ["launch:a"] }, SLOW, { name: "tag:new", targets: ["tag:new"] }]);
});

test("what a side's targets name is said in a few words, a file as the bridge read it", () => {
  expect(targetsSay(FAST.targets)).toBe("2 experiments of launch a");
  expect(targetsSay(["experiment:a/x/000", "experiment:b/x/000", "launch:c", "tag:best"])).toBe("1 experiment of launch a + 1 experiment of launch b + launch c + tag best");
  expect(targetsSay(["file:configs/train.yaml"])).toBe("file configs/train.yaml");
  expect(targetsSay(["file:configs/train.yaml", "file:batch.yaml"], new Map([["file:configs/train.yaml", "session_file"], ["file:batch.yaml", "mission_file"]])))
    .toBe("session file configs/train.yaml + mission file batch.yaml");
});
