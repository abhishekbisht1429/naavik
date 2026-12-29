import { expect, test } from "vitest";

import type { StreamBatch } from "../../api/stream";
import type { TreeRuns } from "./experimentTree";
import { foldProgress, progressMarks, progressText, type RunProgress, runState, treeProgressOf, unlistedSaved, withProgress, withStages } from "./runProgress";

const said = (over: Partial<RunProgress> = {}): RunProgress => ({
  experiment: "r/000", iteration: 40, per_second: 2, max_iterations: 100, checkpoints: [], stopping: null, finished: null, ...over,
});

test("a run's state: how it ended by its own events, else by its scheduler; running once it says anything; queued before", () => {
  expect(runState(undefined, "pending")).toBe("queued");
  expect(runState(undefined, "not submitted yet")).toBe("queued");
  expect(runState(undefined)).toBe("queued");
  expect(runState(undefined, "running")).toBe("running");                         // its scheduler runs it, nothing said yet
  expect(runState(said(), "running")).toBe("running");
  expect(runState(said())).toBe("running");
  expect(runState(said({ iteration: null }), "pending")).toBe("queued");          // a session folder, nothing run yet
  expect(runState(said({ stopping: "requested" }), "running")).toBe("stopping");
  expect(runState(said({ finished: "ok" }), "running")).toBe("completed");        // its own word first
  expect(runState(said({ finished: "failed" }))).toBe("failed");
  expect(runState(said({ finished: "interrupted" }))).toBe("cancelled");
  expect(runState(undefined, "done")).toBe("completed");
  expect(runState(said(), "failed (exit 1)")).toBe("failed");                     // died without saying so
  expect(runState(undefined, "ended without a record")).toBe("failed");
  expect(runState(said(), "cancelled")).toBe("cancelled");
});

test("the stream's events fold into each run's latest progress", () => {
  const batch = (...events: { type: string; data: unknown }[]) => ({ events, reset: false }) as unknown as StreamBatch;
  const first = foldProgress(new Map(), batch(
    { type: "writer.opened", data: {} },
    { type: "launch.run_progress", data: said() },
    { type: "launch.run_progress", data: said({ experiment: "r/001", iteration: 5 }) },
  ));
  const next = foldProgress(first, batch({ type: "launch.run_progress", data: said({ iteration: 60, checkpoints: [50] }) }));
  expect([...next.keys()].sort()).toEqual(["r/000", "r/001"]);
  expect(next.get("r/000")).toMatchObject({ iteration: 60, checkpoints: [50] });
  expect(first.get("r/000")?.iteration).toBe(40);                                   // not changed in place
});

const x = (iteration: number) => 10 + iteration;                                    // 0..100 -> 10..110
const marks = (over: Partial<RunProgress>, scheduled?: string, extent: [number, number] = [10, 110]) =>
  progressMarks(treeProgressOf(said(over), scheduled), x, extent);

test("a running run's line grows to its iteration toward a dim tick at its last one", () => {
  expect(marks({})).toEqual({ line: [10, 50], pulse: false, tick: 110, end: null });
  expect(marks({ max_iterations: null })).toEqual({ line: [10, 50], pulse: true, tick: null, end: null });   // no total: it pulses
  expect(marks({ iteration: 80 }, undefined, [40, 70])).toMatchObject({ line: [40, 70], tick: null, pulse: false });  // cut where shown
});

test("a queued run shows only its tick; one that stopped short its marker where it stopped; a completed one none", () => {
  expect(progressMarks(treeProgressOf(undefined, "pending"), x, [10, 110])).toEqual({ line: null, pulse: false, tick: null, end: null });
  expect(marks({ iteration: null }, "pending")).toEqual({ line: null, pulse: false, tick: 110, end: null });
  expect(marks({ iteration: 100, finished: "ok" })).toEqual({ line: [10, 110], pulse: false, tick: null, end: null });
  expect(marks({ iteration: 97, finished: "ok" }).line).toEqual([10, 110]);                                  // its total reached
  expect(marks({ finished: "failed" })).toEqual({ line: [10, 50], pulse: false, tick: null, end: { marker: "failed", x: 50 } });
  expect(marks({ finished: "interrupted" }).end).toEqual({ marker: "cancelled", x: 50 });
  expect(progressMarks(treeProgressOf(undefined, "cancelled"), x, [10, 110]).end).toBeNull();               // never said how far: nowhere to mark
  expect(marks({ finished: "failed" }, undefined, [60, 110]).end).toBeNull();                               // not where shown
});

test("a row says its run's progress in words", () => {
  expect(progressText("r/000", treeProgressOf(said()))).toBe("r/000: running at iteration 40 of 100");
  expect(progressText("r/000", treeProgressOf(said({ max_iterations: null })))).toBe("r/000: running at iteration 40");
  expect(progressText("r/000", treeProgressOf(said({ finished: "ok", iteration: 100 })))).toBe("r/000: completed (100 iterations)");
  expect(progressText("r/000", treeProgressOf(undefined, "pending"))).toBe("r/000: queued");
  expect(progressText("r/000", treeProgressOf(said({ stopping: "requested" })))).toBe("r/000: stopping at iteration 40 of 100");
});

test("a run whose state is a later attempt's says which; the launch's own attempt says none", () => {
  expect(progressText("r/000", treeProgressOf(said(), undefined, 3))).toBe("r/000: running at iteration 40 of 100 (attempt 3)");
  expect(progressText("r/000", treeProgressOf(undefined, "failed (exit 1)", 1))).toBe("r/000: failed");
  const runs: TreeRuns = {
    name: "launch", names: new Map(), seeds: new Set(), keptAs: "launch",
    runs: ["r/000", "r/001"].map((run) => ({ run, values: new Map(), checkpoints: [] })),
  };
  const made = withProgress(runs, new Map(), new Map([["r/000", "running"], ["r/001", "failed"]]), new Map([["r/000", 2], ["r/001", 1]]));
  expect(made.runs.map((run) => run.progress?.attempt)).toEqual([2, undefined]);
});

test("the tree's runs get their progress, and a ring at a checkpoint said saved but not listed yet", () => {
  const listed = (iteration: number) => ({ iteration, total_iterations: 8, path: `/p/${iteration}` });
  const runs: TreeRuns = {
    name: "launch", names: new Map(), seeds: new Set(), keptAs: "launch",
    runs: ["r/000", "r/001", "r/002", "r/003"].map((run) => ({ run, values: new Map(), checkpoints: [listed(2)] })),
  };
  const progress = new Map([["r/000", said({ experiment: "r/000", iteration: 5, max_iterations: 8, checkpoints: [2, 4] })]]);
  const scheduled = new Map([["r/000", "running"], ["r/001", "pending"], ["r/002", "done"]]);
  const made = withProgress(runs, progress, scheduled);
  const [running, queued, ended, unknown] = made.runs;
  expect(running!.progress).toEqual({ state: "running", iteration: 5, total: 8, perSecond: 2 });
  expect(running!.checkpoints.map((checkpoint) => [checkpoint.iteration, checkpoint.path])).toEqual([[2, "/p/2"], [4, undefined]]);
  expect(queued!.progress?.state).toBe("queued");
  expect(ended!.progress).toEqual({ state: "completed", iteration: null, total: null, perSecond: null });   // its scheduler's word
  expect(unknown!.progress).toBeUndefined();              // not known to its scheduler either
  expect(unlistedSaved(made)).toBe(1);
  expect(unlistedSaved(runs)).toBe(0);
});

test("a resumed run stands as its new attempt does, not as its last one ended", () => {
  const before = said({ finished: "interrupted", stopping: "interrupted", attempt: 1 });     // attempt 1's end, attempt 2 not started
  expect(runState(before, "pending", 2)).toBe("queued");
  expect(runState(before, "running", 2)).toBe("running");          // its job runs, its session not yet started
  expect(runState(before, "failed (exit 1)", 2)).toBe("failed");   // ended before it said anything
  expect(runState(said({ finished: "interrupted" }), "pending", 2)).toBe("cancelled");   // events that name no attempt: their word first, as ever
  expect(runState(before, "interrupted", 1)).toBe("cancelled");    // the same attempt: its own word first, as ever

  const started = said({ iteration: 40, attempt: 2 });
  expect(runState(started, "interrupted", 1)).toBe("running");     // its status not read again since the resume
  expect(runState(said({ finished: "ok", attempt: 2 }), "interrupted", 1)).toBe("completed");
  expect(runState(said({ finished: "failed", attempt: 2 }), "running", 2)).toBe("failed");

  expect(treeProgressOf(before, "pending", 2)).toMatchObject({ state: "queued", iteration: 40, attempt: 2 });
  expect(treeProgressOf(started, "interrupted", 1).attempt).toBe(2);   // the later attempt is the one marked
  // Waiting for its new attempt, it keeps the line its last one drew, and no marker of how that one ended.
  expect(progressMarks(treeProgressOf(before, "pending", 2), x, [10, 110])).toEqual({ line: [10, 50], pulse: false, tick: 110, end: null });
});

test("a run that will never start failed, and one whose scheduler state says nothing is not drawn as queued", () => {
  for (const state of ["not started", "refused"]) expect(runState(undefined, state)).toBe("failed");
  const runs: TreeRuns = {
    name: "launch", names: new Map(), seeds: new Set(), keptAs: "launch",
    runs: ["r/000", "r/001", "r/002"].map((run) => ({ run, values: new Map(), checkpoints: [] })),
  };
  const progress = new Map([["r/002", said({ experiment: "r/002", iteration: 5 })]]);
  const made = withProgress(runs, progress, new Map([["r/000", "unknown"], ["r/001", "cancel failed"], ["r/002", "unknown"]]));
  expect(made.runs.slice(0, 2).map((run) => run.progress)).toEqual([undefined, undefined]);   // no status: not known
  expect(made.runs[2]!.progress?.state).toBe("running");                                      // its own events say
});

test("runs drawn by stage: each one's place on its strip and what it runs, the strip they share named once", () => {
  const plan = { iterations: 100, epochs: 1, setup: ["trained_model"], pre_iteration: [], steps: ["forward", "scores"], post_iteration: ["recorder"], teardown: [] };
  const runs: TreeRuns = {
    name: "launch", names: new Map(), seeds: new Set(), keptAs: "launch",
    runs: ["a/000", "a/001", "a/002", "a/003", "a/004"].map((run) => ({ run, values: new Map(), checkpoints: [] })),
  };
  const progress = new Map([
    ["a/000", said({ experiment: "a/000", iteration: 57, phase: "step", component: "scores", plan })],
    ["a/001", said({ experiment: "a/001", iteration: 0, phase: "setup", component: "trained_model", plan, finished: "failed" })],
    ["a/002", said({ experiment: "a/002", iteration: 100, plan, finished: "ok" })],
    ["a/004", said({ experiment: "a/004", iteration: 40, max_iterations: 100 })],              // said no plan: by its iteration
  ]);
  const staged = withStages(withProgress(runs, progress, new Map([["a/003", "pending"]])), progress);
  const stages = staged.runs.runs.map((run) => run.progress?.stage);
  expect(stages.map((stage) => stage?.said)).toEqual([
    "batch 57 of 100 · scores", "failed in setup: trained_model", "done", "queued", "iteration 40 of 100",
  ]);
  expect(stages[0]!.position).toBeGreaterThan(0.1);
  expect(stages[0]!.position).toBeLessThan(0.9);
  expect(stages[1]!.position).toBeLessThan(0.1);
  expect([stages[2]!.position, stages[3]!.position, stages[4]!.position]).toEqual([1, null, 0.4]);
  expect(staged.strip?.milestones.map((each) => each.label)).toEqual(["setup", "pass over the data", "wrap-up"]);
  expect(progressText("a/001", staged.runs.runs[1]!.progress!)).toBe("a/001: failed in setup: trained_model");

  // Plans that differ (another file's steps) share no strip; nor do runs that said none yet.
  const other = new Map([...progress, ["a/002", said({ experiment: "a/002", plan: { ...plan, steps: ["rollout"] } })]]);
  expect(withStages(withProgress(runs, other, new Map()), other).strip).toBeNull();
  expect(withStages(withProgress(runs, new Map(), new Map([["a/000", "pending"]])), new Map()).strip).toBeNull();
});
