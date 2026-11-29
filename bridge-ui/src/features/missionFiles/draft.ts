/** A mission file's draft as the builder edits it: the file's own mapping
 * (what its YAML says), changed by these pure functions and never
 * reinterpreted. What it would launch, and what is wrong with it, are the
 * bridge's to say (preview). */

import type { Model } from "../../api/models";

/** The mapping, as `GET /mission-files/{path}` reads it. */
export type Mission = Record<string, unknown>;
/** An `overrides` row: `{component?, path, value}` (or `remove`). */
export type OverrideRow = Record<string, unknown> & { path?: unknown; value?: unknown };
/** A `vary` row: `{component?, path, values}`. */
export type VaryRow = Record<string, unknown> & { path?: unknown; values?: unknown };
export type Recipe = Record<string, unknown> & { name?: unknown; overrides?: OverrideRow[]; vary?: VaryRow[] };
export type Job = Record<string, unknown> & { recipes?: Recipe[]; per_experiment?: Record<string, unknown> };
export type MissionAddress = Model<"MissionAddress">;
export type Problem = Model<"ErrorProblem">;

/** The two lists of a recipe the builder edits row by row. */
export type RowField = "overrides" | "vary";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The jobs, as `[name, job]`, in the file's order. */
export function jobsOf(mission: Mission): [string, Job][] {
  const jobs = mission.jobs;
  return isRecord(jobs) ? Object.entries(jobs).map(([name, job]) => [name, isRecord(job) ? (job as Job) : {}]) : [];
}

export function recipesOf(job: Job): Recipe[] {
  return Array.isArray(job.recipes) ? job.recipes.filter(isRecord) : [];
}

/** The session file the mission starts from (`base.config_file`). */
export function baseFileOf(mission: Mission): string | null {
  const base = mission.base;
  return isRecord(base) && typeof base.config_file === "string" ? base.config_file : null;
}

function withJob(mission: Mission, name: string, change: (job: Job) => Job): Mission {
  const jobs = isRecord(mission.jobs) ? mission.jobs : {};
  return { ...mission, jobs: { ...jobs, [name]: change(isRecord(jobs[name]) ? (jobs[name] as Job) : {}) } };
}

function withRecipes(mission: Mission, job: string, change: (recipes: Recipe[]) => Recipe[]): Mission {
  return withJob(mission, job, (found) => ({ ...found, recipes: change(recipesOf(found)) }));
}

/** A name not among `taken`: `base`, else `base-2`, `base-3`... */
export function freeName(taken: string[], base: string): string {
  if (!taken.includes(base)) return base;
  let number = 2;
  while (taken.includes(`${base}-${number}`)) number += 1;
  return `${base}-${number}`;
}

export function withRecipeAdded(mission: Mission, job: string): Mission {
  return withRecipes(mission, job, (recipes) => [
    ...recipes,
    { name: freeName(recipes.map((recipe) => String(recipe.name ?? "")), "recipe") },
  ]);
}

export function withRecipeRemoved(mission: Mission, job: string, index: number): Mission {
  return withRecipes(mission, job, (recipes) => recipes.filter((_, at) => at !== index));
}

/** The recipe `index` of `job` with `key` set (`undefined`: removed). */
export function withRecipeKey(mission: Mission, job: string, index: number, key: string, value: unknown): Mission {
  return withRecipes(mission, job, (recipes) =>
    recipes.map((recipe, at) => {
      if (at !== index) return recipe;
      const { [key]: _dropped, ...rest } = recipe;
      return value === undefined ? rest : { ...rest, [key]: value };
    }),
  );
}

/** `job`'s `per_experiment` with `key` set (`undefined`: removed). */
export function withPerExperiment(mission: Mission, job: string, key: string, value: unknown): Mission {
  return withJob(mission, job, (found) => {
    const { [key]: _dropped, ...rest } = isRecord(found.per_experiment) ? found.per_experiment : {};
    return { ...found, per_experiment: value === undefined ? rest : { ...rest, [key]: value } };
  });
}

export function rowsOf(recipe: Recipe, field: RowField): Record<string, unknown>[] {
  const rows = recipe[field];
  return Array.isArray(rows) ? rows.filter(isRecord) : [];
}

/** A recipe's `field` rows changed; a list left empty is dropped. */
function withRows(mission: Mission, job: string, index: number, field: RowField,
  change: (rows: Record<string, unknown>[]) => Record<string, unknown>[]): Mission {
  const recipe = recipesOf(jobsOf(mission).find(([name]) => name === job)?.[1] ?? {})[index] ?? {};
  const rows = change(rowsOf(recipe, field));
  return withRecipeKey(mission, job, index, field, rows.length ? rows : undefined);
}

/** A new row, with no address yet (the preview says so until one is picked). */
export function withRowAdded(mission: Mission, job: string, index: number, field: RowField): Mission {
  return withRows(mission, job, index, field, (rows) => [...rows, field === "vary" ? { path: "", values: [] } : { path: "", value: null }]);
}

export function withRowRemoved(mission: Mission, job: string, index: number, field: RowField, row: number): Mission {
  return withRows(mission, job, index, field, (rows) => rows.filter((_, at) => at !== row));
}

/** Row `row` with `address` as its target (its value kept). */
export function withRowAddress(mission: Mission, job: string, index: number, field: RowField, row: number,
  address: MissionAddress): Mission {
  return withRows(mission, job, index, field, (rows) =>
    rows.map((item, at) => {
      if (at !== row) return item;
      const { component: _component, path: _path, ...rest } = item;
      return address.component ? { component: address.component, path: address.path, ...rest } : { path: address.path, ...rest };
    }),
  );
}

/** Row `row` with `key` (`value` or `values`) set. */
export function withRowValue(mission: Mission, job: string, index: number, field: RowField, row: number,
  value: unknown): Mission {
  const key = field === "vary" ? "values" : "value";
  return withRows(mission, job, index, field, (rows) => rows.map((item, at) => (at === row ? { ...item, [key]: value } : item)));
}

/** A row's address as the bridge's addresses are (`{component, path}`):
 * a dotted path read as its keys. */
export function addressOfRow(row: Record<string, unknown>): MissionAddress | null {
  const path = typeof row.path === "string" ? (row.path === "" ? [] : row.path.split(".")) : row.path;
  if (!Array.isArray(path) || path.length === 0) return null;
  return { component: typeof row.component === "string" ? row.component : null, path: path as MissionAddress["path"] };
}

/** The same address as a key, for matching and for a select's value. */
export function addressKey(address: MissionAddress): string {
  return JSON.stringify({ component: address.component ?? null, path: address.path });
}

/** An address as a person reads it: `component: a.b[name=x].c`, or `a.b`. */
export function addressLabel(address: MissionAddress): string {
  let text = "";
  for (const segment of address.path) {
    if (typeof segment === "string") {
      text += text ? `.${segment}` : segment;
    } else {
      text += Object.entries(segment)
        .map(([key, value]) => `[${key}=${typeof value === "string" ? value : JSON.stringify(value)}]`)
        .join("");
    }
  }
  return address.component ? `${address.component}: ${text}` : text;
}

/** A value as the builder shows it for editing: JSON, a plain string bare. */
export function valueText(value: unknown): string {
  if (value === undefined) return "";
  return typeof value === "string" && value !== "" && valueOf(value) === value ? value : JSON.stringify(value);
}

/** What a typed value is: JSON when it reads as JSON (`2`, `0.1`, `true`,
 * `[1, 2]`, `"text"`), else the text as a string (`relu`). */
export function valueOf(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return text;
  }
}

/** A vary row's values from what was typed: a JSON list (`[1, 2]`), or
 * values separated by commas (`1, 2`, `relu, gelu`), each read as `valueOf`. */
export function valuesOf(text: string): unknown[] {
  const read = valueOf(text);
  if (Array.isArray(read)) return read;
  if (text.trim() === "") return [];
  return text.split(",").map((item) => valueOf(item.trim()));
}

export function valuesText(values: unknown): string {
  return Array.isArray(values) ? values.map(valueText).join(", ") : valueText(values);
}

/** The problems located at `[...prefix]` exactly, or (`within`) anywhere below it. */
export function problemsAt(problems: Problem[], prefix: (string | number)[], within = false): Problem[] {
  return problems.filter((problem) => {
    const path = problem.location?.path ?? [];
    if (within ? path.length < prefix.length : path.length !== prefix.length) return false;
    return prefix.every((segment, at) => String(path[at]) === String(segment));
  });
}

/** Where a recipe's row is, as the bridge locates its problems. */
export function rowPlace(job: string, index: number, field: RowField, row: number): (string | number)[] {
  return ["jobs", job, "recipes", index, field, row];
}

/** Whether a problem only blocks launching (the draft is otherwise sound). */
export function launchOnly(problem: Problem): boolean {
  return problem.kind === "launch_only";
}

/** Checkpoints picked to analyse: source experiment -> iterations. */
export type Picks = Record<string, number[]>;

/** `value` as picks, or null when it is not experiment -> whole numbers. */
export function picksOrNull(value: unknown): Picks | null {
  if (!isRecord(value) || Object.keys(value).length === 0) return null;
  const entries = Object.values(value);
  return entries.every((item) => Array.isArray(item) && item.length > 0 && item.every((n) => Number.isInteger(n) && (n as number) >= 0))
    ? (value as Picks)
    : null;
}

/** The missions it runs after (its top-level `after`), in the file's order. */
export function afterOf(mission: Mission): string[] {
  return Array.isArray(mission.after) ? mission.after.filter((item): item is string => typeof item === "string") : [];
}

/** The mission with `after` set to `missions` (none: the key removed, as
 * the file says it runs after nothing). */
export function withAfter(mission: Mission, missions: string[]): Mission {
  const { after: _dropped, ...rest } = mission;
  return missions.length ? { ...rest, after: missions } : rest;
}
