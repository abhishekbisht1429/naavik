/** What the core tells of a tree's runs beside their own settings: the run each one started from (the training whose
 * checkpoint it was given; of an analysis, the one it analyses), read once per tree with the settings of those runs.
 * A setting they differ in is a column of the tree from the start, any other one offered (`sourceLevels`); a
 * checkpoint's path is written as the run that saved it (`checkpointNames`). And, asked, each run's score
 * (`runScores`), by the outcome chosen for its mission. */

import { keepPreviousData } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

import { ApiError } from "../../api/client";
import { useDomain } from "../../api/hooks";
import type { Model } from "../../api/models";
import { parseReference } from "../checkpoints/references";
import { useRemembered } from "../../ui/kept";
import {
  checkpointNames, type CheckpointSource, launchesFile, launchNumbers, type Overview, type OverviewAsked, overviewQuery,
} from "../comparisons/overview/overview";
import { type TreeRuns, valueCounts } from "./experimentTree";
import { type RunScores, runScores } from "./runScores";
import { comparedLevels, type OtherLevel } from "./treeColumns";

type StartedFrom = Model<"StartedFromView">;
type Found = Model<"ConfigComparisonView">;

/** How many settings of the runs started from are columns before the reader chooses: with more (runs of unlike
 * sessions), those a recipe gave come first and the rest are offered. */
export const SOURCE_COLUMNS_AT_FIRST = 6;
/** Asked for by their experiments up to this many runs; more, by their launches (an address is only so long). */
const NAMED_AT_MOST = 40;

/** The launches a tree's runs are of (or, of analyses, are analyses of). */
export function launchesOf(runs: TreeRuns): string[] {
  return [...new Set(runs.runs.flatMap((run) => {
    const experiment = runs.experimentOf?.(run.run);
    return experiment ? [experiment.slice("experiment:".length).split("/")[0]!] : [];
  }))].sort();
}

/** What a run's sources are told apart by, where one has several (it imports from several checkpoints): the import's
 * name, or the component given one. */
function givenTo(at: string): string {
  const [component, path] = at.includes(": ") ? at.split(": ") as [string, string] : [null, at];
  if (component !== null) return component;
  const [, name = at, place] = path.split(".");
  return name === "from" && place !== undefined && /^\d+$/.test(place) ? `import ${Number(place) + 1}` : name;
}

/** The runs a tree's runs started from, in the groups their settings are columns of: one group (`""`) where each
 * started from one run at most, whichever setting names it; else one for each place a checkpoint was given. */
export function sourceGroups(runs: TreeRuns, startedFrom: ReadonlyMap<string, readonly StartedFrom[]>): Map<string, Map<string, string>> {
  const of = (run: string) => startedFrom.get(runs.experimentOf?.(run) ?? "") ?? [];
  const several = runs.runs.some((run) => new Set(of(run.run).map((each) => each.experiment)).size > 1);
  const groups = new Map<string, Map<string, string>>();
  for (const { run } of runs.runs) {
    for (const each of of(run)) {
      const group = several ? givenTo(each.at) : "";
      if (!groups.has(group)) groups.set(group, new Map());
      if (!groups.get(group)!.has(run)) groups.get(group)!.set(run, each.experiment);
    }
  }
  return groups;
}

/** Every setting of the runs started from (`found`: their configurations compared) as levels of the tree, named
 * `source lr`; `group`: what heads them in the list of columns. */
export function sourceLevels(found: Pick<Found, "experiments" | "varying" | "shared" | "within">,
  groups: ReadonlyMap<string, ReadonlyMap<string, string>>, group: string): OtherLevel[] {
  return [...groups].flatMap(([given, sources]) => comparedLevels(found, (run) => sources.get(run) ?? null)
    .map((each) => ({ ...each, level: `source ${given}${given && " "}${each.level}`, key: `source ${given}${given && " "}${each.key}`,
      name: `${given}${given && " "}source ${each.name}`, group })));
}

/** Each checkpoint given as it is written, by its path and by its reference (`launch:<id>/<experiment>@2000`: how a
 * session may name it), whichever a run's setting has. */
function writtenAs(made: TreeRuns, startedFrom: ReadonlyMap<string, readonly StartedFrom[]>, names: ReadonlyMap<string, string>): Map<string, string> {
  const written = new Map(names);
  const given = [...startedFrom.values()].flat();
  for (const value of made.runs.flatMap((run) => [...run.values.values()])) {
    const reference = typeof value === "string" ? parseReference(value) : null;
    if (!reference) continue;
    const found = given.find((each) => each.launch === reference.launch && each.name === reference.experiment
      && (reference.iteration === null || each.iteration === null || each.iteration === reference.iteration));
    if (found && names.has(found.path)) written.set(value as string, names.get(found.path)!);
  }
  return written;
}

/** `made` split from the start by those of `levels` its runs differ in, `SOURCE_COLUMNS_AT_FIRST` at most; each
 * checkpoint given written by its name (`names`). */
export function withSources(made: TreeRuns, levels: readonly OtherLevel[], names: ReadonlyMap<string, string>): TreeRuns {
  const differ = new Set([...valueCounts(made.runs.map(({ run, checkpoints }) => ({
    run, checkpoints, values: new Map(levels.map((each) => [each.level, each.of(run)] as const)),
  })))].filter(([, count]) => count > 1).map(([level]) => level));
  const apart = levels.filter((each) => differ.has(each.level));
  const first = [...apart.filter((each) => each.overridden), ...apart.filter((each) => !each.overridden)].slice(0, SOURCE_COLUMNS_AT_FIRST);
  if (first.length === 0 && names.size === 0) return made;
  return {
    ...made, saidAs: names, arrived: first.map((each) => each.level),
    runs: made.runs.map((run) => ({ ...run, values: new Map([...run.values,
      ...first.flatMap((each) => { const value = each.of(run.run); return value === undefined ? [] : [[each.level, value] as const]; })]) })),
    names: new Map([...made.names, ...first.map((each) => [each.level, each.name] as const)]),
  };
}

const NOTHING: ReadonlyMap<string, readonly StartedFrom[]> = new Map();
const NO_LEVELS: readonly OtherLevel[] = [];

/** Each experiment's sources, and each of their checkpoints' path as it is written. */
function sourcesOf(overview: Pick<Overview, "experiments" | "launches"> | undefined) {
  if (!overview) return { startedFrom: NOTHING, names: new Map<string, string>() };
  const paths = new Map<string, CheckpointSource>();
  for (const each of overview.experiments.flatMap((experiment) => experiment.started_from ?? [])) {
    paths.set(each.path, { launch: each.launch, experiment: each.name, iteration: each.iteration, checkpoint: each.path.split("/").pop()! });
  }
  return {
    startedFrom: new Map(overview.experiments.map((experiment) => [experiment.experiment, experiment.started_from ?? []])),
    names: checkpointNames(paths, launchNumbers(overview)),
  };
}

/** What scores the runs, and to choose it. */
export interface Outcome {
  overview: Overview;
  asked: OverviewAsked;
  onAsk: (asked: OverviewAsked) => void;
  numbers: ReadonlyMap<string, number>;
  /** What was chosen for the mission is not of these runs: they are scored as if nothing was. */
  refused: boolean;
}

export interface RunsTold {
  /** The tree's runs, split by what the runs they started from differ in. */
  runs: TreeRuns;
  /** Every setting of those runs, to be split by too. */
  offered: readonly OtherLevel[];
  /** Asked `scored`, once read: the runs' scores (null: nothing scores them) and what they are of. */
  scores: RunScores | null;
  outcome: Outcome | null;
}

/** How often the runs are read again while one of them runs or waits. */
const LIVE_EVERY_MS = 30_000;
const NOTHING_ASKED: OverviewAsked = {};

/** What is told of `made`'s runs, read as the tree is first drawn: the tree is drawn meanwhile, and without it where
 * it cannot be read. `scored`: their scores too, by the outcome chosen for their mission file (`file`, or as the core
 * names it), the same as on that mission's page. */
export function useRunsTold(made: TreeRuns, { scored = false, file = null }: { scored?: boolean; file?: string | null } = {}): RunsTold {
  const target = useMemo(() => launchesOf(made).map((launch) => `launch:${launch}`), [made]);
  const targets = target.join("\u0000");
  const [fileRead, setFileRead] = useState<string | null>(null);
  const [kept, setKept] = useRemembered<OverviewAsked>(`missionOverview:asked:${file ?? fileRead ?? targets}`, NOTHING_ASKED);
  // The launches a mission's page shows are that page's own: these are the tree's.
  const wanted = useMemo(() => { const { launches: _, ...outcome } = kept; return scored ? outcome : NOTHING_ASKED; }, [kept, scored]);
  const asks = Object.keys(wanted).length > 0;
  const query = useMemo(() => ({ params: { query: overviewQuery({ targets: target }, wanted) } }), [targets, wanted]); // eslint-disable-line react-hooks/exhaustive-deps
  const plain = useMemo(() => ({ params: { query: { target } } }), [targets]); // eslint-disable-line react-hooks/exhaustive-deps
  const reading = {
    refetchOnWindowFocus: false, placeholderData: keepPreviousData,
    refetchInterval: ({ state }: { state: { data?: Overview } }) => (scored && state.data?.experiments.some(goesOn) ? LIVE_EVERY_MS : false as const),
  };
  const chosen = useDomain("/api/v1/missions/overview", query, { ...reading, enabled: target.length > 0 });
  const refused = asks && chosen.error instanceof ApiError && chosen.error.status >= 400 && chosen.error.status < 500;
  const unchosen = useDomain("/api/v1/missions/overview", plain, { ...reading, enabled: target.length > 0 && refused });
  const overview = refused ? unchosen.data : chosen.data;
  const named = overview ? launchesFile(overview, overview.launches.map((launch) => launch.launch)) : null;
  useEffect(() => { if (named !== null) setFileRead(named); }, [named]);
  const { startedFrom, names } = useMemo(() => sourcesOf(overview), [overview]);
  const groups = useMemo(() => sourceGroups(made, startedFrom), [made, startedFrom]);
  const sources = useMemo(() => {
    const experiments = [...new Set([...groups.values()].flatMap((group) => [...group.values()]))].sort();
    return experiments.length <= NAMED_AT_MOST ? experiments
      : [...new Set(experiments.map((each) => `launch:${each.slice("experiment:".length).split("/")[0]}`))];
  }, [groups]);
  const sourceQuery = useMemo(() => ({ params: { query: { target: sources } } }), [sources.join("\u0000")]); // eslint-disable-line react-hooks/exhaustive-deps
  const settings = useDomain("/api/v1/comparisons/config", sourceQuery, { enabled: sources.length > 0, refetchOnWindowFocus: false });
  const heading = overview?.kind === "analysis" ? "Of the run it analyses" : "Of the run it started from";
  const offered = useMemo(() => (settings.data && sources.length > 0 ? sourceLevels(settings.data, groups, heading) : NO_LEVELS),
    [settings.data, sources.length, groups, heading]);
  const written = useMemo(() => writtenAs(made, startedFrom, names), [made, startedFrom, names]);
  const runs = useMemo(() => withSources(made, offered, written), [made, offered, written]);
  const scores = useMemo(() => (scored && overview ? runScores(overview, made) : null), [scored, overview, made]);
  return {
    runs, offered, scores,
    outcome: scored && overview ? {
      overview, asked: refused ? NOTHING_ASKED : wanted, numbers: launchNumbers(overview), refused,
      onAsk: (next) => setKept((now) => ({ ...next, launches: now.launches })),
    } : null,
  };
}

/** Whether a run may yet write more to score it by. */
const goesOn = (experiment: Pick<Overview["experiments"][number], "state">) => experiment.state === "running" || experiment.state === "queued";
