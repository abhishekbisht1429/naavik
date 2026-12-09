/** A mission's checkpoints as a grid: a row per training iteration any
 * experiment saved a checkpoint at, a column per experiment. Columns may be
 * grouped by one varied setting (a sweep over `lr × batch_size` grouped by
 * `lr`): the group's value heads its columns, which then name only the other
 * settings. A pick is one experiment's checkpoint at one iteration (its
 * key: `iteration@experiment`); a column, row or group picks every
 * checkpoint in it. Picks become the analysis draft's experiment ->
 * iterations. */

import type { Model } from "../../api/models";
import { addressLabel, type CheckpointRule, type MissionAddress, type Picks, ruleAdmits, valueText } from "../missions/draft";

export type Listed = Model<"MissionCheckpointsView">;
type Checkpoint = Model<"CheckpointView">;
type Listing = Listed["experiments"][number];

/** A pick's key: one experiment's checkpoint at one iteration. */
export function pickKey(experiment: string, iteration: number): string {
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

/** Each experiment's newest checkpoint with an iteration. */
/** `experiment`'s newest checkpoint as a pick; empty when it has none listed. */
export function latestOf(listed: Listed, experiment: string): Set<string> {
  return latestOfEach({ ...listed, experiments: listed.experiments.filter((item) => item.experiment === experiment) });
}

export function latestOfEach(listed: Listed): Set<string> {
  const picked = new Set<string>();
  for (const item of listed.experiments) {
    const iterations = item.checkpoints.map((checkpoint) => checkpoint.iteration).filter((value): value is number => value !== null);
    if (iterations.length) picked.add(pickKey(item.experiment, Math.max(...iterations)));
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
    for (const iteration of kept) picked.add(pickKey(item.experiment, iteration));
  }
  return picked;
}

interface Setting {
  label: string;
  value: string;
}

function settingsOf(item: Listing): Setting[] {
  return item.variant.map((entry) => ({ label: addressLabel(entry.address as MissionAddress), value: valueText(entry.value) }));
}

function settingsText(settings: Setting[]): string {
  return settings.map((setting) => `${setting.label}=${setting.value}`).join(", ");
}

export interface GridColumn {
  experiment: string;
  /** Its settings, but the one its columns are grouped by. */
  settings: string;
  /** The grouping setting's `label=value`; null when not grouped. */
  group: string | null;
  /** Its checkpoints with an iteration, by iteration. */
  at: Map<number, Checkpoint>;
  /** How many of its checkpoints have no iteration (cannot be picked). */
  unknown: number;
}

export interface Grid {
  /** Every iteration a checkpoint was saved at, increasing. */
  iterations: number[];
  columns: GridColumn[];
  /** Consecutive columns of one group: its `label=value` and how many. */
  groups: { group: string; span: number }[];
}

/** The settings that differ between the experiments listed: what columns
 * can be grouped by. */
export function groupableSettings(listed: Listed): string[] {
  const values = new Map<string, Set<string>>();
  for (const item of listed.experiments) {
    for (const setting of settingsOf(item)) {
      if (!values.has(setting.label)) values.set(setting.label, new Set());
      values.get(setting.label)!.add(setting.value);
    }
  }
  return [...values].filter(([, seen]) => seen.size > 1).map(([label]) => label);
}

/** The grid, its columns grouped by `groupBy` (a setting's label) or not;
 * `alsoAt`: iterations with a row though no checkpoint is listed there (an
 * analysed checkpoint since deleted, say). */
export function checkpointGrid(listed: Listed, groupBy: string | null, alsoAt: number[] = []): Grid {
  const columns: GridColumn[] = listed.experiments.map((item) => {
    const settings = settingsOf(item);
    const grouping = groupBy === null ? undefined : settings.find((setting) => setting.label === groupBy);
    const at = new Map<number, Checkpoint>();
    for (const checkpoint of item.checkpoints) if (checkpoint.iteration !== null) at.set(checkpoint.iteration, checkpoint);
    return {
      experiment: item.experiment,
      settings: settingsText(settings.filter((setting) => setting !== grouping)),
      group: groupBy === null ? null : grouping ? `${grouping.label}=${grouping.value}` : `${groupBy} not set`,
      at,
      unknown: item.checkpoints.filter((checkpoint) => checkpoint.iteration === null).length,
    };
  });
  if (groupBy !== null) {
    // Stable: experiments keep their order within a group, groups their first appearance.
    const first = new Map<string, number>();
    columns.forEach((column, index) => {
      if (!first.has(column.group!)) first.set(column.group!, index);
    });
    columns.sort((a, b) => first.get(a.group!)! - first.get(b.group!)!);
  }
  const groups: Grid["groups"] = [];
  for (const column of columns) {
    const last = groups.at(-1);
    if (column.group === null) continue;
    if (last && last.group === column.group) last.span += 1;
    else groups.push({ group: column.group, span: 1 });
  }
  const iterations = [...new Set([...columns.flatMap((column) => [...column.at.keys()]), ...alsoAt])].sort((a, b) => a - b);
  return { iterations, columns, groups };
}

/** The picks a set of columns holds at a set of iterations. */
export function keysIn(columns: GridColumn[], iterations: number[]): string[] {
  return columns.flatMap((column) => iterations.filter((iteration) => column.at.has(iteration)).map((iteration) => pickKey(column.experiment, iteration)));
}

/** Picked keys with `keys` all added, or all taken out when every one of
 * them is picked already. */
export function toggled(picked: Set<string>, keys: string[]): Set<string> {
  const next = new Set(picked);
  const every = keys.length > 0 && keys.every((key) => picked.has(key));
  for (const key of keys) {
    if (every) next.delete(key);
    else next.add(key);
  }
  return next;
}

/** How much of `keys` is picked: all, some or none (none when empty). */
export function pickedState(picked: Set<string>, keys: string[]): "all" | "some" | "none" {
  const count = keys.filter((key) => picked.has(key)).length;
  return count === 0 ? "none" : count === keys.length ? "all" : "some";
}
