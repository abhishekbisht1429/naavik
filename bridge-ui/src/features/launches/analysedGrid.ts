/** What an analysis launch analysed, arranged: for each training launch it read, the training runs down and their
 * checkpoints' iterations across, with the launch's own experiments at each. What each experiment analysed is the
 * core's (`MissionStatus.analysed`); this only places them. */

import type { Model } from "../../api/models";

type Analysed = Model<"MissionStatus">["analysed"];

/** One analysed training launch's table. */
export interface AnalysedTable {
  /** The training launch analysed. */
  source: string;
  /** Its runs analysed, by name. */
  runs: string[];
  /** The iterations of the checkpoints analysed, ascending; null (last): one chosen when its analysis starts. */
  iterations: (number | null)[];
  /** The analysis launch's experiments of `run` at `iteration` (several: the analysis was run with several
   * settings of its own), by name. */
  at: (run: string, iteration: number | null) => string[];
}

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** A table per training launch analysed: those of `sources` first, in their order, then any other `analysed`
 * names. */
export function analysedTables(analysed: Analysed, sources: string[]): AnalysedTable[] {
  const named = [...new Set([...sources, ...Object.values(analysed).map((each) => each.mission)])];
  return named.flatMap((source) => {
    const cells = new Map<string, string[]>();
    const key = (run: string, iteration: number | null) => `${iteration ?? ""}@${run}`;
    const own = Object.entries(analysed).filter(([, each]) => each.mission === source);
    for (const [experiment, each] of own) {
      const at = key(each.experiment, each.iteration);
      cells.set(at, [...(cells.get(at) ?? []), experiment].sort(byName));
    }
    if (own.length === 0) return [];
    const known = [...new Set(own.flatMap(([, each]) => (each.iteration === null ? [] : [each.iteration])))].sort((a, b) => a - b);
    return [{
      source,
      runs: [...new Set(own.map(([, each]) => each.experiment))].sort(byName),
      iterations: own.some(([, each]) => each.iteration === null) ? [...known, null] : known,
      at: (run, iteration) => cells.get(key(run, iteration)) ?? [],
    }];
  });
}

/** How many training runs and how many checkpoint iterations `analysed` names (a run of each launch counted apart). */
export function analysedCounts(analysed: Analysed): { runs: number; iterations: number } {
  const all = Object.values(analysed);
  return {
    runs: new Set(all.map((each) => `${each.mission}\u0000${each.experiment}`)).size,
    iterations: new Set(all.flatMap((each) => (each.iteration === null ? [] : [each.iteration]))).size,
  };
}
