/** The overview's bottom, pure: what each setting does (a panel per setting:
 * the configurations that differ only in it, paired, and which value wins
 * the pairs) and every experiment (parallel coordinates: an axis per launch,
 * setting and the outcome, a line per experiment). */

import { niceTicks } from "../../../ui/axis";
import type { TreeRuns } from "../../launches/experimentTree";
import { configurationOf, configurationRuns, FILE_LEVEL } from "./configurationTree";
import { type Overview, scoring, settingNames, startNames, valueText } from "./overview";

/** Values in order: numbers by size, then the rest as written, naturally. */
export function orderedValues(values: readonly unknown[]): unknown[] {
  const seen = new Map<string, unknown>();
  for (const value of values) if (!seen.has(JSON.stringify(value ?? null))) seen.set(JSON.stringify(value ?? null), value);
  return [...seen.values()].sort((a, b) => {
    if (typeof a === "number" && typeof b === "number") return a - b;
    if (typeof a === "number") return -1;
    if (typeof b === "number") return 1;
    return valueText(a).localeCompare(valueText(b), undefined, { numeric: true });
  });
}

const key = (value: unknown) => JSON.stringify(value ?? null);

export interface EffectPair {
  /** The two configurations, the link between them. */
  a: number;
  b: number;
  link: number;
  /** The better of the two (null: about equal, or not known). */
  better: number | null;
}

export interface EffectPanel {
  /** The setting (`fact:<n>`) or the session file. */
  level: string;
  name: string;
  /** Its values in the pairs, in order: the panel's x. */
  values: unknown[];
  /** Each configuration in a pair: its value's place among `values`. */
  dots: { configuration: number; at: number }[];
  pairs: EffectPair[];
  /** The value ahead in most of its pairs: in how many of how many scored ones (null: none is ahead in any). */
  winner: { value: unknown; wins: number; of: number } | null;
  /** Of the pairs the winner is ahead in, those past the noise. */
  clear: number;
  /** How much better the winner is over its pairs, at the median (null: no winner). */
  gain: number | null;
}

/** A panel per setting some configurations differ in alone (and the session file, when two differ only in it), as
 * the answer says them (`overview.effects`: the pairs, and which value is ahead in how many): here, where each
 * value and configuration is drawn. */
export function settingEffects(overview: Overview): EffectPanel[] {
  const names = settingNames(overview.facts);
  const files = startNames(overview);
  return overview.effects.map((effect) => {
    const file = effect.fact === null || effect.fact === undefined;
    // The session file's value is its starting point: shown by its name.
    const shown = (value: unknown) => (file ? files[value as number] : value);
    const pairs = effect.pairs.map((index) => {
      const link = overview.links[index]!;
      return { a: link.a, b: link.b, link: index, better: link.verdict === "better" || link.verdict === "one_run" ? (link.better ?? null) : null };
    });
    const values = orderedValues(effect.values.map((each) => shown(each.value)));
    const place = new Map(values.map((value, at) => [key(value), at]));
    const dots = effect.values.flatMap((each) => each.configurations.map((configuration) => ({ configuration, at: place.get(key(shown(each.value)))! })));
    const top = effect.winner === null || effect.winner === undefined ? null : effect.values[effect.winner]!;
    return {
      level: file ? FILE_LEVEL : `fact:${effect.fact}`, name: file ? "session file" : names[effect.fact!]!, values, dots, pairs,
      winner: top ? { value: shown(top.value), wins: top.wins, of: top.of } : null,
      clear: top?.clear ?? 0, gain: top?.gain ?? null,
    };
  });
}

export interface Axis {
  /** `launch`, the session file, a setting (`fact:<n>`), the step each outcome was read at (`STEP_AXIS`), or `outcome`. */
  key: string;
  name: string;
  /** What it shows, in a sentence (none: its name says it). */
  about?: string;
  /** Its values bottom up (a category axis), or null: a scale's (the outcome's, the step's). */
  values: unknown[] | null;
  /** A scale's range, its least first (bottom): values grow upwards on every axis alike. */
  range?: [number, number];
  /** The outcome's: which way is better (up: higher). */
  better?: "up" | "down";
}

/** The axis of the step (or the checkpoint's iteration) each experiment's outcome was read at. */
export const STEP_AXIS = "step";

export interface ExperimentLine {
  /** Its place in `overview.experiments`. */
  experiment: number;
  configuration: number;
  /** Its place on each axis, 0 (bottom) to 1 (top); null: none (no outcome read). */
  at: (number | null)[];
}

/** The axes of every experiment's line, launch first, then the session file and the settings the configurations
 * differ in, the step each outcome was read at (when the answer says it: so they are seen compared at like steps, or
 * not), the outcome last; and each experiment's line through them. `made`: the configurations' values, when not all
 * of them (the columns a reader hid left out: no axis is drawn for one). */
export function experimentLines(overview: Overview, mission: string,
  made: TreeRuns = configurationRuns(overview, mission)): { axes: Axis[]; lines: ExperimentLine[] } {
  const names = made.names;
  const levels = [...new Set(made.runs.flatMap((run) => [...run.values.keys()]))]
    .filter((level) => new Set(made.runs.map((run) => key(run.values.get(level)))).size > 1)
    .sort((a, b) => (a === FILE_LEVEL ? -1 : b === FILE_LEVEL ? 1 : Number(a.slice(5)) - Number(b.slice(5))));
  const launches = overview.launches.map((launch) => launch.launch);
  const axes: Axis[] = [
    { key: "launch", name: "launch", values: launches },
    ...levels.map((level) => ({
      key: level, name: names.get(level) ?? level, values: orderedValues(made.runs.map((run) => run.values.get(level))),
    })),
  ];
  const read = overview.experiments.map((experiment) => experiment.value).filter((value): value is number => value !== null && value !== undefined);
  const range: [number, number] | undefined = read.length ? [Math.min(...read), Math.max(...read)] : undefined;
  const by = scoring(overview);
  // The step each value was read at: of an experiment with a value (as on the outcome's axis).
  const stepOf = (experiment: Overview["experiments"][number]) => (experiment.value === null || experiment.value === undefined
    ? null : experiment.value_step ?? null);
  const steps = overview.experiments.map(stepOf).filter((step): step is number => step !== null);
  if (by && steps.length) {
    axes.push({ key: STEP_AXIS, ...stepAxisName(overview, by.tag), values: null, range: [Math.min(...steps), Math.max(...steps)] });
  }
  if (by) axes.push({ key: "outcome", name: by.tag, values: null, range, better: by.higher_is_better ? "up" : "down" });
  const spot = (values: unknown[], value: unknown) => {
    const at = values.findIndex((each) => key(each) === key(value));
    return at < 0 ? null : values.length === 1 ? 0.5 : at / (values.length - 1);
  };
  const share = (value: number | null | undefined, [least, most]: [number, number]) => (value === null || value === undefined ? null
    : least === most ? 0.5 : (value - least) / (most - least));
  const valuesOf = new Map(made.runs.map((run) => [configurationOf(run.run), run.values]));
  const lines = overview.experiments.map((experiment, index) => ({
    experiment: index,
    configuration: experiment.configuration,
    at: axes.map((axis) => {
      if (axis.key === "launch") return spot(axis.values!, experiment.launch);
      if (axis.key === "outcome") return axis.range ? share(experiment.value, axis.range) : null;
      if (axis.key === STEP_AXIS) return share(stepOf(experiment), axis.range!);
      return spot(axis.values!, valuesOf.get(experiment.configuration)?.get(axis.key));
    }),
  }));
  return { axes, lines };
}

/** The step axis' name, and what it says: the checkpoint's iteration when an analysis of the checkpoints scores
 * them (or of an analysis mission's own experiments), else the step the runs' own metric was read at. */
function stepAxisName(overview: Overview, tag: string): { name: string; about: string } {
  if (overview.analysis) {
    return { name: "checkpoint iteration", about: `the iteration of the checkpoint whose ${tag} each run is scored by (its ${overview.analysis.checkpoint === "best" ? "best" : "latest analysed"})` };
  }
  if (overview.kind === "analysis") return { name: "checkpoint iteration", about: "the iteration of the checkpoint each analysis read" };
  const reading = overview.outcome?.reading;
  const which = reading === "best" ? "its best point's" : reading === "last" ? "its last point's"
    : `the last of the ${overview.outcome?.last_n ?? ""} points averaged`;
  return { name: "step read", about: `the step each run's ${tag} was read at: ${which}` };
}

/** Where a scale's ticks go (0 bottom, 1 top) and the values they say: its least and most, and round values between
 * them clear of those; one in the middle when the scale is one value. */
export function scaleTicks([least, most]: readonly [number, number], count = 3): { at: number; value: number }[] {
  if (!(most > least)) return [{ at: 0.5, value: least }];
  const at = (value: number) => (value - least) / (most - least);
  const between = niceTicks(least, most, count).filter((value) => at(value) > 0.15 && at(value) < 0.85);
  return [least, ...between, most].map((value) => ({ at: at(value), value }));
}

/** The experiments kept by `ranges` (an axis' key to the part of it kept, 0..1 bottom up): those inside every one. */
export function keptLines(lines: readonly ExperimentLine[], axes: readonly Axis[], ranges: ReadonlyMap<string, [number, number]>): Set<number> {
  const kept = new Set<number>();
  for (const line of lines) {
    const inside = [...ranges].every(([axis, [low, high]]) => {
      const at = line.at[axes.findIndex((each) => each.key === axis)];
      return at !== null && at !== undefined && at >= Math.min(low, high) - 1e-9 && at <= Math.max(low, high) + 1e-9;
    });
    if (inside) kept.add(line.experiment);
  }
  return kept;
}
