/** What a tree's runs score: each run's reading of the outcome chosen, and how scores are drawn (as on their mission's
 * page: the worst to the best in one ramp of colours, the best in gold). Pure: read by `useRunsTold`, drawn by
 * `ExperimentTree`. */

import type { Model } from "../../api/models";
import { type Overview, scoreFormat, scoredBy, scoring } from "../comparisons/overview/overview";
import type { TreeRuns } from "./experimentTree";

type Placed = Model<"OverviewExperimentView">;

/** What a run has in place of a score: its launch's metrics are on another machine; or none is written yet. */
export type NoRunScore = "not here" | "no score";

export interface RunScore {
  value: number;
  /** It is still running, or stopped before its end: its score so far. */
  soFar: boolean;
}

export interface RunScores {
  /** What they are scores of, as the column says it on hover: `validation/accuracy, higher is better`. */
  said: string;
  of: ReadonlyMap<string, RunScore>;
  /** Why the other runs have none. */
  without: (run: string) => NoRunScore;
  worst: number;
  best: number;
  /** The run with the best score (of those that finished, where one did); null: no run has one. */
  bestRun: string | null;
  format: (value: number) => string;
  /** The run that scores best of `runs` (a closed branch's); null: none has a score. */
  bestOf: (runs: readonly string[]) => string | null;
}

/** The scores of `made`'s runs, as `overview` reads them; null: nothing scores them, and none is of a launch whose
 * metrics are elsewhere. */
export function runScores(overview: Overview, made: TreeRuns): RunScores | null {
  const outcome = scoring(overview);
  const elsewhere = new Set(overview.launches.filter((launch) => !launch.here).map((launch) => launch.launch));
  if (!outcome && elsewhere.size === 0) return null;
  const placed = new Map<string, Placed>(overview.experiments.map((experiment) => [experiment.experiment, experiment]));
  const experimentOf = (run: string) => made.experimentOf?.(run) ?? "";
  const of = new Map(made.runs.flatMap(({ run }) => {
    const experiment = placed.get(experimentOf(run));
    return experiment && experiment.value !== null && Number.isFinite(experiment.value)
      ? [[run, { value: experiment.value, soFar: experiment.state !== "finished" }] as const] : [];
  }));
  const higher = outcome?.higher_is_better !== false;
  const best = (runs: readonly string[]) => runs.reduce<string | null>((found, run) => {
    const [mine, theirs] = [of.get(run), found === null ? undefined : of.get(found)];
    if (!mine) return found;
    if (!theirs || (theirs.soFar && !mine.soFar)) return run;
    if (mine.soFar && !theirs.soFar) return found;
    return (higher ? mine.value > theirs.value : mine.value < theirs.value) ? run : found;
  }, null);
  const values = [...of.values()].map((score) => score.value);
  const [low, high] = values.length ? [Math.min(...values), Math.max(...values)] : [0, 0];
  return {
    said: outcome ? `${scoredBy(overview).tag}, ${higher ? "higher" : "lower"} is better` : "no metric is here to read",
    of, without: (run) => (elsewhere.has(experimentOf(run).slice("experiment:".length).split("/")[0]!) ? "not here" : "no score"),
    worst: higher ? low : high, best: higher ? high : low, bestRun: best(made.runs.map((run) => run.run)), format: scoreFormat(values), bestOf: best,
  };
}
