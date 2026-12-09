import { expect, test } from "vitest";

import { event } from "../../api/testing";
import { dataSaved, recordedNames, type DataSaved } from "./views";

function saved(more: Partial<DataSaved> = {}): DataSaved {
  return { name: "attention", iteration: 1, path: "data/attention/1.npy", kind: "tensor", shape: [2, 3], dtype: "float32", columns: null, view: null, ...more };
}

test("a session.data_saved event is read; another event or a broken one is not", () => {
  expect(dataSaved(event("session.data_saved", 4, {
    name: "layers", iteration: 10, path: "data/layers/10.csv", kind: "table", shape: [2, 3], dtype: null, columns: ["a", "b", "c"], view: "line",
  }))).toEqual({ name: "layers", iteration: 10, path: "data/layers/10.csv", kind: "table", shape: [2, 3], dtype: null, columns: ["a", "b", "c"], view: "line" });
  expect(dataSaved(event("session.metrics", 5, { iteration: 1 }))).toBeNull();
  expect(dataSaved(event("session.data_saved", 6, { name: "x", iteration: 1, path: "p", kind: "picture" }))).toBeNull();
});

test("a tensor stored when tensors were named arrays is read as a tensor", () => {
  expect(dataSaved(event("session.data_saved", 7, {
    name: "attention", iteration: 2, path: "data/attention/2.npy", kind: "array", shape: [2], dtype: "float32",
  }))?.kind).toBe("tensor");
});

test("each name lists its files by iteration, an iteration recorded again as its latest file", () => {
  const names = recordedNames([
    saved({ iteration: 2, path: "data/attention/2.npy" }),
    saved({ name: "layers", kind: "table", iteration: 1, path: "data/layers/1.csv" }),
    saved({ iteration: 1, path: "data/attention/1.npy", shape: [2, 3] }),
    saved({ iteration: 1, path: "data/attention/1.npy", shape: [9, 9] }),               // resumed and recorded again
  ]);
  expect(names.map(({ name, files }) => [name, files.map((file) => [file.iteration, file.shape])])).toEqual([
    ["attention", [[1, [9, 9]], [2, [2, 3]]]],
    ["layers", [[1, [2, 3]]]],
  ]);
});
