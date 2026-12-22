import { expect, test } from "vitest";

import { readNpy } from "./npy";
import { npyBytes } from "./testing";

const read = (name: Parameters<typeof npyBytes>[0]) => {
  const array = readNpy(npyBytes(name));
  return { shape: array.shape, dtype: array.dtype, values: [...array.values] };
};

test("an array numpy wrote is read with its shape, element type and values in row order", () => {
  expect(read("float32C")).toEqual({ shape: [2, 3], dtype: "float32", values: [0, 1, 2, 3, 4, 5] });
  expect(read("float64F")).toEqual({ shape: [2, 3], dtype: "float64", values: [0, 1, 2, 3, 4, 5] }); // stored column-major
  expect(read("int64")).toEqual({ shape: [3], dtype: "int64", values: [1, -2, 3] });
  expect(read("bool")).toEqual({ shape: [2], dtype: "bool", values: [1, 0] });
  expect(read("scalar")).toEqual({ shape: [], dtype: "float32", values: [7] });
  expect(read("uint8")).toEqual({ shape: [1, 2], dtype: "uint8", values: [0, 255] });
  const half = read("float16");
  expect(half.values.slice(0, 2)).toEqual([1.5, -2]);
  expect(half.values[2]).toBeNaN();
});

test("what is not read is said, not guessed", () => {
  expect(() => readNpy(npyBytes("bigEndian"))).toThrow(">f4 is not read here");
  expect(() => readNpy(new TextEncoder().encode("layer,norm\n").buffer)).toThrow("not an .npy file");
  expect(() => readNpy(npyBytes("float32C").slice(0, 140))).toThrow("the .npy file is cut");
});
