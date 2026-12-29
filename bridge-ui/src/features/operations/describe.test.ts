import { expect, test } from "vitest";

import { event } from "../../api/testing";
import { followedAt, foldLog, KEPT_LINES, type Result, resultLines, type Summary, summaryLines } from "./describe";

test("a summary says what it would do; a fetch adds how much, a sync each host", () => {
  const resume = { kind: "resume", mission: "m", attempt: 2, would_do: ["attempt 2", "a from its checkpoint"], chosen: [], skipped: [] };
  expect(summaryLines(resume as Summary)).toEqual(["attempt 2", "a from its checkpoint"]);
  expect(summaryLines({ ...resume, notes: ["1 other experiment of this launch is still queued or running, and not touched"] } as Summary)).toEqual([
    "attempt 2", "a from its checkpoint", "1 other experiment of this launch is still queued or running, and not touched"]);
  const fetch = {
    kind: "fetch", mission: "m", would_do: ["into here"], results_here: null, destination: "here",
    files: 3, total_bytes: 3 * 1024 * 1024, bytes_to_fetch: 1024 * 1024, present: 1, present_bytes: 2048,
  };
  expect(summaryLines(fetch as Summary)).toEqual([
    "into here",
    "3 files, 1.0 MiB to fetch of 3.0 MiB (1 here already, 2.0 KiB)",
  ]);
  expect(summaryLines({ ...fetch, present: 0 } as Summary)[1]).toBe("3 files, 1.0 MiB to fetch of 3.0 MiB");
  expect(summaryLines({ kind: "sync", mission: null, hosts: ["a", "b"] })).toEqual(["sync the runs of a", "sync the runs of b"]);
});

test("a result says what was done, for every kind", () => {
  expect(resultLines({ kind: "resume", attempt: 3, experiments: ["a", "b"] })).toEqual(["attempt 3: 2 experiments resubmitted"]);
  expect(resultLines({ kind: "cancel", jobs: [{}] as never })).toEqual(["1 job asked to stop"]);
  expect(resultLines({ kind: "cancel", jobs: [{}, {}] as never })).toEqual(["2 jobs asked to stop"]);
  const fetched = { kind: "fetch" as const, files: 4, fetched: 2, bytes: 512, verified: {}, index: "here/index.json" };
  expect(resultLines({ ...fetched, bad_checkpoints: 0 })).toEqual(["2 of 4 files fetched (512 B) into here/index.json"]);
  expect(resultLines({ ...fetched, bad_checkpoints: 1 })[1]).toBe("1 checkpoints failed verification");
  expect(
    resultLines({ kind: "sync", hosts: [{ host: "a", outcome: "copied", error: null }, { host: "b", outcome: "failed", error: "refused" }] } as never),
  ).toEqual(["a: copied", "b: failed (refused)"]);
  const launched = { kind: "launch" as const, mission: "m1", submitted: true, status: "submitted", error: null, notes: ["n"] };
  expect(resultLines(launched)).toEqual(["mission m1 submitted", "n"]);
  expect(resultLines({ ...launched, submitted: false, status: "staged", error: "over the limit", notes: [] })).toEqual([
    "mission m1 not submitted (staged)",
    "over the limit",
  ]);
});

test("a log keeps what the action reported and how it ended, the latest lines only", () => {
  const first = foldLog([], {
    events: [
      event("operation.progress", 1, { text: "checking" }),
      event("writer.opened", 2),
      event("operation.warning", 3, { text: "slow" }),
      event("operation.finished", 4, { state: "succeeded" }),
    ],
    reset: false,
  });
  expect(first.map((line) => [line.level, line.text])).toEqual([
    ["progress", "checking"],
    ["warning", "slow"],
    ["finished", "finished: succeeded"],
  ]);
  const many = Array.from({ length: KEPT_LINES + 5 }, (_, seq) => event("operation.info", seq, { text: `${seq}` }));
  const kept = foldLog(first, { events: many, reset: false });
  expect(kept).toHaveLength(KEPT_LINES);
  expect(kept.at(-1)?.text).toBe(`${KEPT_LINES + 4}`);
  expect(foldLog(first, { events: [event("operation.note", 9, { text: "again" })], reset: true })).toEqual([
    { key: "1:9", level: "note", text: "again" },
  ]);
});

test("an operation is followed where what it acted on is: its one experiment, its mission, or the run records", () => {
  const launch = {
    kind: "launch",
    mission: null,
    session_file: "s.yaml",
    mission_file: null,
    host: "local",
    experiment: "base",
    experiments: ["base"],
    would_do: [],
    notes: [],
  } as unknown as Summary;
  const launched: Result = {
    kind: "launch" as const,
    mission: "m-1",
    submitted: true,
    status: "ok",
    error: null,
    notes: [],
  };
  expect(
    followedAt({ mission: null, summary: launch, result: launched }),
  ).toEqual([
    { page: "experiment", mission: "m-1", experiment: "base" },
    { page: "mission", mission: "m-1" },
  ]);
  const many = {
    ...launch,
    experiment: null,
    experiments: ["a", "b"],
  } as unknown as Summary;
  expect(
    followedAt({ mission: null, summary: many, result: launched }),
  ).toEqual([{ page: "mission", mission: "m-1" }]);
  expect(
    followedAt({
      mission: null,
      summary: launch,
      result: { ...launched, submitted: false },
    }),
  ).toEqual([]);
  expect(followedAt({ mission: null, summary: launch, result: null })).toEqual(
    [],
  );

  const resume = {
    kind: "resume",
    mission: "m",
    attempt: 2,
    would_do: [],
    chosen: [],
    skipped: [],
  } as unknown as Summary;
  expect(
    followedAt({
      mission: "m",
      summary: resume,
      result: { kind: "resume", attempt: 2, experiments: ["x"] },
    })[0],
  ).toEqual({
    page: "experiment",
    mission: "m",
    experiment: "x",
  });
  expect(
    followedAt({
      mission: "m",
      summary: resume,
      result: {
        kind: "extend",
        attempt: 2,
        experiments: ["x", "y"],
        overrides: [],
      },
    }),
  ).toEqual([{ page: "mission", mission: "m" }]);
  // Running, or a cancel: its mission.
  expect(followedAt({ mission: "m", summary: resume, result: null })).toEqual([
    { page: "mission", mission: "m" },
  ]);
  expect(
    followedAt({
      mission: "m",
      summary: resume,
      result: { kind: "cancel", jobs: [] },
    }),
  ).toEqual([{ page: "mission", mission: "m" }]);
  const sync = {
    kind: "sync",
    mission: null,
    hosts: ["a"],
  } as unknown as Summary;
  expect(
    followedAt({
      mission: null,
      summary: sync,
      result: { kind: "sync", hosts: [] },
    }),
  ).toEqual([]);
  expect(followedAt({ mission: null, summary: sync, result: null })).toEqual(
    [],
  );
});
