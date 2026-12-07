import { expect, test } from "vitest";

import { event } from "../../api/testing";
import {
  dataSaved, histogram, imagePixels, recordedNames, sliceOf, suggestedView, viewsFor, type DataSaved,
} from "./views";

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

test("a value is offered the charts that can draw it, and opens as the config's or one chosen from its shape", () => {
  expect(viewsFor(saved({ shape: [] }))).toEqual(["histogram", "table"]);
  expect(viewsFor(saved({ shape: [5] }))).toEqual(["line", "histogram", "table"]);
  expect(viewsFor(saved({ shape: [4, 5] }))).toEqual(["line", "heatmap", "image", "histogram", "table"]);
  expect(viewsFor(saved({ shape: [3, 4, 5] }))).toEqual(["line", "heatmap", "image", "histogram"]);
  expect(viewsFor(saved({ shape: [2, 4, 5] }))).toEqual(["line", "heatmap", "histogram"]);   // 2 channels: no image
  expect(viewsFor(saved({ kind: "table" }))).toEqual(["line", "histogram", "table"]);

  expect(suggestedView(saved({ shape: [5] }))).toBe("line");
  expect(suggestedView(saved({ shape: [4, 5] }))).toBe("heatmap");
  expect(suggestedView(saved({ shape: [3, 4, 5] }))).toBe("image");
  expect(suggestedView(saved({ shape: [2, 4, 5] }))).toBe("heatmap");
  expect(suggestedView(saved({ shape: [] }))).toBe("table");
  expect(suggestedView(saved({ kind: "table" }))).toBe("table");
  expect(suggestedView(saved({ shape: [4, 5], view: "histogram" }))).toBe("histogram");
  expect(suggestedView(saved({ shape: [5], view: "image" }))).toBe("line");               // it cannot draw that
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

test("an array is sliced at its leading axes", () => {
  const array = { shape: [2, 2, 3], dtype: "float32", values: Float64Array.from({ length: 12 }, (_, index) => index) };
  expect(sliceOf(array, [1])).toEqual({ shape: [2, 3], values: Float64Array.from([6, 7, 8, 9, 10, 11]) });
  expect(sliceOf(array, [1, 0])).toEqual({ shape: [3], values: Float64Array.from([6, 7, 8]) });
  expect(sliceOf(array, [5, 9]).values).toEqual(Float64Array.from([9, 10, 11]));          // held to the last index
});

test("a histogram counts the finite values in equal bins and says how many others there were", () => {
  expect(histogram([0, 1, 2, 3, 4, NaN, Infinity], 2)).toEqual({ edges: [0, 2, 4], counts: [2, 3], nonfinite: 2 });
  expect(histogram([5, 5], 10)).toEqual({ edges: [4.5, 5.5], counts: [2], nonfinite: 0 });
  expect(histogram([NaN], 10)).toEqual({ edges: [], counts: [], nonfinite: 1 });
});

test("an image's pixels: uint8 as is, other types scaled from least to greatest, NaN black", () => {
  const grey = imagePixels({ shape: [1, 2], dtype: "uint8", values: Float64Array.from([0, 128]) })!;
  expect([...grey.rgba]).toEqual([0, 0, 0, 255, 128, 128, 128, 255]);
  expect(grey.scale).toEqual([0, 255]);
  const scaled = imagePixels({ shape: [3, 1, 2], dtype: "float32", values: Float64Array.from([-1, 1, -1, NaN, 1, -1]) })!;
  expect([scaled.width, scaled.height, scaled.scale]).toEqual([2, 1, [-1, 1]]);
  expect([...scaled.rgba]).toEqual([0, 0, 255, 255, 255, 0, 0, 255]);
  expect(imagePixels({ shape: [2, 1, 1], dtype: "float32", values: Float64Array.from([0, 1]) })).toBeNull();
});
