/** A mission's own events (launch, resume, cancel) as a timeline. */

import type { StreamBatch, StreamedEvent } from "../../api/stream";

/** The event types the timeline asks its stream for. */
export const TIMELINE_TYPES = "mission.*";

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

/** One line saying what an event was. */
export function describe(event: StreamedEvent): string {
  const data = event.data;
  switch (event.type) {
    case "mission.submitted":
      return `Submitted ${count(data.experiments, "experiment")} as ${count(data.jobs, "job")}`;
    case "mission.attempt_started":
      return `Attempt ${String(data.attempt)}: resubmitted ${count(data.experiments, "experiment")}`;
    case "mission.cancel_requested":
      return `Cancel requested for ${count(data.targets, "job")}`;
    default:
      return `${event.type} ${JSON.stringify(data)}`;
  }
}
