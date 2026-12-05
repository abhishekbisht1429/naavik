import { expect, test } from "vitest";

import type { Model } from "../../api/models";
import { checkpointsChart, comparesCheckpoints, defaultField, SOURCE_ITERATION } from "./acrossCheckpoints";
import type { Summary } from "./tables";

function record(): Model<"SessionRecordView"> {
  return {
    session_dir: "/x", task: null, variant: {}, extensions: 0, writers: [], attempts: [], rewritten: {},
    problems: [], code: null, config_file: null, note: null, source: null,
  };
}

function accuracy(last: number | null): Model<"MetricSummaryView"> {
  return {
    tag: "acc", last, last_step: 5, best: last, best_step: 5, mean_last_n: null, points: 5, rewritten: 0,
    nonfinite: 0, duration_s: 1,
  };
}

function session(id: string, hyperparameters: Record<string, unknown>, last: number | null): Summary["sessions"][number] {
  return { session_id: id, record: record(), hyperparameters, metrics: last === null ? {} : { acc: accuracy(last) }, group: null };
}

const BASE: Summary = {
  metrics: [{ tag: "acc", direction: "max" }],
  last_n: null,
  fields: ["last", "best"],
  columns: [
    { name: SOURCE_ITERATION, source: "config", seed: false },
    { name: "source optimizer.lr", source: "config", seed: false },
  ],
  sessions: [
    session("a/0", { [SOURCE_ITERATION]: 100, "source optimizer.lr": 0.1 }, 0.4),
    session("a/1", { [SOURCE_ITERATION]: 200, "source optimizer.lr": 0.1 }, 0.6),
    session("b/0", { [SOURCE_ITERATION]: 100, "source optimizer.lr": 0.3 }, 0.5),
    session("b/1", { [SOURCE_ITERATION]: 300, "source optimizer.lr": 0.3 }, null),
  ],
  groups: null,
  seed_keys: [],
  shared: {},
  unknown_config_sessions: [],
  ignored_keys: [],
  sort: null,
  problems: [],
  sources: [],
  tensorboard_command: null,
};

test("only analyses of checkpoints at several iterations are compared across checkpoints", () => {
  expect(comparesCheckpoints(BASE)).toBe(true);
  expect(comparesCheckpoints({ ...BASE, columns: BASE.columns.slice(1) })).toBe(false);
});

test("the value drawn is the mean of the last points when reported, else the last", () => {
  expect(defaultField(BASE)).toBe("last");
  expect(defaultField({ ...BASE, fields: ["last", "best", "mean_last_n"], last_n: 5 })).toBe("mean_last_n");
});

test("each setting is a line over the checkpoint iterations, empty where it analysed none", () => {
  const { data, notes } = checkpointsChart(BASE, "acc", "last", "light");
  expect(data.steps).toEqual([100, 200, 300]);
  expect(data.lines.map((line) => [line.label, line.values])).toEqual([
    ["source optimizer.lr=0.1", [0.4, 0.6, null]],
    ["source optimizer.lr=0.3", [0.5, null, null]],
  ]);
  expect(data.bands).toEqual([]);
  expect(notes).toEqual(["no last of acc: b/1"]);
});

test("with nothing else differing there is one line, named by its tag", () => {
  const summary = { ...BASE, columns: BASE.columns.slice(0, 1), sessions: BASE.sessions.slice(0, 2) };
  const { data } = checkpointsChart(summary, "acc", "best", "light");
  expect(data.lines.map((line) => [line.label, line.values])).toEqual([["acc", [0.4, 0.6]]]);
});

test("a seed group is drawn as its mean with a band of plus and minus its std", () => {
  const stats = (mean: number, std: number | null) => ({ mean, std, min: mean, max: mean, n: 2, nonfinite: 0, missing: 0 });
  const summary: Summary = {
    ...BASE,
    columns: [...BASE.columns, { name: "source session_config.rng_seed", source: "config", seed: true }],
    groups: [
      { name: "G1", hyperparameters: { [SOURCE_ITERATION]: 100, "source optimizer.lr": 0.1 }, members: [], seeds: [],
        stats: [{ tag: "acc", field: "last", stats: stats(0.4, 0.1) }] },
      { name: "G2", hyperparameters: { [SOURCE_ITERATION]: 200, "source optimizer.lr": 0.1 }, members: [], seeds: [],
        stats: [{ tag: "acc", field: "last", stats: stats(0.6, null) }] },
    ],
  };
  const { data } = checkpointsChart(summary, "acc", "last", "light");
  expect(data.lines.map((line) => [line.label, line.values, Boolean(line.unlisted)])).toEqual([
    ["source optimizer.lr=0.1", [0.4, 0.6], false],
    ["source optimizer.lr=0.1 +std", [0.5, 0.6], true],
    ["source optimizer.lr=0.1 -std", [0.4 - 0.1, 0.6], true],
  ]);
  expect(data.bands).toHaveLength(1);
  expect(data.bands[0]).toMatchObject({ upper: 1, lower: 2 });
});

test("analyses without a checkpoint iteration, or repeating another's, are left out and said", () => {
  const summary = {
    ...BASE,
    sessions: [
      ...BASE.sessions.slice(0, 2),
      session("a/again", { [SOURCE_ITERATION]: 100, "source optimizer.lr": 0.1 }, 0.9),
      session("loose", { "source optimizer.lr": 0.1 }, 0.9),
    ],
  };
  const { data, notes } = checkpointsChart(summary, "acc", "last", "light");
  expect(data.lines[0]!.values).toEqual([0.4, 0.6]);
  expect(notes).toEqual([
    "loose: no checkpoint iteration recorded, left out",
    "a/again: same settings and checkpoint iteration as a/0, only a/0 drawn",
  ]);
});
