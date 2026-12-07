import { expect, test } from "vitest";

import {
  difference, differenceSummary, joinTables, markOf, sharedFiles, sharedNames, sharedRange, symmetricRange, toggledMark,
} from "./compare";
import { readCsv } from "./table";
import type { DataSaved } from "./views";

const file = (name: string, iteration: number): DataSaved => ({
  name, iteration, path: `data/${name}/${iteration}.npy`, kind: "tensor", shape: [2], dtype: "float32", columns: null, view: null,
});
const array = (shape: number[], values: number[]) => ({ shape, dtype: "float32", values: Float64Array.from(values) });

test("what two experiments recorded in common, by name and iteration", () => {
  const a = [file("attention", 1), file("attention", 2), file("loss_map", 1)];
  const b = [file("attention", 2), file("attention", 3), file("probe", 1)];
  expect(sharedNames(a, b)).toEqual({ shared: ["attention"], onlyA: ["loss_map"], onlyB: ["probe"] });
  expect(sharedFiles(a, b, "attention").map(([left, right]) => [left.iteration, right.iteration])).toEqual([[2, 2]]);
  expect(sharedFiles(a, b, "loss_map")).toEqual([]);
});

test("A − B of arrays of one shape, and how much they differ", () => {
  const diff = difference(array([2, 2], [1, 2, 3, NaN]), array([2, 2], [1, 0, 5, 1]))!;
  expect(diff.shape).toEqual([2, 2]);
  expect([...diff.values]).toEqual([0, 2, -2, NaN]);
  expect(differenceSummary(diff)).toEqual({ maxAbs: 2, meanAbs: 4 / 3, nonfinite: 1, differing: 2 });
  expect(difference(array([4], [1, 2, 3, 4]), array([2, 2], [1, 2, 3, 4]))).toBeNull();   // shapes differ
});

test("A and B share one scale; a difference is centred on 0", () => {
  expect(sharedRange(array([2], [1, 5]), array([2], [-2, NaN]))).toEqual([-2, 5]);
  expect(symmetricRange(array([2], [-1, 3]))).toEqual([-3, 3]);
  expect(symmetricRange(array([1], [0]))).toEqual([-1, 1]);
});

test("two tables are joined by a column of unique names, numbers with their difference", () => {
  const joined = joinTables(
    readCsv("layer,norm,kind,only_a\nfc1,0.5,linear,x\nfc2,1.5,linear,y\n"),
    readCsv("layer,norm,kind,only_b\nfc2,1.0,linear,z\nfc3,inf,conv,w\n"),
  );
  expect(joined.keyColumn).toBe("layer");
  expect(joined.columns).toEqual([{ name: "norm", numeric: true }, { name: "kind", numeric: false }]);
  expect(joined.rows).toEqual([
    { key: "fc1", a: ["0.5", "linear"], b: [null, null], differences: [null, null] },
    { key: "fc2", a: ["1.5", "linear"], b: ["1.0", "linear"], differences: [0.5, null] },
    { key: "fc3", a: [null, null], b: ["inf", "conv"], differences: [null, null] },
  ]);
  expect([joined.onlyA, joined.onlyB]).toEqual([["only_a"], ["only_b"]]);
});

test("tables without a column of unique names are joined by row number", () => {
  const joined = joinTables(readCsv("kind,n\nlinear,1\nlinear,2\n"), readCsv("kind,n\nlinear,5\n"));
  expect(joined.keyColumn).toBeNull();
  expect(joined.rows.map((row) => [row.key, row.differences[1]])).toEqual([["0", -4], ["1", null]]);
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
