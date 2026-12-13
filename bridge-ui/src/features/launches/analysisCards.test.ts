import { expect, test } from "vitest";

import { analysesAt, analysisCards, coveredOf, groupedProblems } from "./analysisCards";
import type { AnalysisResult } from "./analysisResults";
import { checkpointKey } from "./checkpointSelection";

function result(mission: string, file: string, sourceExperiment: string, iteration: number): AnalysisResult {
  return { mission, experiment: "eval/a/000", row: {} as AnalysisResult["row"], sourceExperiment, iteration, file };
}

const FILES = ["configs/analysis/probe.yaml", "configs/analysis/attention.yaml", "configs/analysis/unused.yaml"];

test("every analysis session file is a card, those analysed with first, the most recently first", () => {
  const cards = analysisCards(FILES, [
    result("eval-old", "configs/analysis/attention.yaml", "lr1", 100),
    result("eval-new", "configs/analysis/probe.yaml", "lr1", 100),
    result("eval-old", "configs/analysis/probe.yaml", "lr2", 200),
  ], ["eval-new", "eval-old"]);
  expect(cards.map((card) => [card.file, card.runnable, card.launches, [...card.covered].sort()])).toEqual([
    ["configs/analysis/probe.yaml", true, ["eval-new", "eval-old"], [checkpointKey("lr1", 100), checkpointKey("lr2", 200)]],
    ["configs/analysis/attention.yaml", true, ["eval-old"], [checkpointKey("lr1", 100)]],
    ["configs/analysis/unused.yaml", true, [], []],
  ]);
});

test("an analysis whose file the repository no longer has as one is a card that cannot run again", () => {
  const cards = analysisCards(["configs/analysis/probe.yaml"], [result("eval-old", "configs/gone.yaml", "lr1", 100)], ["eval-old"]);
  expect(cards.map((card) => [card.file, card.runnable])).toEqual([
    ["configs/gone.yaml", false],
    ["configs/analysis/probe.yaml", true],
  ]);
});

test("a card says how many of the picked checkpoints it analysed, and each checkpoint its analyses", () => {
  const cards = analysisCards(FILES.slice(0, 2), [
    result("eval-new", "configs/analysis/probe.yaml", "lr1", 100),
    result("eval-new", "configs/analysis/attention.yaml", "lr1", 100),
    result("eval-new", "configs/analysis/probe.yaml", "lr1", 200),
  ], ["eval-new"]);
  const probe = cards.find((card) => card.file === "configs/analysis/probe.yaml")!;
  expect(coveredOf(probe, new Set([checkpointKey("lr1", 100), checkpointKey("lr1", 300)]))).toBe(1);
  expect(analysesAt(cards).get(checkpointKey("lr1", 100))?.sort()).toEqual(["configs/analysis/attention.yaml", "configs/analysis/probe.yaml"]);
  expect(analysesAt(cards).get(checkpointKey("lr1", 300))).toBeUndefined();
});

test("problems differing only by their experiment are said once with how many (one of one experiment names it); others each as they are", () => {
  expect(groupedProblems([
    "run/at-2/000: no GPUs",
    "the mission file is not valid",
    "run/at-2/001: no GPUs",
    "run/at-4/000: a missing checkpoint",
    "the mission file is not valid",
  ])).toEqual([
    { message: "no GPUs", experiments: 2 },
    { message: "the mission file is not valid", experiments: 0 },
    { message: "run/at-4/000: a missing checkpoint", experiments: 1 },
  ]);
});
