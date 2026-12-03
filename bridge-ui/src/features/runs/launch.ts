/** What a run's record says of its launch, and how it agrees with its experiment. */

import type { Model } from "../../api/models";

export type Run = Model<"RunSummary">;

/** The experiment and attempt a run's launch names, when it is a mission's. */
export function launchOf(run: Run): { task: string | null; attempt: number | null } {
  const launch = (run.launch ?? {}) as { task?: unknown; attempt?: unknown };
  return {
    task: typeof launch.task === "string" ? launch.task : null,
    attempt: typeof launch.attempt === "number" ? launch.attempt : null,
  };
}

/** The runs picked to compare: at most two, the earliest picked dropped. */
export function pick(picked: string[], run: string): string[] {
  return picked.includes(run) ? picked.filter((id) => id !== run) : [...picked, run].slice(-2);
}

/** The run states that say how a run ended. */
const ENDED = new Set(["done", "failed", "interrupted"]);

/** Where an ended experiment and the run record of its last attempt say
 * different things about whether it succeeded; null when they agree, or one
 * does not say. */
export function disagreement(experiment: { state: string; attempt: number | null; active: boolean }, runs: Run[]): string | null {
  if (experiment.active) return null;
  const last = runs
    .filter((run) => launchOf(run).attempt === experiment.attempt && ENDED.has(run.state))
    .sort((a, b) => (a.run_id < b.run_id ? 1 : -1))[0];
  if (!last || (last.state === "done") === (experiment.state === "done")) return null;
  return `the mission says it is ${experiment.state}; the run record ${last.run_id} says ${last.state}`;
}
