/** The mission's configurations as a tree (the overview's Tree view): the
 * launch page's tree (`experimentTree`) over every launch, a leaf per
 * configuration, a level per setting they differ in; the session file
 * first when there are several (its own settings then only where a recipe
 * changed them); a job and a recipe only when the reader adds them. Pure. */

import { experimentTree, jobAndRecipe, type TreeNode, type TreeRuns } from "../../launches/experimentTree";
import { type Overview, overviewKey, settingNames, startNames } from "./overview";

export const FILE_LEVEL = "session file";
export const JOB_LEVEL = "job";
export const RECIPE_LEVEL = "recipe";
/** The levels a reader may add: a configuration's job and recipe. */
export const ADDABLE = [JOB_LEVEL, RECIPE_LEVEL] as const;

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

/** The configurations as the tree's runs (a run per configuration, its key its index): the settings they differ in,
 * the session file when there are several, and the `added` levels (job, recipe). */
export function configurationRuns(overview: Overview, mission: string, added: readonly string[] = []): TreeRuns {
  const several = overview.starts.length > 1;
  const settings = settingNames(overview.facts);
  const files = startNames(overview);
  const parts = jobsAndRecipes(overview);
  const names = new Map<string, string>([[FILE_LEVEL, "session file"], [JOB_LEVEL, "job"], [RECIPE_LEVEL, "recipe"]]);
  overview.facts.forEach((_, fact) => names.set(factLevel(fact), settings[fact]!));
  // With several session files, a setting they write apart is told by the file: a level only where a recipe changed
  // it (two values among one file's configurations).
  const levels = overview.facts.flatMap((fact, index) => {
    if (!several || fact.common) return [index];
    const changed = overview.starts.some((_, start) => new Set(overview.configurations
      .flatMap((configuration, at) => (configuration.start === start ? [JSON.stringify(fact.values[at]?.value ?? null)] : []))).size > 1);
    return changed ? [index] : [];
  });
  const runs = overview.configurations.map((configuration, index) => {
    const values = new Map<string, unknown>();
    if (several) values.set(FILE_LEVEL, files[configuration.start]);
    for (const fact of levels) {
      const value = overview.facts[fact]!.values[index];
      if (value?.present) values.set(factLevel(fact), value.value);
    }
    for (const level of ADDABLE) {
      const value = parts[level][index];
      if (added.includes(level) && value !== null) values.set(level, value);
    }
    return { run: String(index), values, checkpoints: [] };
  });
  // A setting is hidden by the name the core gives it (`component:a.b`), as a launch's tree hides it; a job and a
  // recipe are the reader's to add here, and hidden by nothing else.
  const hiddenAs = new Map<string, string>(ADDABLE.map((level) => [level, `mission:${level}`]));
  overview.facts.forEach((fact, index) => hiddenAs.set(factLevel(index), `${fact.component ? `${fact.component}:` : ""}${fact.path.join(".")}`));
  return { name: mission, runs, names, seeds: new Set(), keptAs: overviewKey(overview), firstLevels: several ? [FILE_LEVEL] : [], hiddenAs };
}

/** The tree of the configurations, its levels in `order` (none: the session file, then fewest values first). */
export function configurationTree(made: TreeRuns, order: readonly string[] = []): TreeNode {
  return experimentTree(made, [...order]);
}

/** A node's value of its level, as its configurations have it (undefined: not set). */
export function nodeValue(made: TreeRuns, node: TreeNode): unknown {
  if (node.level === null) return undefined;
  return made.runs[Number(node.runs[0])]?.values.get(node.level);
}

/** The configuration a leaf stands for (null: not a leaf). */
export function leafConfiguration(node: TreeNode): number | null {
  return node.run === null ? null : Number(node.run);
}

/** A side per value of `level` among the configurations (`made`, as the tree is drawn from them): the runs of
 * every configuration with that value, named by the column and the value (`said`: a value as the tree writes it).
 * What comparing by a column compares; a value with no run is no side. In the order the values are first met. */
export function sidesByLevel(overview: Pick<Overview, "configurations">, made: TreeRuns, level: string,
  said: (value: unknown) => string): { name: string; targets: string[] }[] {
  const name = made.names.get(level) ?? level;
  const sides = new Map<string, string[]>();
  for (const run of made.runs) {
    const experiments = overview.configurations[Number(run.run)]?.experiments ?? [];
    if (experiments.length === 0) continue;
    const value = run.values.has(level) ? said(run.values.get(level)) : "(none)";
    sides.set(value, [...(sides.get(value) ?? []), ...experiments]);
  }
  return [...sides].map(([value, targets]) => ({ name: `${name} ${value}`, targets }));
}
