import type { Model } from "../../api/models";
import { isActive, isRunning } from "./status";

type Row = Model<"ExperimentState">;

export const PHASES = ["launch", "setup", "run"] as const;
export type Phase = (typeof PHASES)[number];
export const phaseTitles: Record<Phase, string> = { launch: "Launch", setup: "Setup", run: "Experiment Run" };

export type PhaseTone = "done" | "failed" | "stopped" | "pending" | "running" | "neutral";
/** `skipped`: the launch went past it with nothing for it to do (setup not required). */
export type PhaseStatus = { tone: PhaseTone; label: string; skipped?: true };

/** The tone of the line from each phase to the next: the phase's, or past a skipped one the line's
 * that reached it (the flow goes on through it). */
export function lineTones(phases: Record<Phase, PhaseStatus>): Record<Phase, PhaseTone> {
  const tones = {} as Record<Phase, PhaseTone>;
  let reaching: PhaseTone | null = null;
  for (const phase of PHASES) {
    const status = phases[phase];
    tones[phase] = status.skipped && reaching !== null ? reaching : status.tone;
    reaching = tones[phase];
  }
  return tones;
}

const completed: PhaseStatus = { tone: "done", label: "Completed" };
const failed: PhaseStatus = { tone: "failed", label: "Failed" };
const running: PhaseStatus = { tone: "running", label: "Running" };
const pending: PhaseStatus = { tone: "pending", label: "Pending" };
const waiting: PhaseStatus = { tone: "pending", label: "Waiting" };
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
  if (mission.state === "submit_interrupted") return { tone: "stopped", label: "Interrupted" };
  if (mission.status === "failed" || mission.state === "submit_failed") return failed;
  if (mission.status === "staged") return { tone: "pending", label: "Staged" };
  if (mission.status === "submitted") return completed;
  return unknown;
}

export function launchPhases(data: Model<"MissionStatus">) {
  const launch = launchPhase(data.mission);
  const summarize = (rows: Row[], setup: boolean): PhaseStatus => {
    if (rows.some(isRunning)) return running;
    const active = rows.filter(isActive);
    if (active.length) {
      return active.every((row) => row.state === "held" || row.waiting_for === "held")
        ? { tone: "pending", label: "Held" } : waiting;
    }
    if (rows.some(hasExperimentError)) return failed;
    if (rows.some((row) => row.blocked_by || row.state === "not started")) return { tone: "neutral", label: "Blocked" };
    if (rows.length && rows.every((row) => DONE.has(row.state))) {
      return setup && rows.every((row) => REUSED.has(row.state)) ? { tone: "done", label: "Reused" } : completed;
    }
    if (rows.some((row) => STOPPED.has(row.state))) return { tone: "stopped", label: "Stopped" };
    if (data.problem) return unknown;
    if (setup && !rows.length && launch === completed) return { tone: "neutral", label: "Not required", skipped: true };
    if (rows.some((row) => row.state === "not submitted yet")) {
      return launch.tone === "failed" || launch.tone === "stopped" ? { tone: "neutral", label: "Not submitted" } : pending;
    }
    if (launch.tone === "pending" || launch.tone === "running") return pending;
    return unknown;
  };
  return { launch, setup: summarize(data.steps, true), run: summarize(data.experiments, false) };
}
