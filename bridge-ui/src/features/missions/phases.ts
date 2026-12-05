import type { Model } from "../../api/models";
import { isActive, isRunning } from "./status";

type Row = Model<"ExperimentState">;

export type PhaseStatus = { tone: "done" | "failed" | "pending" | "running" | "neutral"; label: string };

const completed: PhaseStatus = { tone: "done", label: "Completed" };
const failed: PhaseStatus = { tone: "failed", label: "Failed" };
const running: PhaseStatus = { tone: "running", label: "Running" };
const pending: PhaseStatus = { tone: "pending", label: "Pending" };
const unknown: PhaseStatus = { tone: "neutral", label: "Status unavailable" };
const DONE = new Set(["done", "reused", "completed", "succeeded", "built", "prepared", "already ready", "made ready meanwhile", "ran on login"]);
/** A step that found its environment or data ready (`reused`; `already ready` in missions from before). */
const REUSED = new Set(["reused", "already ready"]);
const FAILED = new Set(["timeout", "out_of_memory", "node_fail", "boot_fail", "deadline", "revoked", "ended without a record"]);
const STOPPED = new Set(["cancelled", "interrupted", "preempted"]);

export function hasExperimentError(row: Row): boolean {
  return row.state.startsWith("failed") || FAILED.has(row.state);
}

function launchPhase(mission: Model<"Mission">): PhaseStatus {
  if (mission.state === "launching") return running;
  if (mission.state === "launching_or_interrupted" || mission.status === "needs reconciliation") {
    return { tone: "neutral", label: "Outcome uncertain" };
  }
  if (mission.state === "submit_interrupted") return { tone: "failed", label: "Interrupted" };
  if (mission.status === "failed" || mission.state === "submit_failed") return failed;
  if (mission.status === "staged") return { tone: "pending", label: "Staged" };
  if (mission.status === "submitted") return completed;
  return unknown;
}

export function missionPhases(data: Model<"MissionStatus">) {
  const launch = launchPhase(data.mission);
  const summarize = (rows: Row[], setup: boolean): PhaseStatus => {
    if (rows.some(isRunning)) return running;
    if (rows.some(isActive)) return pending;
    if (rows.some(hasExperimentError)) return failed;
    if (rows.some((row) => row.blocked_by || row.state === "not started")) return { tone: "failed", label: "Blocked" };
    if (rows.length && rows.every((row) => DONE.has(row.state))) {
      return setup && rows.every((row) => REUSED.has(row.state)) ? { tone: "done", label: "Reused" } : completed;
    }
    if (rows.some((row) => STOPPED.has(row.state))) return { tone: "neutral", label: "Stopped" };
    if (data.problem) return unknown;
    if (setup && !rows.length && launch === completed) return { tone: "neutral", label: "Not required" };
    if (rows.some((row) => row.state === "not submitted yet") || ["pending", "running"].includes(launch.tone)) return pending;
    return unknown;
  };
  return { launch, setup: summarize(data.steps, true), run: summarize(data.experiments, false) };
}
