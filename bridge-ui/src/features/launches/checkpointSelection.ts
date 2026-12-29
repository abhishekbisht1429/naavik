/** Picking a launch's checkpoints: a pick is one experiment's checkpoint at
 * one iteration (its key: `iteration@experiment`); picks become the
 * analysis draft's experiment -> iterations. Picked on `ExperimentTree`,
 * by the latest of each, or by a rule. */

import type { Model } from "../../api/models";
import { type CheckpointRule, type Picks, ruleAdmits } from "../missions/draft";

export type Listed = Model<"MissionCheckpointsView">;

/** A pick's key: one experiment's checkpoint at one iteration. */
export function checkpointKey(experiment: string, iteration: number): string {
  return `${iteration}@${experiment}`;
}

/** The picks as the analysis draft takes them: experiment -> iterations. */
export function picksOf(picked: Set<string>): Picks {
  const picks: Picks = {};
  for (const key of picked) {
    const at = key.indexOf("@");
    const experiment = key.slice(at + 1);
    (picks[experiment] ??= []).push(Number(key.slice(0, at)));
  }
  for (const iterations of Object.values(picks)) iterations.sort((a, b) => a - b);
  return picks;
}

/** `experiment`'s newest checkpoint as a pick; empty when it has none listed. */
export function latestOf(listed: Listed, experiment: string): Set<string> {
  return latestOfEach({ ...listed, experiments: listed.experiments.filter((item) => item.experiment === experiment) });
}

/** Each experiment's newest checkpoint with an iteration, as picks; of `experiments` only, when named. */
export function latestOfEach(listed: Listed, experiments: readonly string[] = []): Set<string> {
  const picked = new Set<string>();
  for (const item of listed.experiments) {
    if (experiments.length > 0 && !experiments.includes(item.experiment)) continue;
    const iterations = item.checkpoints.map((checkpoint) => checkpoint.iteration).filter((value): value is number => value !== null);
    if (iterations.length) picked.add(checkpointKey(item.experiment, Math.max(...iterations)));
  }
  return picked;
}

/** The checkpoints `rule` (a valid one: `ruleProblem`) chooses, as picks:
 * of each experiment in `experiments` (none named: every one), the
 * iterations it has a checkpoint at that the rule admits, then only its
 * newest `rule.latest` of them. Checkpoints without an iteration are never
 * chosen. */
export function matchingRule(listed: Listed, rule: CheckpointRule, experiments: string[] = []): Set<string> {
  const picked = new Set<string>();
  for (const item of listed.experiments) {
    if (experiments.length > 0 && !experiments.includes(item.experiment)) continue;
    const admitted = [...new Set(item.checkpoints.map((checkpoint) => checkpoint.iteration))]
      .filter((iteration): iteration is number => iteration !== null && ruleAdmits(rule, iteration))
      .sort((a, b) => a - b);
    const kept = rule.latest === undefined ? admitted : admitted.slice(-rule.latest);
    for (const iteration of kept) picked.add(checkpointKey(item.experiment, iteration));
  }
  return picked;
}
