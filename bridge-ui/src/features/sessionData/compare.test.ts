import { expect, test } from "vitest";

import { markOf, sharedFiles, sharedNames, toggledMark } from "./compare";
import type { DataSaved } from "./views";

const file = (name: string, iteration: number): DataSaved => ({
  name, iteration, path: `data/${name}/${iteration}.npy`, kind: "tensor", shape: [2], dtype: "float32", columns: null, view: null,
});

test("what two experiments recorded in common, by name and iteration", () => {
  const a = [file("attention", 1), file("attention", 2), file("loss_map", 1)];
  const b = [file("attention", 2), file("attention", 3), file("probe", 1)];
  expect(sharedNames(a, b)).toEqual({ shared: ["attention"], onlyA: ["loss_map"], onlyB: ["probe"] });
  expect(sharedFiles(a, b, "attention").map(([left, right]) => [left.iteration, right.iteration])).toEqual([[2, 2]]);
  expect(sharedFiles(a, b, "loss_map")).toEqual([]);
});

test("two results are marked as A then B; a third replaces B; marking again unmarks", () => {
  const [x, y, z] = ["x", "y", "z"].map((experiment) => ({ mission: "eval", experiment }));
  let marked = toggledMark([], x!);
  marked = toggledMark(marked, y!);
  expect([markOf(marked, x!), markOf(marked, y!), markOf(marked, z!)]).toEqual(["A", "B", null]);
  marked = toggledMark(marked, z!);
  expect(marked).toEqual([x, z]);
  expect(toggledMark(marked, x!)).toEqual([z]);
});
