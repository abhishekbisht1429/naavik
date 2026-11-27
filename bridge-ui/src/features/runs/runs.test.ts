import { expect, test } from "vitest";

import { side } from "./RunDiffPage";
import { pick } from "./RunsPage";

test("at most two runs are picked to compare, the earliest dropped", () => {
  expect(pick([], "a")).toEqual(["a"]);
  expect(pick(["a", "b"], "c")).toEqual(["b", "c"]);
  expect(pick(["a", "b"], "a")).toEqual(["b"]);
});

test("a change's side is its value, or that its key is absent", () => {
  const change = { key: "lr", left: 0.1, right: "", in_left: true, in_right: true };
  expect([side(change, "left"), side(change, "right")]).toEqual(["0.1", '""']);
  expect(side({ ...change, in_right: false }, "right")).toBe("(absent)");
});
