/** A state (a mission's, an experiment's, a run's) as a coloured badge. */

import { Badge } from "@mantine/core";

/** The colour a state's badge (and anything else saying a state) has: good, running, waiting, bad, stopped, other. */
export type StateTone = "green" | "blue" | "yellow" | "red" | "orange" | "gray";

const COLOURS: Record<string, StateTone> = {
  completed: "green",
  succeeded: "green",
  finished: "green",
  done: "green",
  running: "blue",
  pending: "yellow",
  waiting: "yellow",
  held: "yellow",
  queued: "yellow",
  submitted: "yellow",
  staged: "yellow",
  "not submitted yet": "gray",
  failed: "red",
  partly_failed: "red",
  timeout: "red",
  out_of_memory: "red",
  node_fail: "red",
  preempted: "orange",
  interrupted: "orange",
  launching: "blue",
  launching_or_interrupted: "orange",
  submit_failed: "red",
  submit_interrupted: "orange",
  needs_reconciliation: "orange",
  "not started": "red",
  // Its job's submission was refused: it will not run (the core's `NEVER_RAN_STATES`).
  refused: "red",
  "ended without a record": "red",
  built: "green",
  prepared: "green",
  "already ready": "green",
  reused: "green",
  "made ready meanwhile": "green",
  "running on login": "blue",
  "ran on login": "green",
  // Stopped on purpose: as interrupted and preempted are (Home's "Stopped", the overview's stopped).
  cancelled: "orange",
};

export function stateTone(state: string): StateTone {
  return COLOURS[state] ?? (state.startsWith("failed") ? "red" : "gray");
}

export function stateLabel(state: string): string {
  const label = state.replaceAll("_", " ");
  return label === "already ready" || label === "reused" ? "Reused" : label;
}

export function StateBadge({ state }: { state: string }) {
  return (
    <Badge color={stateTone(state)} variant="light" tt="none"
      style={{ width: "max-content", maxWidth: "none", flexShrink: 0 }}>
      {stateLabel(state)}
    </Badge>
  );
}
