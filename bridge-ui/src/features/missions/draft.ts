/** A mission file's draft as the builder edits it: the file's own mapping
 * (what its YAML says), changed by these pure functions and never
 * reinterpreted. What it would launch, and what is wrong with it, are the
 * bridge's to say (preview). */

import type { Model } from "../../api/models";
import { segmentsOf } from "../configs/session";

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

/** A recipe to add to a job, as the mission overview's Launch again with... asks: its name (made free among the job's),
 * its session file, and the values it sets. */
export interface AgainRecipe {
  job: string;
  name: string;
  config_file?: string;
  overrides: OverrideRow[];
}

/** `again` added to its job (made when the mission has none of that name), last. */
export function withAgainRecipe(mission: Mission, again: AgainRecipe): Mission {
  return withRecipes(mission, again.job, (recipes) => [
    ...recipes,
    {
      name: freeName(recipes.map((recipe) => String(recipe.name ?? "")), again.name),
      ...(again.config_file ? { config_file: again.config_file } : {}),
      overrides: again.overrides.map((row) => ({ ...row })),
    },
  ]);
}

/** `value` as an `AgainRecipe` when it is one (an address's search), else null. */
export function againOrNull(value: unknown): AgainRecipe | null {
  if (!isRecord(value) || typeof value.job !== "string" || typeof value.name !== "string" || !Array.isArray(value.overrides)) return null;
  if (!value.overrides.every((row) => isRecord(row) && typeof row.path === "string")) return null;
  return {
    job: value.job, name: value.name, overrides: value.overrides as OverrideRow[],
    ...(typeof value.config_file === "string" ? { config_file: value.config_file } : {}),
  };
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

/** A new row, with no address and no value yet (the preview says so until both are given). */
export function withRowAdded(mission: Mission, job: string, index: number, field: RowField): Mission {
  return withRows(mission, job, index, field, (rows) => [...rows, field === "vary" ? { path: "", values: [] } : { path: "" }]);
}

export function withRowRemoved(mission: Mission, job: string, index: number, field: RowField, row: number): Mission {
  return withRows(mission, job, index, field, (rows) => rows.filter((_, at) => at !== row));
}

/** A row added to a recipe's `field`, for `address`. */
export function withRowFor(mission: Mission, job: string, index: number, field: RowField, address: MissionAddress): Mission {
  const recipe = recipesOf(jobsOf(mission).find(([name]) => name === job)?.[1] ?? {})[index] ?? {};
  return withRowAddress(withRowAdded(mission, job, index, field), job, index, field, rowsOf(recipe, field).length, address);
}

// -- which combinations of the vary rows run (`selection_rules`) --------------------------

/** A rule of `selection_rules`: a setting as a rule writes it (`component:path`) -> the value it has. */
export type SelectionRule = Record<string, unknown>;
/** The two lists of `selection_rules`: what runs matches one of the first (when given), and none of the second. */
export type RuleList = "select_only_with" | "skip_combinations_with";
export const RULE_LISTS = ["select_only_with", "skip_combinations_with"] as const;

/** A recipe's `selection_rules` as written; null: it has none, so every combination runs. */
export function selectionRulesOf(recipe: Recipe): Record<string, unknown> | null {
  return isRecord(recipe.selection_rules) ? recipe.selection_rules : null;
}

/** The rules of one list, each as written (one that is no mapping too: the bridge says what is wrong with it);
 * null: the recipe does not give it. */
export function rulesOf(recipe: Recipe, list: RuleList): SelectionRule[] | null {
  const rules = selectionRulesOf(recipe)?.[list];
  return Array.isArray(rules) ? (rules as SelectionRule[]) : null;
}

/** Whether the recipe's rules are lists a tick can be added to: none, or as a mission file holds them. */
export function rulesCanChange(recipe: Recipe): boolean {
  const rules = recipe.selection_rules;
  return rules === undefined || (isRecord(rules)
    && RULE_LISTS.every((list) => !(list in rules) || Array.isArray(rules[list])));
}

/** Whether two rules say the same, in whatever order. */
export function sameRule(one: SelectionRule, other: SelectionRule): boolean {
  if (!isRecord(one) || !isRecord(other)) return JSON.stringify(one) === JSON.stringify(other);
  const keys = Object.keys(one);
  return keys.length === Object.keys(other).length
    && keys.every((key) => key in other && JSON.stringify(one[key]) === JSON.stringify(other[key]));
}

/** Whether `rule` is of one combination alone: it names every setting varied (`settings`), as a tick writes it. */
export function ofOneCombination(rule: SelectionRule, settings: string[]): boolean {
  return isRecord(rule) && Object.keys(rule).length === settings.length && settings.every((setting) => setting in rule);
}

/** The recipe with its lists of rules changed: `null` leaves a list out; `selection_rules` too once both are. */
function withRules(mission: Mission, job: string, index: number,
  change: (rules: Record<RuleList, SelectionRule[] | null>) => Record<RuleList, SelectionRule[] | null>): Mission {
  const recipe = recipesOf(jobsOf(mission).find(([name]) => name === job)?.[1] ?? {})[index] ?? {};
  const changed = change({
    select_only_with: rulesOf(recipe, "select_only_with"), skip_combinations_with: rulesOf(recipe, "skip_combinations_with"),
  });
  const { select_only_with: _only, skip_combinations_with: _skip, ...others } = selectionRulesOf(recipe) ?? {};
  const rules = {
    ...others,
    ...(changed.select_only_with ? { select_only_with: changed.select_only_with } : {}),
    // A list of nothing to skip says nothing; one of nothing to select says that nothing is chosen yet.
    ...(changed.skip_combinations_with?.length ? { skip_combinations_with: changed.skip_combinations_with } : {}),
  };
  return withRecipeKey(mission, job, index, "selection_rules", Object.keys(rules).length ? rules : undefined);
}

/** The combination `rule` (every setting's value) ticked (`runs`) or unticked. Only rules of that combination
 * alone are added and removed: any other rule stays as written. `selected`: another rule of
 * `select_only_with`, of more than this combination, selects it, so leaving it out takes a rule to skip it. */
export function withCombination(mission: Mission, job: string, index: number, rule: SelectionRule, runs: boolean,
  selected: boolean): Mission {
  return withRules(mission, job, index, ({ select_only_with: only, skip_combinations_with: skip }) => {
    const without = (rules: SelectionRule[] | null) => rules?.filter((each) => !sameRule(each, rule)) ?? null;
    return runs
      ? { select_only_with: only && !selected ? [...without(only)!, rule] : only, skip_combinations_with: without(skip) }
      : { select_only_with: without(only), skip_combinations_with: only && !selected ? skip : [...without(skip) ?? [], rule] };
  });
}

/** Nothing ticked, to choose only some: what each tick adds is selected (`select_only_with`), and the
 * combinations unticked before (`settings`: every setting varied) need no rule any more. */
export function withNoneChosen(mission: Mission, job: string, index: number, settings: string[]): Mission {
  return withRules(mission, job, index, ({ skip_combinations_with: skip }) => ({
    select_only_with: [], skip_combinations_with: skip?.filter((rule) => !ofOneCombination(rule, settings)) ?? null,
  }));
}

/** Every combination runs: no rule is left. */
export function withEveryCombination(mission: Mission, job: string, index: number): Mission {
  return withRecipeKey(mission, job, index, "selection_rules", undefined);
}

/** `list` without `rule`. The last of `select_only_with` removed leaves the list out: everything is selected. */
export function withRuleRemoved(mission: Mission, job: string, index: number, list: RuleList, rule: SelectionRule): Mission {
  return withRules(mission, job, index, (rules) => {
    const left = rules[list]?.filter((each) => !sameRule(each, rule)) ?? null;
    return { ...rules, [list]: left?.length ? left : null };
  });
}

/** A rule as a person reads it: `optimizer: lr = 0.01 and data_manager: batch_size = 512`. */
export function ruleInWords(rule: SelectionRule): string {
  if (!isRecord(rule)) return JSON.stringify(rule);
  return Object.entries(rule).map(([setting, value]) => `${settingLabel(setting)} = ${valueText(value)}`).join(" and ");
}

/** A setting as a rule writes it (`component:path`), as the rest of the page shows it (`component: path`). */
export function settingLabel(setting: string): string {
  const path = setting.search(/[.[]/);
  const colon = setting.indexOf(":");
  return colon > 0 && (path === -1 || colon < path) ? `${setting.slice(0, colon)}: ${setting.slice(colon + 1)}` : setting;
}

/** `from_mission.into` when a recipe does not say it: where an analysis session loads a trained model from
 * (`DEFAULT_CHECKPOINT_INTO` of the launcher's schema). */
export const DEFAULT_CHECKPOINT_INTO: MissionAddress = { component: "trained_model", path: ["model_checkpoint_path"] };

/** A place by its component and path together: an address naming a component and one from the session's top
 * (a component not listed in a group) are the same place. */
export function placeKey(address: MissionAddress): string {
  return JSON.stringify([...(address.component ? [address.component] : []), ...address.path]);
}

/** Of the places the session file asks at launch (`asked`), those `recipe` does not give: neither an override
 * nor a vary row names it, nor is it where `from_mission` writes the checkpoint. */
export function unanswered(recipe: Recipe, asked: MissionAddress[]): MissionAddress[] {
  const given = new Set<string>();
  for (const field of ["overrides", "vary"] as const) {
    for (const row of rowsOf(recipe, field)) {
      const address = addressOfRow(row);
      if (address && isGiven(row, field)) given.add(placeKey(address));
    }
  }
  if (isRecord(recipe.from_mission)) {
    const into = isRecord(recipe.from_mission.into) ? addressOfRow(recipe.from_mission.into) : DEFAULT_CHECKPOINT_INTO;
    if (into) given.add(placeKey(into));
  }
  return asked.filter((address) => !given.has(placeKey(address)));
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

/** Whether a row says its value yet (an override's, or that it removes the place; the values of a vary row). */
export function isGiven(row: Record<string, unknown>, field: RowField): boolean {
  return field === "vary" ? Array.isArray(row.values) && row.values.length > 0 : row.value !== undefined || row.remove === true;
}

/** Row `row` with its value (a vary row's values) set; `undefined`: none given. */
export function withRowValue(mission: Mission, job: string, index: number, field: RowField, row: number,
  value: unknown): Mission {
  const key = field === "vary" ? "values" : "value";
  return withRows(mission, job, index, field, (rows) => rows.map((item, at) => {
    if (at !== row) return item;
    const { [key]: _before, ...rest } = item;
    return value === undefined ? (field === "vary" ? { ...rest, values: [] } : rest) : { ...rest, [key]: value };
  }));
}

/** A row's address as the bridge's addresses are (`{component, path}`):
 * a path written as text read as its steps. */
export function addressOfRow(row: Record<string, unknown>): MissionAddress | null {
  const path = typeof row.path === "string" ? segmentsOf(row.path) : row.path;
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
      text += segment.includes(".") ? `[${segment}]` : text ? `.${segment}` : segment;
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

/** Whether a problem is how it is launched not fitting what it runs (a job's resources, how many
 * experiments a job holds): mended in the mission file's jobs, not in what a session runs. */
export function launchSetting(problem: Problem): boolean {
  return problem.kind === "launch_setting";
}

/** Checkpoints picked to analyse: source experiment -> iterations. */
export type Picks = Record<string, number[]>;

/** Which of an experiment's checkpoints to analyse, as a rule (the mission
 * file's `from_mission.checkpoint` words): those whose iteration is a
 * multiple of `multiple_of` and within [`at_least`, `at_most`], then only
 * its newest `latest` of them. Each part is optional; a rule gives one at
 * least (`ruleProblem`). */
export interface CheckpointRule {
  multiple_of?: number;
  at_least?: number;
  at_most?: number;
  latest?: number;
}

/** The parts of a rule, in the order they apply. */
export const RULE_PARTS = ["multiple_of", "at_least", "at_most", "latest"] as const;

/** Why `rule` is not a rule a mission file takes, or null when it is. */
export function ruleProblem(rule: CheckpointRule): string | null {
  const given = RULE_PARTS.filter((part) => rule[part] !== undefined);
  if (given.length === 0) return "give at least one part of the rule";
  for (const part of given) {
    const value = rule[part]!;
    const least = part === "multiple_of" || part === "latest" ? 1 : 0;
    if (!Number.isInteger(value) || value < least) return `${part} must be a whole number of at least ${least}`;
  }
  if (rule.at_least !== undefined && rule.at_most !== undefined && rule.at_least > rule.at_most) {
    return "at_least is more than at_most, so nothing can match";
  }
  return null;
}

/** `value` as a rule, or null when it is not one (a part it does not know,
 * or `ruleProblem`). */
export function ruleOrNull(value: unknown): CheckpointRule | null {
  if (!isRecord(value) || Object.keys(value).some((key) => !(RULE_PARTS as readonly string[]).includes(key))) return null;
  const rule = value as CheckpointRule;
  return ruleProblem(rule) === null ? rule : null;
}

/** A rule in words: "a multiple of 1000, from 2000, to 5000, each experiment's newest 3". */
export function ruleText(rule: CheckpointRule): string {
  return [
    rule.multiple_of !== undefined && `a multiple of ${rule.multiple_of}`,
    rule.at_least !== undefined && `from ${rule.at_least}`,
    rule.at_most !== undefined && `to ${rule.at_most}`,
    rule.latest !== undefined && `each experiment's newest ${rule.latest}`,
  ].filter(Boolean).join(", ");
}

/** A `from_mission.checkpoint` as the file says it, in words: latest, all,
 * the iterations listed, or a rule. */
export function checkpointText(checkpoint: unknown): string {
  if (Array.isArray(checkpoint)) return checkpoint.join(", ");
  if (isRecord(checkpoint)) {
    const rule = ruleOrNull(checkpoint);
    return rule ? `by rule: ${ruleText(rule)}` : JSON.stringify(checkpoint);
  }
  return String(checkpoint ?? "latest");
}

/** Whether `iteration` passes the rule's filters (`latest` is not a filter:
 * it keeps the newest of those that pass). */
export function ruleAdmits(rule: CheckpointRule, iteration: number): boolean {
  return (rule.multiple_of === undefined || iteration % rule.multiple_of === 0)
    && (rule.at_least === undefined || iteration >= rule.at_least)
    && (rule.at_most === undefined || iteration <= rule.at_most);
}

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

// -- the whole mission ------------------------------------------------------------------

/** The mission with `key` set to `value` (undefined: left out), in its place. */
export function withMissionKey(mission: Mission, key: string, value: unknown): Mission {
  if (value === undefined) {
    const { [key]: _dropped, ...rest } = mission;
    return rest;
  }
  return { ...mission, [key]: value };
}

/** `base` with `key` set to `value` (undefined: left out). */
export function withBaseKey(mission: Mission, key: string, value: unknown): Mission {
  const base = isRecord(mission.base) ? mission.base : {};
  return { ...mission, base: withMissionKey(base, key, value) };
}

/** `base.engine_options`, as a list of strings. */
export function engineOptionsOf(mission: Mission): string[] {
  const base = mission.base;
  return isRecord(base) && Array.isArray(base.engine_options) ? base.engine_options.map(String) : [];
}

/** One engine option's value as `base.engine_options` gives it (`--option=value` or
 * `--option value`); "" when it is not given. */
export function engineOptionOf(mission: Mission, option: string): string {
  for (const entry of engineOptionsOf(mission)) {
    const [name, ...value] = entry.trim().split(/[=\s]+/);
    if (name === option) return value.join(" ");
  }
  return "";
}

/** `base.engine_options` with `option` set to `value` ("": left out), the others as they were. */
export function withEngineOption(mission: Mission, option: string, value: string): Mission {
  const others = engineOptionsOf(mission).filter((entry) => entry.trim().split(/[=\s]+/)[0] !== option);
  const options = value === "" ? others : [...others, `${option}=${value}`];
  return withBaseKey(mission, "engine_options", options.length ? options : undefined);
}

/** A mapping section of the mission (`code`, `python_packages`, ...); empty when it sets none. */
export function sectionOf(mission: Mission, section: string): Record<string, unknown> {
  const found = mission[section];
  return isRecord(found) ? found : {};
}

/** `section` with `key` set to `value` (undefined: left out; the section too, once it is empty). */
export function withSectionKey(mission: Mission, section: string, key: string, value: unknown): Mission {
  const changed = withMissionKey(sectionOf(mission, section), key, value);
  return withMissionKey(mission, section, Object.keys(changed).length ? changed : undefined);
}

/** `code_to_run` as its parts: which code runs (null: as the project file says), the commit's ref,
 * how a commit reaches the host and the URL a clone is made from, and the working tree's
 * untracked limit. */
export interface CodeToRun {
  runs: "commit" | "working_tree" | null;
  ref: string;
  transfer: "git_bundle" | "git_clone" | null;
  url: string;
  untrackedLimit: string;
}

export function codeToRunOf(mission: Mission): CodeToRun {
  const found = sectionOf(mission, "code_to_run");
  const commit = isRecord(found.commit) ? found.commit : null;
  const tree = isRecord(found.working_tree) ? found.working_tree : null;
  const transfer = commit?.transfer;
  const clone = isRecord(transfer) && isRecord(transfer.git_clone) ? transfer.git_clone : null;
  return {
    runs: commit ? "commit" : tree ? "working_tree" : null,
    ref: typeof commit?.ref === "string" ? commit.ref : "",
    transfer: clone ? "git_clone" : transfer === "git_bundle" ? "git_bundle" : null,
    url: typeof clone?.url === "string" ? clone.url : "",
    untrackedLimit: tree?.untracked_limit === undefined ? "" : String(tree.untracked_limit),
  };
}

/** `code_to_run` written from its parts (only what is given). */
export function withCodeToRun(mission: Mission, code: CodeToRun): Mission {
  if (code.runs === null) return withMissionKey(mission, "code_to_run", undefined);
  if (code.runs === "working_tree") {
    return withMissionKey(mission, "code_to_run",
      { working_tree: code.untrackedLimit ? { untracked_limit: code.untrackedLimit } : {} });
  }
  const commit: Record<string, unknown> = {};
  if (code.ref) commit.ref = code.ref;
  if (code.transfer === "git_bundle") commit.transfer = "git_bundle";
  if (code.transfer === "git_clone") commit.transfer = { git_clone: { url: code.url } };
  return withMissionKey(mission, "code_to_run", { commit });
}

/** The first free job name of `job_0`, `job_1`, ... (a new mission file's job is `job_0`). */
export function nextJobName(taken: string[]): string {
  let number = 0;
  while (taken.includes(`job_${number}`)) number += 1;
  return `job_${number}`;
}

/** A new job, named `nextJobName`, each experiment given a GPU. */
export function withJobAdded(mission: Mission): Mission {
  const name = nextJobName(jobsOf(mission).map(([found]) => found));
  return withJob(mission, name, () => ({ per_experiment: { gpus: 1 }, recipes: [{ name: "default" }] }));
}

export function withJobRemoved(mission: Mission, name: string): Mission {
  return { ...mission, jobs: Object.fromEntries(jobsOf(mission).filter(([found]) => found !== name)) };
}

/** Job `from` named `to`, in its place; unchanged when `to` is empty or taken. */
export function withJobRenamed(mission: Mission, from: string, to: string): Mission {
  const jobs = jobsOf(mission);
  if (to === "" || to === from || jobs.some(([found]) => found === to)) return mission;
  return { ...mission, jobs: Object.fromEntries(jobs.map(([found, job]) => [found === from ? to : found, job])) };
}

/** Job `name` with `key` set to `value` (undefined: left out). */
export function withJobKey(mission: Mission, name: string, key: string, value: unknown): Mission {
  return withJob(mission, name, (job) => withMissionKey(job, key, value) as Job);
}

/** The resources an experiment may be given (`per_experiment`). */
export const RESOURCE_KEYS = ["walltime", "memory", "cpus", "gpus"] as const;

/** The session files a recipe runs: its `config_file`, or its `config_files`. */
export function recipeSessionsOf(recipe: Recipe): string[] {
  if (Array.isArray(recipe.config_files)) return recipe.config_files.map(String);
  return typeof recipe.config_file === "string" ? [recipe.config_file] : [];
}

/** A recipe running `files`: one is its `config_file`, more its
 * `config_files`, none neither (the mission's base). */
export function withRecipeSessions(mission: Mission, job: string, index: number, files: string[]): Mission {
  return withRecipes(mission, job, (recipes) =>
    recipes.map((recipe, at) => {
      if (at !== index) return recipe;
      const { config_file: _file, config_files: _files, ...rest } = recipe;
      if (files.length === 1) return { ...rest, config_file: files[0] };
      if (files.length > 1) return { ...rest, config_files: files };
      return rest;
    }),
  );
}
