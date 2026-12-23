/** The overview's bottom, pure: what each setting does (a panel per setting:
 * the configurations that differ only in it, paired, and which value wins
 * the pairs) and every experiment (parallel coordinates: an axis per launch,
 * setting and the outcome, a line per experiment). */

import { configurationRuns, FILE_LEVEL } from "./configurationTree";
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
  /** The value better in most of its pairs: in how many of how many scored ones (null: no pair decided). */
  winner: { value: unknown; wins: number; of: number } | null;
  /** The winner's mean gain over its pairs, when it won every one of them (null: it did not, or none). */
  gain: number | null;
}

/** A panel per setting some configurations differ in alone (and the session file, when two differ only in it):
 * their pairs are the links one step long. */
export function settingEffects(overview: Overview): EffectPanel[] {
  const names = settingNames(overview.facts);
  const files = startNames(overview);
  const valueOf = (level: string, configuration: number): unknown => (level === FILE_LEVEL
    ? files[overview.configurations[configuration]!.start]
    : overview.facts[Number(level.slice(5))]!.values[configuration]?.value);
  const panels = new Map<string, EffectPair[]>();
  overview.links.forEach((link, index) => {
    if (link.steps !== 1) return;
    const level = link.kind === "file" ? FILE_LEVEL : link.settings.length === 1 ? `fact:${link.settings[0]}` : null;
    if (level === null) return;
    const better = link.verdict === "better" || link.verdict === "one_run" ? (link.better ?? null) : null;
    panels.set(level, [...(panels.get(level) ?? []), { a: link.a, b: link.b, link: index, better }]);
  });
  const order = (level: string) => (level === FILE_LEVEL ? -1 : Number(level.slice(5)));
  return [...panels].sort(([a], [b]) => order(a) - order(b)).map(([level, pairs]) => {
    const members = [...new Set(pairs.flatMap((pair) => [pair.a, pair.b]))];
    const values = orderedValues(members.map((configuration) => valueOf(level, configuration)));
    const place = new Map(values.map((value, at) => [key(value), at]));
    const dots = members.map((configuration) => ({ configuration, at: place.get(key(valueOf(level, configuration)))! }));
    // Which value wins its pairs most: of the pairs both of whose ends are scored.
    const scored = pairs.filter((pair) => overview.configurations[pair.a]!.score && overview.configurations[pair.b]!.score);
    const tally = new Map<string, { value: unknown; wins: number; of: number; gains: number[] }>();
    for (const pair of scored) {
      for (const side of [pair.a, pair.b]) {
        const value = valueOf(level, side);
        const entry = tally.get(key(value)) ?? { value, wins: 0, of: 0, gains: [] };
        entry.of += 1;
        if (pair.better === side) {
          entry.wins += 1;
          const other = side === pair.a ? pair.b : pair.a;
          entry.gains.push(Math.abs(overview.configurations[side]!.score!.mean - overview.configurations[other]!.score!.mean));
        }
        tally.set(key(value), entry);
      }
    }
    const ranked = [...tally.values()].filter((entry) => entry.wins > 0)
      .sort((x, y) => y.wins - x.wins || y.wins / y.of - x.wins / x.of);
    const top = ranked[0] ?? null;
    return {
      level, name: level === FILE_LEVEL ? "session file" : names[Number(level.slice(5))]!, values, dots, pairs,
      winner: top ? { value: top.value, wins: top.wins, of: top.of } : null,
      gain: top && top.wins === top.of ? top.gains.reduce((sum, gain) => sum + gain, 0) / top.gains.length : null,
    };
  });
}

export interface Axis {
  /** `launch`, the session file, a setting (`fact:<n>`), or `outcome`. */
  key: string;
  name: string;
  /** Its values bottom up (a category axis), or null: the outcome's (a scale). */
  values: unknown[] | null;
  /** The outcome's range, its least first (bottom): values grow upwards on every axis alike. */
  range?: [number, number];
  /** The outcome's: which way is better (up: higher). */
  better?: "up" | "down";
}

export interface ExperimentLine {
  /** Its place in `overview.experiments`. */
  experiment: number;
  configuration: number;
  /** Its place on each axis, 0 (bottom) to 1 (top); null: none (no outcome read). */
  at: (number | null)[];
}

/** The axes of every experiment's line, launch first, then the session file and the settings the configurations
 * differ in, the outcome last; and each experiment's line through them. */
export function experimentLines(overview: Overview, mission: string): { axes: Axis[]; lines: ExperimentLine[] } {
  const made = configurationRuns(overview, mission);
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
  if (by) axes.push({ key: "outcome", name: by.tag, values: null, range, better: by.higher_is_better ? "up" : "down" });
  const spot = (values: unknown[], value: unknown) => {
    const at = values.findIndex((each) => key(each) === key(value));
    return at < 0 ? null : values.length === 1 ? 0.5 : at / (values.length - 1);
  };
  const lines = overview.experiments.map((experiment, index) => ({
    experiment: index,
    configuration: experiment.configuration,
    at: axes.map((axis) => {
      if (axis.key === "launch") return spot(axis.values!, experiment.launch);
      if (axis.key === "outcome") {
        if (experiment.value === null || experiment.value === undefined || !axis.range) return null;
        const [least, most] = axis.range;
        return least === most ? 0.5 : (experiment.value - least) / (most - least);
      }
      return spot(axis.values!, made.runs[experiment.configuration]?.values.get(axis.key));
    }),
  }));
  return { axes, lines };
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
