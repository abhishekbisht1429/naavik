/** How far a launch's runs are, as the launch tree draws it: each run's state from its own session events
 * (the launch's progress stream, `launch.run_progress`) and, where those say nothing, its scheduler state;
 * and the marks of its row — a line grown to its iteration, a dim tick at its last one, a marker where it
 * ended. */

import type { StreamBatch } from "../../api/stream";
import type { TreeCheckpoint, TreeRuns } from "./experimentTree";
import { placeWithoutPlan, planOf, type RunPlan, type RunStrip, runStrip, samePlan, stagePlace, stageSaid } from "./runStages";

/** One run's progress, as the launch's progress stream says it (`launch.run_progress`). */
export interface RunProgress {
  experiment: string;
  iteration: number | null;
  per_second: number | null;
  max_iterations: number | null;
  /** The iterations of the checkpoints it saved since the stream first read it. */
  checkpoints: number[];
  stopping: string | null;
  /** How its run ended: ok, failed, interrupted (null: not ended). */
  finished: string | null;
  /** The attempt its state is about, as its latest `run.started` names it (null or absent: not said, the launch's own). */
  attempt?: number | null;
  /** The stage it is at: its phase and the component whose work it is (null or absent: not said). */
  phase?: string | null;
  component?: string | null;
  /** The stages it goes through (`session.plan`, read by `planOf`; null or absent: not said). */
  plan?: unknown;
}

/** The progress stream's event of one run's progress. */
export const RUN_PROGRESS = "launch.run_progress";

export type RunState = "queued" | "running" | "stopping" | "completed" | "failed" | "cancelled";

/** What the tree draws of a run's progress. */
export interface TreeRunProgress {
  state: RunState;
  /** The iteration it is at (null: not said). */
  iteration: number | null;
  /** The iteration it trains to (null: not known). */
  total: number | null;
  /** Iterations a second lately (null: not known). */
  perSecond: number | null;
  /** The later attempt (a resume or retry: 2 and on) its state is about; absent for the launch's own. */
  attempt?: number;
  /** Where it stands by stage, for a run drawn by stage and not along training (`withStages`): how far along
   * its strip (0 to 1; null: it said nothing of where it is), and what it runs, or where it stopped, in words. */
  stage?: { position: number | null; said: string };
}

/** Scheduler states in which a run has not started. */
const NOT_STARTED = new Set(["pending", "waiting", "held", "queued", "submitted", "staged", "not submitted yet"]);

/** The other ends by failing (the core's `FAILED_STATES`), and what will never run (its `NEVER_RAN_STATES`: a
 * step it runs after did not complete, its job's submission was refused). */
const FAILED = new Set(["ended without a record", "timeout", "out_of_memory", "node_fail", "boot_fail", "deadline", "revoked",
  "not started", "refused"]);
/** Scheduler states that say nothing of how a run stands (the core's `NOT_KNOWN_STATES`): as if it gave none. */
const NOT_KNOWN = new Set(["unknown", "cancel failed"]);

/** A run's scheduler state where it says how the run stands; else undefined (none, or one of `NOT_KNOWN`). */
export function scheduledState(state: string | undefined): string | undefined {
  return state === undefined || NOT_KNOWN.has(state) ? undefined : state;
}

/** A scheduler's state, as one of the tree's ended states (null: not ended). */

function endedState(state: string): RunState | null {
  if (state === "done" || state === "completed" || state === "succeeded") return "completed";
  if (state === "cancelled" || state === "interrupted" || state === "preempted") return "cancelled";
  if (state.startsWith("failed") || FAILED.has(state)) return "failed";
  return null;
}

/** Which of a run's two sources is about its later attempt: its session events (`said`: the attempt their
 * latest `run.started` names) or its status (`row`: the attempt its row is about); "same" too when either
 * does not say (null or absent). A resumed run's status moves to its new attempt when it is resumed, its
 * events only once that attempt starts running; a status not read again since lags behind its events. */
export function laterSource(said: number | null | undefined, row: number | null | undefined): "events" | "status" | "same" {
  if (said == null || row == null || said === row) return "same";
  return said > row ? "events" : "status";
}

/** A run's state: how its run ended, by its own events first, then by its scheduler; running once it has
 * said anything, or its scheduler says it runs; queued before. `progress`: its progress on the stream
 * (undefined: not said yet); `scheduled`: its scheduler state (undefined: not known); `attempt`: the attempt
 * its status is about. What a source says of an earlier attempt than the other's is not how this one stands:
 * events of an attempt before its status's leave its state to its scheduler (queued while its new attempt
 * waits), and a status of an attempt before its events' is not asked. */
export function runState(progress: RunProgress | undefined, state?: string, attempt?: number | null): RunState {
  const scheduled = scheduledState(state);
  const later = progress ? laterSource(progress.attempt, attempt) : "same";
  return later === "status" ? stateOf(undefined, scheduled) : later === "events" ? stateOf(progress) : stateOf(progress, scheduled);
}

/** A run's state from what its events and its scheduler say of the same attempt (`runState`). */
function stateOf(progress: RunProgress | undefined, scheduled?: string): RunState {
  if (progress?.finished) {
    return progress.finished === "ok" ? "completed" : progress.finished === "failed" ? "failed" : "cancelled";
  }
  const ended = scheduled === undefined ? null : endedState(scheduled);
  if (ended) return ended;
  if (progress && (progress.iteration !== null || scheduled === undefined || !NOT_STARTED.has(scheduled))) {
    return progress.stopping ? "stopping" : "running";
  }
  if (scheduled === "running") return "running";
  return "queued";
}

/** What the tree draws of a run, from its progress and its scheduler state. */
export function treeProgressOf(progress: RunProgress | undefined, scheduled?: string, attempt?: number): TreeRunProgress {
  // The later of its status's attempt and its events'.
  const shown = Math.max(attempt ?? 1, progress?.attempt ?? 1);
  return {
    state: runState(progress, scheduled, attempt),
    iteration: progress?.iteration ?? null,
    total: progress?.max_iterations ?? null,
    perSecond: progress?.per_second ?? null,
    ...(shown > 1 ? { attempt: shown } : {}),
  };
}

/** Each run's latest progress, after a batch of the stream's events. */
export function foldProgress(before: ReadonlyMap<string, RunProgress>, batch: StreamBatch): ReadonlyMap<string, RunProgress> {
  const after = new Map(before);
  for (const event of batch.events) {
    if (event.type !== RUN_PROGRESS) continue;
    const progress = event.data as unknown as RunProgress;   // the stream's `launch.run_progress`, as the bridge sends it
    after.set(progress.experiment, progress);
  }
  return after;
}

/** How a run's line ends where it stopped short: failed or cancelled (a completed one's line just reaches its end;
 * how every run stands is its status icon's, `RunStatusIcon`). */
export type EndMarker = "failed" | "cancelled";

/** The marks of a run's row, in pixels. */
export interface ProgressMarks {
  /** The line from its start to where it is (null: none, it has not started). */
  line: [number, number] | null;
  /** Whether the line's head pulses: it runs and its total is not known. */
  pulse: boolean;
  /** The dim tick at its last iteration, while it has not ended (null: total not known, or ended). */
  tick: number | null;
  /** Where it stopped short and how (null: not ended, completed, or it never said how far it got: nowhere to place it). */
  end: { marker: EndMarker; x: number } | null;
}

/** The marks of a run's row: `xOf` places an iteration; `extent` is the axis's shown part, outside of
 * which nothing is drawn (a line is cut at its edges). */
export function progressMarks(progress: TreeRunProgress, xOf: (iteration: number) => number, extent: [number, number]): ProgressMarks {
  const [left, right] = extent;
  const shown = (x: number) => x >= left - 0.5 && x <= right + 0.5;
  const reached = progress.state === "completed" ? (progress.total ?? progress.iteration) : progress.iteration;
  const start = xOf(0);
  const head = xOf(reached ?? 0);
  // Drawn once it got anywhere: a resumed run waiting for its new attempt keeps the line its last one drew.
  const started = reached !== null || (progress.state !== "queued" && progress.state !== "running");
  const cut: [number, number] = [Math.max(left, Math.min(start, head)), Math.min(right, Math.max(start, head))];
  const line = started && cut[0] < cut[1] ? cut : null;
  const ended = progress.state === "completed" || progress.state === "failed" || progress.state === "cancelled";
  const tick = !ended && progress.total !== null ? xOf(progress.total) : null;
  return {
    line,
    pulse: (progress.state === "running" || progress.state === "stopping") && progress.total === null && shown(head),
    tick: tick !== null && shown(tick) ? tick : null,
    end: (progress.state === "failed" || progress.state === "cancelled") && progress.iteration !== null && shown(head)
      ? { marker: progress.state, x: head } : null,
  };
}

/** What a run's row says of its progress, read aloud and on hover. */
export function progressText(run: string, progress: TreeRunProgress): string {
  const said = progress.stage ? `${run}: ${progress.stage.said}` : stateText(run, progress);
  return progress.attempt ? `${said} (attempt ${progress.attempt})` : said;
}

function stateText(run: string, progress: TreeRunProgress): string {
  const at = progress.iteration === null ? "" : progress.total === null ? ` at iteration ${progress.iteration}`
    : ` at iteration ${progress.iteration} of ${progress.total}`;
  switch (progress.state) {
    case "queued": return `${run}: queued`;
    case "running": return `${run}: running${at}`;
    case "stopping": return `${run}: stopping${at}`;
    case "completed": return `${run}: completed${progress.total === null ? at : ` (${progress.total} iterations)`}`;
    case "failed": return `${run}: failed${at}`;
    case "cancelled": return `${run}: cancelled${at}`;
  }
}

/** `runs` with each run's progress (`progress`: the stream's, by run; `scheduled`: each run's scheduler state)
 * and a ring at each checkpoint the stream says it saved that `runs` do not list yet (no path: it is selected
 * once listed). A run the stream says nothing of (its session wrote no progress) has its scheduler's state
 * only: its status, no line (`progressMarks`). A run neither knows has none (its scheduler's state says nothing
 * too when it is one of `NOT_KNOWN`: never drawn as queued). */
export function withProgress(runs: TreeRuns, progress: ReadonlyMap<string, RunProgress>,
  scheduled: ReadonlyMap<string, string>, attempts: ReadonlyMap<string, number> = new Map()): TreeRuns {
  return {
    ...runs,
    runs: runs.runs.map((run) => {
      const said = progress.get(run.run);
      const shown = treeProgressOf(said, scheduled.get(run.run), attempts.get(run.run));
      if (!said && scheduledState(scheduled.get(run.run)) === undefined) return run;
      const listed = new Set(run.checkpoints.map((checkpoint) => checkpoint.iteration));
      const rings: TreeCheckpoint[] = (said?.checkpoints ?? []).filter((iteration) => !listed.has(iteration))
        .map((iteration) => ({ iteration, total_iterations: said?.max_iterations ?? null }));
      const checkpoints = rings.length
        ? [...run.checkpoints, ...rings].sort((a, b) => (a.iteration ?? 0) - (b.iteration ?? 0)) : run.checkpoints;
      return { ...run, checkpoints, progress: shown };
    }),
  };
}

/** How many checkpoints the stream says were saved that `runs` do not list yet (the listing is read again
 * as this grows). */
export function unlistedSaved(runs: TreeRuns): number {
  return runs.runs.reduce((count, run) => count + run.checkpoints.filter((checkpoint) => checkpoint.path === undefined).length, 0);
}

/** `runs` (each with its progress: `withProgress`) drawn by stage (an analysis launch's: each runs one pass, so
 * its iterations are no axis): each run's place on its strip and what it runs, from its plan and the stage its
 * `progress` says (`runStages`); one that said no plan (run before sessions said theirs), by its iteration.
 * `strip`: the strip they all have, for the scale to name its milestones (null: their plans differ, or none
 * said one yet). */
export function withStages(runs: TreeRuns, progress: ReadonlyMap<string, RunProgress>): { runs: TreeRuns; strip: RunStrip | null } {
  const plans: RunPlan[] = [];
  const staged = runs.runs.map((run) => {
    if (!run.progress) return run;
    const said = progress.get(run.run);
    const plan = planOf(said?.plan);
    if (plan) plans.push(plan);
    const done = run.progress.state === "completed";
    const now = said && (said.phase || said.iteration !== null)
      ? { phase: said.phase ?? "", component: said.component ?? "", iteration: said.iteration } : null;
    const place = now === null && !done ? null
      : plan ? stagePlace(plan, now, done) : placeWithoutPlan(said?.iteration ?? null, said?.max_iterations ?? null, done);
    return { ...run, progress: { ...run.progress, stage: { position: place?.position ?? null, said: stageSaid(run.progress.state, place) } } };
  });
  return {
    runs: { ...runs, runs: staged },
    strip: plans.length > 0 && plans.every((plan) => samePlan(plans[0]!, plan)) ? runStrip(plans[0]!) : null,
  };
}
