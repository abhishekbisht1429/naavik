/** A mission's status as its page and its notifications read it: one
 * query, read again while any of its experiments or steps is active. */

import { useDomain } from "../../api/hooks";
import type { Model } from "../../api/models";
import { REFRESH_MS } from "./launchStates";

type Experiment = Model<"ExperimentState">;

const ACTIVE_STATES = new Set(["running", "pending", "waiting", "held", "queued", "submitted", "staged"]);
const RUNNING_STATES = new Set(["running", "running on login", "completing"]);

export function isRunning(row: Experiment): boolean {
  return RUNNING_STATES.has(row.state);
}

/** Whether an experiment (or step) may still change: refresh while one may. */
export function isActive(row: Experiment): boolean {
  return row.in_queue || ACTIVE_STATES.has(row.state) || isRunning(row);
}

/** States of an experiment that Resume picks up (cancelled: its job may still be ending, after which resume
 * reads it as interrupted). */
export const RESUMABLE_STATES: ReadonlySet<string> = new Set(["interrupted", "ended without a record", "cancelled"]);

/** Whether the launch may still be submitting it: its experiments come then. */
const LAUNCHING_STATES = new Set(["launching", "launching_or_interrupted"]);

/** Whether the mission's launch runs, or may. */
export function launching(mission: Model<"Mission">): boolean {
  return LAUNCHING_STATES.has(mission.state ?? "");
}

/** A mission's status, read again while it may be launching, any of its
 * experiments or steps is active, or an end is still to be settled (a run that
 * stopped is asked about again before "ended without a record" is its end): one query, shared by its page and by its notifications. */
export function useMissionStatus(mission: string, setupStages = false) {
  return useDomain(
    "/api/v1/missions/{mission}",
    { params: { path: { mission }, ...(setupStages ? { query: { setup_stages: true } } : {}) } },
    {
      refetchInterval: (query) => {
        const data = query.state.data;
        if (!data) return false;
        const changing = launching(data.mission) || [...data.experiments, ...data.steps].some(isActive)
          || (data.experiments.length > 0 && !data.mission.state_is_final);
        return changing ? REFRESH_MS : false;
      },
    },
  );
}

