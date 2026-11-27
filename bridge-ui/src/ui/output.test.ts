import { expect, test } from "vitest";

import { event } from "../api/testing";
import { foldOutput, KEPT_CHUNKS, NO_OUTPUT } from "./output";

const text = (...texts: string[]) => texts.map((chunk, index) => event("output.text", index, { text: chunk }));

test("output chunks are numbered from the stream's start", () => {
  const first = foldOutput(NO_OUTPUT, { events: text("a", "b"), reset: false });
  const second = foldOutput(first, { events: text("c"), reset: false });
  expect(second).toEqual({ generation: 0, first: 0, chunks: ["a", "b", "c"] });
});

test("only the latest chunks are kept, numbered on", () => {
  const many = Array.from({ length: KEPT_CHUNKS + 4 }, (_, index) => String(index));
  const output = foldOutput(NO_OUTPUT, { events: text(...many), reset: false });
  expect(output.first).toBe(4);
  expect(output.chunks[0]).toBe("4");
  expect(output.chunks).toHaveLength(KEPT_CHUNKS);
});

test("a reset starts a new screen", () => {
  const before = foldOutput(NO_OUTPUT, { events: text("old"), reset: false });
  expect(foldOutput(before, { events: text("new"), reset: true })).toEqual({ generation: 1, first: 0, chunks: ["new"] });
});
