/** What a comparison compares, kept in the page's address
 * (`/comparisons?mission=sweep-1&run=4f2a&metric=loss:min`), so it can be
 * bookmarked and linked to from a mission or the runs. */

import type { ApiError } from "../../api/client";

export interface ComparisonSearch {
  /** Missions, by id. */
  mission: string[];
  /** Only these experiments of their missions (`<mission>/<experiment>`); a
   * mission with none here: all of its. */
  experiment?: string[];
  /** Graph tags: the experiments each selects, of whatever launches. */
  tag?: string[];
  /** What is looked at of them (none: their outcomes). */
  lens?: Lens;
  /** Of the sides compared (`pickedSides`): the one the others are read against, by its name (none: the first). */
  baseline?: string;
  /** The sides split, by name: each compared as a side per configuration it has runs of. */
  split?: string[];
  /** Recorded runs, by id or its start (from an address; the page picks missions). */
  run: string[];
  /** Tags to report, `tag[:min|:max]`; none: every tag. */
  metric: string[];
  /** Tags whose curves to draw; none: the first metrics reported. */
  curve?: string[];
  /** Group sessions that differ only in their seed (the default). */
  seed_groups: boolean;
  /** Also the mean of each tag's last N points. */
  last_n?: number;
}

/** What a comparison is looked at through: the outcomes of its sessions; its configurations seen at once (as a
 * mission's overview shows its launches'); what their configs differ in; what their runs recorded of the code and
 * the machine; and what they cost. */
export const LENSES = ["outcomes", "overview", "config", "code", "cost"] as const;
export type Lens = (typeof LENSES)[number];

function texts(value: unknown): string[] {
  const given = Array.isArray(value) ? value : value === undefined ? [] : [value];
  const kept = given.filter((item): item is string => typeof item === "string").map((item) => item.trim());
  return [...new Set(kept.filter((item) => item !== ""))];
}

/** The comparison an address's search holds; anything else in it is dropped. */
export function comparisonSearch(search: Record<string, unknown>): ComparisonSearch {
  const found: ComparisonSearch = {
    mission: texts(search.mission),
    run: texts(search.run),
    metric: texts(search.metric),
    seed_groups: !(search.seed_groups === false || search.seed_groups === "0" || search.seed_groups === "false"),
  };
  // Only of the missions compared, and not beside runs (their sessions have no mission's name).
  const experiment = texts(search.experiment).filter((name) => found.mission.some((mission) => name.startsWith(`${mission}/`)));
  if (experiment.length && !found.run.length) found.experiment = experiment;
  const tag = texts(search.tag);
  if (tag.length && !found.run.length) found.tag = tag;
  if (LENSES.includes(search.lens as Lens) && search.lens !== LENSES[0]) found.lens = search.lens as Lens;
  // Sides are of launches and tags: recorded runs have none.
  const [baseline] = texts(search.baseline);
  if (baseline !== undefined && !found.run.length) found.baseline = baseline;
  const split = texts(search.split);
  if (split.length && !found.run.length) found.split = split;
  const curve = texts(search.curve);
  if (curve.length) found.curve = curve;
  const lastN = Number(search.last_n);
  if (Number.isInteger(lastN) && lastN > 0) found.last_n = lastN;
  return found;
}

/** Whether it names anything to compare. */
export function hasSources(search: ComparisonSearch): boolean {
  return search.mission.length + search.run.length + (search.tag?.length ?? 0) > 0;
}

/** What it compares, as the bridge and `naavik compare` name it: each tag, each experiment picked, and every
 * launch none is picked of (recorded runs are no target: they are no launch's experiments). */
export function targetsOf(search: ComparisonSearch): string[] {
  const picked = search.experiment ?? [];
  return [
    ...(search.tag ?? []).map((name) => `tag:${name}`),
    ...search.mission.flatMap((mission) => {
      const mine = picked.filter((name) => name.startsWith(`${mission}/`));
      return mine.length ? mine.map((name) => `experiment:${name}`) : [`launch:${mission}`];
    }),
  ];
}

/** The globs of the session ids of the experiments picked: an experiment's
 * name (and its sessions, when it has several), after its mission's when
 * several are compared. */
function included(search: ComparisonSearch): string[] {
  const picked = search.experiment ?? [];
  if (!picked.length) return [];
  const several = search.mission.length > 1;
  return search.mission.flatMap((mission) => {
    const mine = picked.filter((name) => name.startsWith(`${mission}/`));
    if (!mine.length) return [`${mission}/*`];
    return mine.map((name) => (several ? name : name.slice(mission.length + 1))).flatMap((id) => [id, `${id}/session_*`]);
  });
}

/** The query `/comparisons/summary` (and `/curves`) takes for it. With a tag the bridge works out the sessions
 * (`target`): which launches a tag's experiments are of is its to say. */
export function comparisonQuery(search: ComparisonSearch): {
  mission?: string[]; target?: string[]; run: string[]; metric: string[]; seed_groups: boolean; include?: string[]; last_n?: number;
} {
  if (search.tag?.length) {
    return {
      target: targetsOf(search), run: search.run, metric: search.metric, seed_groups: search.seed_groups,
      ...(search.last_n !== undefined ? { last_n: search.last_n } : {}),
    };
  }
  return {
    mission: search.mission,
    run: search.run,
    metric: search.metric,
    seed_groups: search.seed_groups,
    ...(search.experiment?.length ? { include: included(search) } : {}),
    ...(search.last_n !== undefined ? { last_n: search.last_n } : {}),
  };
}

/** The missions a comparison was refused for, not fetched here yet
 * (`not_fetched`): each problem is located at its place in the request's
 * `mission`s. */
export function missionsToFetch(error: ApiError | null, missions: readonly string[]): string[] {
  if (error?.code !== "not_fetched") return [];
  const found = error.problems.flatMap((problem) => {
    const [field, index] = problem.location?.path ?? [];
    return field === "mission" && typeof index === "number" && missions[index] !== undefined ? [missions[index]] : [];
  });
  return [...new Set(found)];
}
