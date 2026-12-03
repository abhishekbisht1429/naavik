import { expect, test } from "vitest";

import { side } from "./RunDiffPage";
import { disagreement, launchOf, pick, type Run } from "./launch";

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

const run = (run_id: string, state: string, attempt: number | null = 1, task = "e"): Run => ({
  run_id, state, started: "2026-12-03T00:00:00Z", host: null, code: null, launch: attempt === null ? {} : { task, attempt },
});

test("a run says its experiment and attempt, when it is a mission's", () => {
  expect(launchOf(run("a", "done", 2))).toEqual({ task: "e", attempt: 2 });
  expect(launchOf(run("a", "done", null))).toEqual({ task: null, attempt: null });
});

test("an ended experiment and its last attempt's run may disagree about the outcome", () => {
  const ended = (state: string, active = false) => ({ state, attempt: 2, active });
  expect(disagreement(ended("failed"), [run("b", "done", 2), run("a", "failed", 1)])).toMatch(/failed.* b says done/);
  expect(disagreement(ended("done"), [run("b", "interrupted", 2)])).toMatch(/b says interrupted/);
  expect(disagreement(ended("done"), [run("b", "done", 2), run("a", "failed", 2)])).toBeNull();  // the last run of it counts
  expect(disagreement(ended("failed"), [run("b", "failed", 2)])).toBeNull();
  expect(disagreement(ended("cancelled"), [run("b", "interrupted", 2)])).toBeNull();
  expect(disagreement(ended("done"), [run("b", "unknown", 2), run("a", "failed", 1)])).toBeNull();
  expect(disagreement(ended("running", true), [run("b", "done", 2)])).toBeNull();
});
