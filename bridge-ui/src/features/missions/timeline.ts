/** A mission's own events (launch, how experiments ended, resume, cancel) as a timeline. */

import type { StreamBatch, StreamedEvent } from "../../api/stream";

/** The event types the timeline asks its stream for (what a launch says
 * as it goes is in its own section). */
export const TIMELINE_TYPES =
  "mission.submitted,mission.launch_ended,mission.experiments_ended,mission.attempt_*,mission.cancel_*";

/** The most events the timeline keeps (the latest). */
export const KEPT_EVENTS = 200;

export function foldTimeline(events: StreamedEvent[], batch: StreamBatch): StreamedEvent[] {
  const all = batch.reset ? batch.events : [...events, ...batch.events];
  return all.slice(-KEPT_EVENTS);
}

function count(value: unknown, what: string): string {
  const length = Array.isArray(value) ? value.length : Object.keys((value as object | null) ?? {}).length;
  return `${length} ${what}${length === 1 ? "" : "s"}`;
}

/** How experiments ended: how many in each state, and in which attempt when one. */
function ended(data: Record<string, unknown>): string {
  const states = Object.values((data.states as Record<string, string> | undefined) ?? {});
  const byState = new Map<string, number>();
  for (const state of states) byState.set(state, (byState.get(state) ?? 0) + 1);
  const attempts = new Set(Object.values((data.attempts as Record<string, number> | undefined) ?? {}));
  const where = attempts.size === 1 ? ` in attempt ${[...attempts][0]}` : "";
  return `Ended${where}: ${[...byState].map(([state, count]) => `${count} ${state}`).join(", ")}`;
}

/** One line saying what an event was. */
export function describe(event: StreamedEvent): string {
  const data = event.data;
  switch (event.type) {
    case "mission.submitted":
      return `Submitted ${count(data.experiments, "experiment")} as ${count(data.jobs, "job")}`;
    case "mission.launch_ended":
      return `Launch ended: ${String(data.status)}`;
    case "mission.experiments_ended":
      return ended(data);
    case "mission.attempt_started":
      return `Attempt ${String(data.attempt)}: resubmitted ${count(data.experiments, "experiment")}`;
    case "mission.cancel_requested":
      return `Cancel requested for ${count(data.targets, "job")}`;
    default:
      return `${event.type} ${JSON.stringify(data)}`;
  }
}
