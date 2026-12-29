/** What an analysis launch analysed, counted. What each experiment analysed is the core's
 * (`MissionStatus.analysed`). */

import type { Model } from "../../api/models";

type Analysed = Model<"MissionStatus">["analysed"];

/** How many training runs and how many checkpoint iterations `analysed` names (a run of each launch counted apart). */
export function analysedCounts(analysed: Analysed): { runs: number; iterations: number } {
  const all = Object.values(analysed);
  return {
    runs: new Set(all.map((each) => `${each.mission}\u0000${each.experiment}`)).size,
    iterations: new Set(all.flatMap((each) => (each.iteration === null ? [] : [each.iteration]))).size,
  };
}
