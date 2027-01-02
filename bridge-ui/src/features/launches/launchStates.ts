/**
 * The bridge's observer of its launches' states, as a view shows launches: while the view is shown,
 * the bridge asks every host about its launches whose state is not final (`GET /launch-states/events`
 * says each time one answered), keeps what it said, and the view reads its launches again; meanwhile
 * each launch shows as last observed.
 */
import { useEffect } from "react";

import { useStream } from "../../api/hooks";
import type { ApiError } from "../../api/client";
import type { Model } from "../../api/models";
import { type StreamBatch, streamUrl } from "../../api/stream";

/** How often what is shown of launches is read again while it may change. */
export const REFRESH_MS = 10_000;

type Mission = Model<"Mission">;

/** What the observer said since the view opened: the launches whose hosts answered, how many
 * answers came, and why its last round failed (null: it did not). */
export interface Observed {
  answered: ReadonlySet<string>;
  answers: number;
  failed: string | null;
}

export const NOT_OBSERVED: Observed = { answered: new Set(), answers: 0, failed: null };

export function foldObserved(state: Observed, batch: StreamBatch): Observed {
  let { answers, failed } = state;
  const answered = new Set(state.answered);
  for (const event of batch.events) {
    if (event.type === "launch.states_observed") {
      answers += 1;
      failed = null;
      for (const mission of (event.data.missions as string[] | undefined) ?? []) answered.add(mission);
    } else if (event.type === "launch.observing_failed") {
      failed = String(event.data.problem);
    }
  }
  return { answered, answers, failed };
}

export interface LaunchObservation {
  /** Whether `launch`'s host is still to answer since the view opened (never for a final state). */
  waiting: (launch: Mission) => boolean;
  /** Why the states cannot be asked for now: the stream refused, or its last round failed. */
  problem: ApiError | string | null;
}

/** Observes the launches while shown, calling `reread` (the view's launches query) each time a host
 * answered. */
export function useLaunchObservation(reread: () => unknown): LaunchObservation {
  const observed = useStream(streamUrl("/api/v1/launch-states/events", { path: undefined }), foldObserved, NOT_OBSERVED, null);
  const { answers } = observed.state;
  useEffect(() => {
    if (answers > 0) void reread();
    // Only an answer reads them again; `reread` changes with each render.
  }, [answers]);
  const stopped = observed.error !== null;
  return {
    waiting: (launch) => !stopped && !launch.state_is_final && !observed.state.answered.has(launch.mission),
    problem: observed.error ?? observed.state.failed,
  };
}
