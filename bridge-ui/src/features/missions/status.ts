/** A mission's status as its page and its notifications read it: one
 * query, read again while any of its experiments or steps is active. */

import { useDomain } from "../../api/hooks";
import type { Model } from "../../api/models";
import { REFRESH_MS } from "./MissionsPage";

type Experiment = Model<"ExperimentState">;

const ACTIVE_STATES = new Set(["running", "pending", "queued", "submitted", "staged"]);

/** Whether an experiment (or step) may still change: refresh while one may. */
export function isActive(row: Experiment): boolean {
  return row.in_queue || ACTIVE_STATES.has(row.state);
}

/** A mission's status, read again while any of its experiments or steps is
 * active: one query, shared by its page and by its notifications. */
export function useMissionStatus(mission: string) {
  return useDomain(
    "/api/v1/missions/{mission}",
    { params: { path: { mission } } },
    {
      refetchInterval: (query) => {
        const data = query.state.data;
        return data && [...data.experiments, ...data.steps].some(isActive) ? REFRESH_MS : false;
      },
    },
  );
}

