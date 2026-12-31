/** The columns of a tree a reader may choose: any setting of its runs' configurations. A tree is split by the
 * settings its runs differ in, but those hidden (`hiddenLevels`); any other setting (`OtherLevel`: one every run
 * shares) is offered too, and once chosen is a column of that tree until it is taken out again. */

import { type ReactNode, useEffect, useMemo, useState } from "react";

import { useDomain } from "../../api/hooks";
import type { Model } from "../../api/models";
import type { ColumnOffer } from "../../ui/AddColumn";
import { useRemembered } from "../../ui/kept";
import { valueText } from "../missions/draft";
import { type TreeRuns, valueCounts } from "./experimentTree";
import { useHiddenLevels } from "./hiddenLevels";
import { recordColumns } from "./recordColumns";
import { settingLabels } from "./resultsTable";

/** A setting a tree's runs have that it is not split by on its own. */
export interface OtherLevel {
  /** Its level in the tree, and the name its choice is kept under (the setting's own, the same as launches are added). */
  level: string;
  key: string;
  name: string;
  /** Some mission's recipe gave it (an override, a vary), or the runs differ in it: offered first. */
  overridden: boolean;
  varied: boolean;
  /** A run's value of it (undefined: it has none). */
  of: (run: string) => unknown;
  /** What it is a setting of, where not of the runs themselves (the run each started from): heads it in the list. */
  group?: string;
}

type Found = Model<"ConfigComparisonView">;
type Records = Model<"RecordsView">;

/** What the core calls a value a mission's recipe gave. */
const RECIPE_ORIGINS: readonly string[] = ["override", "vary"];
export const byRecipe = (origin: { kind: string } | null | undefined) => RECIPE_ORIGINS.includes(origin?.kind ?? "");

/** A setting's name, everywhere: `optimizer:optimizer.kwargs.lr`. */
export const settingKey = (fact: { component?: string | null; path: readonly string[] }) => `${fact.component ? `${fact.component}:` : ""}${fact.path.join(".")}`;

/** `made` split by `levels` too, whatever its runs' values of them are. */
export function withLevels(made: TreeRuns, levels: readonly OtherLevel[]): TreeRuns {
  if (levels.length === 0) return made;
  return {
    ...made,
    runs: made.runs.map((run) => ({ ...run, values: new Map([...run.values, ...levels.map((each) => [each.level, each.of(run.run)] as const)]) })),
    names: new Map([...made.names, ...levels.map((each) => [each.level, each.name] as const)]),
    always: new Set(levels.map((each) => each.level)),
  };
}

/** What the levels chosen are remembered under: the tree's own. */
const addedKey = (made: TreeRuns) => `tree:added-levels:${made.keptAs}`;

export interface TreeColumns {
  /** The tree's runs without the levels hidden, with those chosen. */
  runs: TreeRuns;
  /** The levels its runs differ in that are hidden (in every tree). */
  hidden: readonly string[];
  /** The levels chosen beside those its runs differ in. */
  added: readonly string[];
  /** What it may be split by too: the settings varied or overridden, then every other one. */
  first: readonly ColumnOffer[];
  others: readonly ColumnOffer[];
  /** A column shown (one hidden, or one offered) and taken out (one chosen: from this tree; else from every tree). */
  show: (level: string) => void;
  hide: (level: string) => void;
}

const VALUE_SHOWN = 24;
/** What is said beside a setting's name: that a recipe gave it, its value when every run has the same. */
function noteOf(made: TreeRuns, level: OtherLevel): string | undefined {
  const written = (value: unknown) => { const text = valueText(value); return made.saidAs?.get(text) ?? text; };
  const values = new Set(made.runs.map((run) => { const value = level.of(run.run); return value === undefined ? "not set" : written(value); }));
  const [value] = values;
  const same = values.size === 1 ? (value!.length > VALUE_SHOWN ? `${value!.slice(0, VALUE_SHOWN - 1)}…` : value) : undefined;
  return [level.varied ? "varied" : level.overridden ? "overridden" : undefined, same].filter((each) => each !== undefined).join(" · ") || undefined;
}

export function useTreeColumns(made: TreeRuns, others: readonly OtherLevel[]): TreeColumns {
  const [kept, setKept] = useRemembered<string[]>(addedKey(made), []);
  // A setting the runs differ in is a column of its own (or hidden): not offered twice.
  const offered = useMemo(() => {
    const counts = valueCounts(made.runs);
    return others.filter((each) => (counts.get(each.level) ?? 0) <= 1);
  }, [made, others]);
  const chosen = useMemo(() => kept.flatMap((key) => offered.filter((each) => each.key === key)), [kept, offered]);
  const split = useMemo(() => withLevels(made, chosen), [made, chosen]);
  const hiding = useHiddenLevels(split);
  const { first, rest } = useMemo(() => {
    const left = offered.filter((each) => !chosen.includes(each));
    const offer = (each: OtherLevel): ColumnOffer => ({ key: each.level, name: each.name, label: `Split by ${each.name} too`, note: noteOf(made, each), group: each.group });
    const ahead = (each: OtherLevel) => each.varied || each.overridden;
    return { first: left.filter(ahead).map(offer), rest: left.filter((each) => !ahead(each)).map(offer) };
  }, [made, offered, chosen]);
  const hidden = hiding.hidden.map((level): ColumnOffer => {
    const name = split.names.get(level) ?? level;
    return { key: level, name, label: `Split by ${name} too`, note: "hidden in every tree" };
  });
  const keyOf = (level: string) => offered.find((each) => each.level === level)?.key;
  return {
    runs: hiding.runs, hidden: hiding.hidden, added: chosen.map((each) => each.level), first: [...hidden, ...first], others: rest,
    show: (level) => {
      const key = keyOf(level);
      if (key === undefined) hiding.show(level);
      else setKept((now) => [...now.filter((each) => each !== key), key]);
    },
    hide: (level) => {
      const key = keyOf(level);
      if (key === undefined) hiding.hide(level);
      else setKept((now) => now.filter((each) => each !== key));
    },
  };
}

/** Every setting of the runs' configurations (`/comparisons/config` over their experiments) as levels. */
export function comparedLevels(found: Pick<Found, "experiments" | "varying" | "shared" | "within">,
  experimentOf: (run: string) => string | null): OtherLevel[] {
  const place = new Map(found.experiments.map((experiment, at) => [experiment, at]));
  const facts = [...found.varying, ...found.shared, ...(found.within ?? [])];
  const names = settingLabels(facts.map((fact) => ({ name: settingKey(fact), of: "training" as const, values: [], seed: false })));
  return facts.map((fact, index) => {
    const key = settingKey(fact);
    return {
      level: key, key, name: fact.path.length ? names.get(key) ?? key : `${fact.component} entry`,
      varied: index < found.varying.length, overridden: fact.values.some((value) => byRecipe(value.origin)),
      of: (run) => {
        const value = fact.values[place.get(experimentOf(run) ?? "") ?? -1];
        return value?.present ? value.value : undefined;
      },
    };
  });
}

const NONE: readonly OtherLevel[] = [];

/** Reads the configurations `target`s name and what their runs recorded, drawing nothing: there only once they are
 * asked for. */
function ReadConfigurations({ target, onRead, onRecords }: {
  target: string; onRead: (found: Found | "failed" | null) => void; onRecords: (found: Records | null) => void;
}) {
  const init = useMemo(() => ({ params: { query: { target: target.split("\u0000") } } }), [target]);
  const found = useDomain("/api/v1/comparisons/config", init, { refetchOnWindowFocus: false });
  const records = useDomain("/api/v1/comparisons/records", init, { refetchOnWindowFocus: false });
  const read = found.data ?? (found.error ? "failed" : null);
  const recorded = records.data ?? null;
  useEffect(() => { onRead(read); }, [read, onRead]);
  useEffect(() => { onRecords(recorded); }, [recorded, onRecords]);
  return null;
}

/** What heads the columns of what the runs recorded beside their settings. */
const RECORDED = "Its code, environment and devices";

/** What two of the runs' records differ in (`recordColumns`) as levels. */
export function recordLevels(records: Records, experimentOf: (run: string) => string | null): OtherLevel[] {
  return recordColumns(records, []).map(({ level, name, of }) => ({
    level, key: level, name, varied: true, overridden: false, group: RECORDED,
    of: (run) => of.get(experimentOf(run) ?? "") ?? undefined,
  }));
}

export interface ComparedLevels {
  levels: readonly OtherLevel[];
  /** The list of columns was opened: they are read, and what the runs' records say. */
  ask: () => void;
  /** What is said in the list meanwhile, or when they cannot be read. */
  reading?: string;
  /** What reads them, drawn with the tree (null: not asked for). */
  reader: ReactNode;
}

/** The other settings of a tree of launches' runs, read once they are asked for, or while one of them is a column. */
export function useComparedLevels(made: TreeRuns): ComparedLevels {
  const [asked, setAsked] = useState(false);
  const [kept] = useRemembered<string[]>(addedKey(made), []);
  const [found, setFound] = useState<Found | "failed" | null>(null);
  const [records, setRecords] = useState<Records | null>(null);
  const { runs, experimentOf } = made;
  const target = useMemo(() => [...new Set(runs.flatMap((run) => {
    const experiment = experimentOf?.(run.run);
    return experiment ? [`launch:${experiment.slice("experiment:".length).split("/")[0]}`] : [];
  }))].sort().join("\u0000"), [runs, experimentOf]);
  const levels = useMemo(() => (experimentOf ? [...(found && found !== "failed" ? comparedLevels(found, experimentOf) : NONE),
    ...(records ? recordLevels(records, experimentOf) : NONE)] : NONE), [found, records, experimentOf]);
  const wanted = target !== "" && (asked || kept.length > 0);
  return {
    levels, ask: () => setAsked(true), reader: wanted ? <ReadConfigurations target={target} onRead={setFound} onRecords={setRecords} /> : null,
    reading: target === "" ? undefined : found === "failed" ? "the other settings cannot be read" : found ? undefined : wanted ? "reading the other settings…" : "",
  };
}
