/** The mission's configurations as a tree (the overview's Tree view): the
 * launch page's tree (`experimentTree`) over every launch, a leaf per
 * configuration, a level per setting they differ in; the session file
 * first when there are several (its own settings then only where a recipe
 * changed them). Only what ran: a session file as written that no experiment
 * ran is where the mission ring starts from, not a configuration with values
 * of its own (it may ask for some at launch). A job and a recipe only when the reader adds them. Pure. */

import { experimentTree, jobAndRecipe, type TreeNode, type TreeRuns } from "../../launches/experimentTree";
import { byRecipe, type OtherLevel, settingKey } from "../../launches/treeColumns";
import { type Overview, overviewKey, settingNames, startNames } from "./overview";

export const FILE_LEVEL = "session file";
export const JOB_LEVEL = "job";
export const RECIPE_LEVEL = "recipe";
/** The levels a reader may add: a configuration's job and recipe. */
export const ADDABLE = [JOB_LEVEL, RECIPE_LEVEL] as const;
/** What is told of a run, not of a configuration: the side compared it is on, the launch that ran it, that launch's
 * mission file version, code commit and host, its seed, and the run itself. Added as a level, a configuration's
 * leaf is taken apart: a leaf per group of its runs that share the value (by `run`: a leaf per run). */
export const RUN_LEVELS = ["side", "launch", "version", "commit", "host", "seed", "run"] as const;
export type RunLevel = (typeof RUN_LEVELS)[number];
const RUN_NAMES: Record<RunLevel, string> = {
  side: "side", launch: "launch", version: "mission file version", commit: "commit", host: "host", seed: "seed", run: "run",
};
/** Every level a reader adds (none is drawn until asked for, or the page asks for it). */
export const ADDED_LEVELS: readonly string[] = [...ADDABLE, ...RUN_LEVELS];
const isRunLevel = (level: string): level is RunLevel => (RUN_LEVELS as readonly string[]).includes(level);

/** Something more told of each run (what its records say: its environment, its devices), as a level of its own. */
export interface RunColumn {
  level: string;
  name: string;
  /** Each run's value, by its experiment. */
  of: ReadonlyMap<string, unknown>;
}

/** What the page knows of the runs beyond the overview: each launch's number, (sides compared) the side each run
 * is on, by its experiment, and what else is told of each (`also`). */
export interface RunsTold {
  launchNumbers?: ReadonlyMap<string, number>;
  sideOf?: ReadonlyMap<string, string>;
  also?: readonly RunColumn[];
}

/** What a level of the runs' records is called: `record:<group>/<name>`. */
export const RECORD_LEVEL = "record:";
/** The records' groups that tell runs apart (what each cost is no column of a tree). */
const RECORD_GROUPS: readonly string[] = ["code", "where", "environment", "devices"];
/** What the launch already says of its runs (the tree's own `commit` and `host`). */
const SAID_BY_LAUNCH: readonly string[] = ["commit", "host"];

/** The runs' records (`/comparisons/records`) as levels: what they say of the code, the environment and the devices
 * that two runs differ in. */
export function recordColumns(records: { experiments: readonly string[]; facts: readonly { group: string; name: string; values: readonly unknown[]; differs: boolean }[] }): RunColumn[] {
  return records.facts.filter((fact) => fact.differs && RECORD_GROUPS.includes(fact.group) && !SAID_BY_LAUNCH.includes(fact.name))
    .map((fact) => ({
      level: `${RECORD_LEVEL}${fact.group}/${fact.name}`, name: fact.name,
      of: new Map(records.experiments.map((experiment, at) => [experiment, fact.values[at] ?? null])),
    }));
}

type Experiment = Overview["experiments"][number];

/** A run's value of a run level, as the tree writes it (null: it has none). */
function runValue(level: string, experiment: Experiment, launch: Overview["launches"][number] | undefined, told: RunsTold): unknown {
  if (!isRunLevel(level)) return told.also?.find((column) => column.level === level)?.of.get(experiment.experiment) ?? null;
  switch (level) {
    case "side": return told.sideOf?.get(experiment.experiment) ?? null;
    case "launch": return `#${told.launchNumbers?.get(experiment.launch) ?? launch?.number ?? "?"}`;
    case "version": return launch?.version_number === null || launch?.version_number === undefined ? null : `v${launch.version_number}`;
    case "commit": return launch?.commit ? launch.commit.slice(0, 8) : null;
    case "host": return launch?.host ?? null;
    case "seed": return experiment.seed ?? null;
    case "run": return experiment.name;
  }
}

/** The tree's runs of an overview: with a run level added, `parts` says which runs (by their place in
 * `overview.experiments`) each leaf of a configuration taken apart stands for. */
export interface ConfigurationRuns extends TreeRuns {
  parts: ReadonlyMap<string, readonly number[]>;
}

/** The configuration a tree's run is (or is a part of), by its key. */
export const configurationOf = (run: string): number => Number(run.split("|")[0]);

/** A setting's level (a fact of the overview). */
export const factLevel = (fact: number) => `fact:${fact}`;

/** Each configuration's jobs and recipes, from its experiments' names (`job/recipe/NNN`): "a | b" where they differ;
 * null: none (it ran nothing, or its names are of another form). */
export function jobsAndRecipes(overview: Pick<Overview, "configurations" | "experiments">): Record<"job" | "recipe", (string | null)[]> {
  const named = new Map(overview.experiments.map((experiment) => [experiment.experiment, jobAndRecipe(experiment.name)]));
  const of = (index: number, part: "job" | "recipe") => {
    const found = [...new Set(overview.configurations[index]!.experiments
      .flatMap((experiment) => { const said = named.get(experiment); return said ? [said[part]] : []; }))].sort();
    return found.length ? found.join(" | ") : null;
  };
  return {
    job: overview.configurations.map((_, index) => of(index, "job")),
    recipe: overview.configurations.map((_, index) => of(index, "recipe")),
  };
}

/** The levels the reader may add that would split anything: a job or recipe told apart by two configurations. */
export function offeredLevels(overview: Pick<Overview, "configurations" | "experiments">): string[] {
  const found = jobsAndRecipes(overview);
  return ADDABLE.filter((level) => new Set(found[level].filter((value) => value !== null)).size > 1);
}

/** The run levels the reader may add: what is told of the runs (`told`) where two runs differ in it. */
export function offeredRunLevels(overview: Pick<Overview, "experiments" | "launches">, told: RunsTold = {}): string[] {
  const launches = new Map(overview.launches.map((launch) => [launch.launch, launch]));
  return [...RUN_LEVELS, ...(told.also ?? []).map((column) => column.level)].filter((level) => new Set(overview.experiments
    .map((experiment) => JSON.stringify(runValue(level, experiment, launches.get(experiment.launch), told) ?? null))).size > 1);
}

/** The configurations that ran as the tree's runs (a run per configuration, its key its index): the settings they differ in,
 * the session file when there are several, and the `added` levels (job, recipe). With a run level added (`told`:
 * what the page knows of the runs), a configuration with runs is a run per group of them that share those levels'
 * values (its key `<index>|<place>`; `parts`: the runs it stands for). */
export function configurationRuns(overview: Overview, mission: string, added: readonly string[] = [], told: RunsTold = {}): ConfigurationRuns {
  const ran = overview.configurations.flatMap((configuration, index) => (configuration.experiments.length ? [index] : []));
  const startOf = (index: number) => overview.configurations[index]!.start;
  const several = new Set(ran.map(startOf)).size > 1;
  const settings = settingNames(overview.facts);
  const files = startNames(overview);
  const jobs = jobsAndRecipes(overview);
  const names = new Map<string, string>([[FILE_LEVEL, "session file"], [JOB_LEVEL, "job"], [RECIPE_LEVEL, "recipe"], ...Object.entries(RUN_NAMES)]);
  const also = told.also ?? [];
  for (const column of also) names.set(column.level, column.name);
  const byRun = added.filter((level) => isRunLevel(level) || also.some((column) => column.level === level));
  const launches = new Map(overview.launches.map((launch) => [launch.launch, launch]));
  const ofConfiguration = new Map<number, number[]>();
  if (byRun.length) overview.experiments.forEach((experiment, at) => ofConfiguration.set(experiment.configuration, [...(ofConfiguration.get(experiment.configuration) ?? []), at]));
  const parts = new Map<string, readonly number[]>();
  overview.facts.forEach((_, fact) => names.set(factLevel(fact), settings[fact]!));
  // With several session files, a setting they write apart is told by the file: a level only where a recipe changed
  // it (from what the file writes, or two values among one file's configurations).
  const levels = overview.facts.flatMap((fact, index) => {
    if (!several || fact.common) return [index];
    const changed = ran.some((at) => overview.configurations[at]!.changes.includes(index)) || overview.starts.some((_, start) => new Set(ran
      .flatMap((at) => (startOf(at) === start ? [JSON.stringify(fact.values[at]?.value ?? null)] : []))).size > 1);
    return changed ? [index] : [];
  });
  const runs = ran.flatMap((index) => {
    const values = new Map<string, unknown>();
    if (several) values.set(FILE_LEVEL, files[startOf(index)]);
    for (const fact of levels) {
      const value = overview.facts[fact]!.values[index];
      if (value?.present) values.set(factLevel(fact), value.value);
    }
    for (const level of ADDABLE) {
      const value = jobs[level][index];
      if (added.includes(level) && value !== null) values.set(level, value);
    }
    const mine = ofConfiguration.get(index) ?? [];
    if (mine.length === 0) return [{ run: String(index), values, checkpoints: [] }];
    // Its runs, apart by what the run levels say of each: in the order they are first met.
    const groups = new Map<string, { values: Map<string, unknown>; runs: number[] }>();
    for (const at of mine) {
      const experiment = overview.experiments[at]!;
      const said = byRun.map((level) => [level, runValue(level, experiment, launches.get(experiment.launch), told)] as const);
      const key = JSON.stringify(said.map(([, value]) => value ?? null));
      const group = groups.get(key) ?? { values: new Map([...values, ...said.filter(([, value]) => value !== null && value !== undefined)]), runs: [] };
      group.runs.push(at);
      groups.set(key, group);
    }
    return [...groups.values()].map((group, place) => {
      const run = `${index}|${place}`;
      parts.set(run, group.runs);
      return { run, values: group.values, checkpoints: [] };
    });
  });
  // A setting is hidden by the name the core gives it (`component:a.b`), as a launch's tree hides it; a job and a
  // recipe are the reader's to add here, and hidden by nothing else.
  const hiddenAs = new Map<string, string>([...ADDED_LEVELS, ...also.map((column) => column.level)].map((level) => [level, `mission:${level}`]));
  overview.facts.forEach((fact, index) => hiddenAs.set(factLevel(index), settingKey(fact)));
  // A tree of runs, or of several sides' runs (missions that vary different settings): every run has a place in
  // every column, one it has no value of too ("not set"), so each column is one level all the way down and has
  // its heading. (A mission's own configurations stay as they were: one with no value of a level skips it.)
  if (byRun.length > 0 || told.sideOf) {
    const every = new Set(runs.flatMap((run) => [...run.values.keys()]));
    for (const run of runs) for (const level of every) if (!run.values.has(level)) run.values.set(level, undefined);
  }
  // First, unless the reader orders them: the side, the launch, then the session file.
  const firstLevels = [...byRun.filter((level) => level === "side" || level === "launch"), ...(several ? [FILE_LEVEL] : [])];
  return { name: mission, runs, names, seeds: new Set(), keptAs: overviewKey(overview), firstLevels, hiddenAs, parts };
}

/** Every other setting of the configurations: what a recipe gave the same value everywhere (or a session file told
 * apart by its name writes), what every configuration shares, and what comes with a component not all of them have. */
export function otherLevels(overview: Overview): OtherLevel[] {
  const shared = overview.shared;
  const within = overview.within ?? [];
  const names = settingNames([...overview.facts, ...shared, ...within]);
  const ran = overview.configurations.flatMap((configuration, index) => (configuration.experiments.length ? [index] : []));
  const has = new Map((overview.components ?? []).map((component) => [component.name, component.present]));
  const keyOf = (fact: { component?: string | null; path: readonly string[]; source?: boolean }) => `${fact.source ? "source " : ""}${settingKey(fact)}`;
  const facts = overview.facts.map((fact, index): OtherLevel => ({
    level: factLevel(index), key: keyOf(fact), name: names[index]!,
    varied: new Set(ran.map((at) => JSON.stringify(fact.values[at]?.value ?? null))).size > 1,
    overridden: ran.some((at) => overview.configurations[at]!.changes.includes(index) || byRecipe(fact.values[at]?.origin)),
    of: (run) => { const value = fact.values[configurationOf(run)]; return value?.present ? value.value : undefined; },
  }));
  const same = [...shared, ...within].map((fact, index): OtherLevel => {
    const present = index < shared.length || !fact.component ? null : has.get(fact.component) ?? null;
    const key = keyOf(fact);
    return {
      level: key, key, name: names[overview.facts.length + index]!, varied: false, overridden: byRecipe(fact.origin),
      of: (run) => (fact.present && (present === null || present[configurationOf(run)]) ? fact.value : undefined),
    };
  });
  return [...facts, ...same];
}

/** The tree of the configurations, its levels in `order` (none: the session file, then fewest values first). */
export function configurationTree(made: TreeRuns, order: readonly string[] = []): TreeNode {
  return experimentTree(made, [...order]);
}

/** A node's value of its level, as its configurations have it (undefined: not set). */
export function nodeValue(made: TreeRuns, node: TreeNode): unknown {
  if (node.level === null) return undefined;
  return runsByKey(made).get(node.runs[0]!)?.values.get(node.level);
}

/** A tree's runs by their keys (a configuration's index, or `<index>|<place>` of one taken apart), found once. */
const BY_KEY = new WeakMap<readonly TreeRuns["runs"][number][], Map<string, TreeRuns["runs"][number]>>();
function runsByKey(made: TreeRuns): Map<string, TreeRuns["runs"][number]> {
  let found = BY_KEY.get(made.runs);
  if (!found) BY_KEY.set(made.runs, found = new Map(made.runs.map((run) => [run.run, run])));
  return found;
}

/** The configuration a leaf stands for (null: not a leaf). */
export function leafConfiguration(node: TreeNode): number | null {
  return node.run === null ? null : configurationOf(node.run);
}

/** A side per value of `level` among the configurations (`made`, as the tree is drawn from them): the runs of
 * every configuration with that value, named by the column and the value (`said`: a value as the tree writes it).
 * What comparing by a column compares; a value with no run is no side. In the order the values are first met. */
export function sidesByLevel(overview: Pick<Overview, "configurations" | "experiments">, made: TreeRuns & Partial<Pick<ConfigurationRuns, "parts">>, level: string,
  said: (value: unknown) => string): { name: string; targets: string[] }[] {
  const name = made.names.get(level) ?? level;
  const sides = new Map<string, string[]>();
  for (const run of made.runs) {
    // A configuration taken apart: the runs this part stands for.
    const part = made.parts?.get(run.run);
    const experiments = part ? part.map((at) => overview.experiments[at]!.experiment) : overview.configurations[configurationOf(run.run)]?.experiments ?? [];
    if (experiments.length === 0) continue;
    const value = run.values.get(level) === undefined ? "(not set)" : said(run.values.get(level));
    sides.set(value, [...(sides.get(value) ?? []), ...experiments]);
  }
  return [...sides].map(([value, targets]) => ({ name: `${name} ${value}`, targets }));
}
