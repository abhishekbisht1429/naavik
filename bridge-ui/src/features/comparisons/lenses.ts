/** What the lenses of a comparison share: their columns (the groups of the same configuration, `G1`…, the same
 * in every lens), and what a column says of a value its experiments each have. */

import type { Model } from "../../api/models";
import { valueText } from "../../ui/format";

export type ConfigCompared = Model<"ConfigComparisonView">;
export type ComparedFact = Model<"FactView">;
export type ComparedValue = Model<"ComparedValueView">;
export type Records = Model<"RecordsView">;
export type RecordFact = Model<"RecordFactView">;

/** A column: a group of the same configuration but the seed, its experiments and their places among those compared. */
export interface LensColumn {
  name: string;
  experiments: string[];
  places: number[];
}

/** The columns of `experiments` compared: one per group of `groups` (each experiment its own when there is none). */
export function lensColumns(experiments: readonly string[], groups: readonly (readonly string[])[]): LensColumn[] {
  const place = new Map(experiments.map((experiment, at) => [experiment, at]));
  const listed = groups.length ? groups : experiments.map((experiment) => [experiment]);
  return listed.map((members, at) => ({
    name: `G${at + 1}`, experiments: [...members],
    places: members.flatMap((member) => (place.has(member) ? [place.get(member)!] : [])),
  }));
}

/** What a column says of `texts`, one per experiment of it: the one all say, else how many they say (each in
 * `varies`). */
export function agreed(texts: readonly string[]): { text: string; varies: string[] } {
  const said = [...new Set(texts)];
  return said.length <= 1 ? { text: said[0] ?? "", varies: [] } : { text: `varies (${said.length})`, varies: said };
}

/** An experiment's value of a fact as a table says it: absent is a dash. */
export function comparedText(value: ComparedValue | undefined): string {
  return value?.present ? valueText(value.value) : "—";
}

/** An experiment's graph id (`experiment:<launch>/<name>`) apart: its launch and its name. */
export function experimentParts(experiment: string): { launch: string; name: string } {
  const [launch = "", ...name] = experiment.replace(/^experiment:/, "").split("/");
  return { launch, name: name.join("/") };
}

/** A time in hours as people say it: `3.2 h`, `14 min`, `40 s`. */
export function hoursText(hours: number): string {
  if (hours >= 1) return `${hours.toFixed(1)} h`;
  if (hours * 60 >= 1) return `${Math.round(hours * 60)} min`;
  return `${Math.round(hours * 3600)} s`;
}

/** The facts of a records answer a lens shows: the cost alone, or everything else. */
export function lensFacts(records: Records, lens: "code" | "cost"): RecordFact[] {
  return records.facts.filter((fact) => (fact.group === "cost") === (lens === "cost"));
}

/** What a column says of a record's fact: what its experiments agree on; of one whose values add up (it has a
 * `unit`: runs counted, hours), their sum. Experiments with no record of it are left out (a dash for none). */
export function recordText(fact: RecordFact, column: LensColumn): { text: string; varies: string[] } {
  const values = column.places.map((place) => fact.values[place]).filter((value) => value !== null && value !== undefined);
  if (!values.length) return { text: "—", varies: [] };
  if (fact.unit && values.every((value) => typeof value === "number")) {
    const sum = (values as number[]).reduce((total, value) => total + value, 0);
    return { text: fact.unit === "hours" ? hoursText(sum) : valueText(sum), varies: [] };
  }
  return agreed(values.map((value) => (typeof value === "boolean" ? (value ? "yes" : "no") : valueText(value))));
}
