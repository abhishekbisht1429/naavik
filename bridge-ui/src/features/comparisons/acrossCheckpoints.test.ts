import { expect, test } from "vitest";

import type { Model } from "../../api/models";
import { comparesCheckpoints, defaultField, drawnHeader, fieldsDrawn, MEAN_OF_ALL, SOURCE_ITERATION } from "./acrossCheckpoints";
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
  sources: [], not_here: [],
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

test("the mean of all of a session's values can be drawn too, after what the summary reports", () => {
  expect(fieldsDrawn(BASE)).toEqual(["last", "best", MEAN_OF_ALL]);
  expect(fieldsDrawn({ ...BASE, fields: ["last", "best", "mean_last_n"], last_n: 5 }).map((field) => drawnHeader("", field, 5)))
    .toEqual(["last", "best", "mean5", "mean of all"]);
  expect([drawnHeader("acc", "best", null), drawnHeader("acc", MEAN_OF_ALL, null)]).toEqual(["acc best", "acc mean of all"]);
});
