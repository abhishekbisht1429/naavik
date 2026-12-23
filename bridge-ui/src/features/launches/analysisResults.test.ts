import { expect, test } from "vitest";

import type { Model } from "../../api/models";
import type { Summary } from "../comparisons/tables";
import { notRecorded, placeResults } from "./analysisResults";

const TRAIN = "train-1";

function session(
  id: string,
  mission: string,
  task: string | null,
  source: Record<string, unknown> | null,
  more: { file?: string | null; hyperparameters?: Record<string, unknown>; acc?: number } = {},
): Summary["sessions"][number] {
  const record: Model<"SessionRecordView"> = {
    session_dir: `/fetched/${mission}/tasks/${task ?? id}`, task, variant: {}, extensions: 0, writers: [], attempts: [],
    rewritten: {}, problems: [], code: null, config_file: more.file === undefined ? "configs/probe.yaml" : more.file, note: null, source,
  };
  const metrics: Record<string, Model<"MetricSummaryView">> = more.acc === undefined ? {} : {
    acc: { tag: "acc", last: more.acc, last_step: 1, best: more.acc, best_step: 1, mean_last_n: null, points: 1, rewritten: 0, nonfinite: 0, duration_s: 1 },
  };
  return { session_id: id, record, hyperparameters: more.hyperparameters ?? {}, metrics, group: null };
}

const at = (experiment: string, iteration: unknown, mission = TRAIN) => ({ mission, experiment, iteration, checkpoint: "/x" });

function summary(sessions: Summary["sessions"], columns: string[] = []): Summary {
  return {
    metrics: [{ tag: "acc", direction: null }], last_n: null, fields: ["last", "best"],
    columns: columns.map((name) => ({ name, source: "config", seed: false })), sessions, groups: null, seed_keys: [], shared: {},
    unknown_config_sessions: [], ignored_keys: [], sort: null, problems: [], not_here: [], tensorboard_command: null,
    sources: ["eval-old", "eval-older", "eval-oldest", "eval-new", "other"].map((mission) => ({ mission, path: `/fetched/${mission}`, fetched: true, host: null, fetched_at: null })),
  };
}

test("each analysis of the mission is placed at the checkpoint it analysed, with its mission and experiment", () => {
  const { results, notes } = placeResults(summary([
    session("a", "eval-old", "eval/test/000", at("lr1", 100), { acc: 0.5 }),
    session("b", "other", "eval/test/000", at("lr1", 100, "another-training"), { acc: 0.9 }),
  ]), TRAIN);
  expect(results.map((result) => [result.mission, result.experiment, result.sourceExperiment, result.iteration, result.file]))
    .toEqual([["eval-old", "eval/test/000", "lr1", 100, "configs/probe.yaml"]]);
  expect(notes).toEqual([]);
});

test("a session that cannot be placed is said, not guessed", () => {
  const { results, notes } = placeResults(summary([
    session("no-iteration", "eval-old", "eval/test/000", at("lr1", null)),
    session("no-task", "eval-old", null, at("lr1", 100)),
    session("elsewhere", "unknown", "eval/test/001", at("lr1", 100)),
  ]), TRAIN);
  expect(results).toEqual([]);
  expect(notes).toEqual([
    "no-iteration: its record does not say which checkpoint it analysed",
    "no-task: not known as an experiment of an analysis mission",
    "elsewhere: not known as an experiment of an analysis mission",
  ]);
});

test("a session that names no session file takes the one its launch ran; unknown, its launch's own entry", () => {
  const { results } = placeResults(summary([
    session("a", "eval-old", "e/0", at("lr1", 100), { file: null }),
    session("b", "eval-older", "e/0", at("lr1", 200), { file: null }),
    session("c", "eval-oldest", "e/0", at("lr1", 300), { file: null }),
    session("d", "eval-new", "e/0", at("lr1", 400)),
  ]), TRAIN, (mission) => (mission === "eval-old" ? "configs/probe.yaml" : null));
  expect(results.map((result) => [result.mission, result.file])).toEqual([
    ["eval-old", "configs/probe.yaml"],
    ["eval-older", notRecorded("eval-older")],
    ["eval-oldest", notRecorded("eval-oldest")],
    ["eval-new", "configs/probe.yaml"],
  ]);
});
