/** A state (a mission's, an experiment's, a run's) as a coloured badge. */

import { Badge } from "@mantine/core";

const COLOURS: Record<string, string> = {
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
  "ended without a record": "red",
  built: "green",
  prepared: "green",
  "already ready": "green",
  reused: "green",
  "made ready meanwhile": "green",
  "running on login": "blue",
  "ran on login": "green",
  cancelled: "gray",
};

export function stateLabel(state: string): string {
  const label = state.replaceAll("_", " ");
  return label === "already ready" || label === "reused" ? "Reused" : label;
}

export function StateBadge({ state }: { state: string }) {
  return (
    <Badge color={COLOURS[state] ?? (state.startsWith("failed") ? "red" : "gray")} variant="light" tt="none"
      style={{ width: "max-content", maxWidth: "none", flexShrink: 0 }}>
      {stateLabel(state)}
    </Badge>
  );
}
