/** What an experiment's session events say about it now: its progress,
 * its latest metrics (and the recent ones), and how its run ended. */

import { type StreamBatch, type StreamedEvent, streamedNumber } from "../../api/stream";
import type { Tone } from "../../ui/theme";
import { laterSource } from "../launches/runProgress";
import { planOf, type RunPlan } from "../launches/runStages";
import { foldSaved, type DataSaved } from "../sessionData/views";

export interface Progress {
  iteration: number;
  /** Iterations per second lately (null: not known yet). */
  perSecond: number | null;
  stage: string;
  /** `stage` as data, where it is a stage of the session's own: its phase and the component whose work it is
   * ("": not one, or a session from before it said so). */
  phase: string;
  component: string;
}

/** One recorded iteration's values (`session.metrics`). */
export interface Metrics {
  iteration: number;
  loss: number | null;
  gradNorm: number | null;
  learningRates: number[] | null;
  /** Each configured value, by name. */
  values: Record<string, unknown>;
}

export interface Live {
  progress: Progress | null;
  /** The stages it goes through (`session.plan`; null: not said). */
  plan: RunPlan | null;
  /** From the latest metrics that know it. */
  maxIterations: number | null;
  /** The recent metrics, oldest first. */
  metrics: Metrics[];
  /** Why the run is stopping (`run.stopping`), until it has finished. */
  stopping: string | null;
  /** How the run ended (`run.finished`). */
  finished: { status: string; error: string | null } | null;
  /** The attempt its run is (`run.started`; null: not said, the launch's own). */
  attempt: number | null;
  /** The data files written (`session.data_saved`), oldest first; an
   * iteration recorded again (a resumed run) is here twice, its latest last. */
  saved: DataSaved[];
}

export const NOT_LIVE: Live = { progress: null, plan: null, maxIterations: null, metrics: [], stopping: null, finished: null, attempt: null, saved: [] };

/** The most metrics kept (the latest). */
export const KEPT_METRICS = 500;

/** The event types the live panel asks its stream for. */
export const LIVE_TYPES = "session.progress,session.plan,session.metrics,session.data_saved,run.*";


function apply(live: Live, event: StreamedEvent): Live {
  const data = event.data;
  switch (event.type) {
    case "session.progress":
      return {
        ...live,
        progress: {
          iteration: streamedNumber(data.iteration) ?? 0, perSecond: streamedNumber(data.per_second), stage: String(data.stage ?? ""),
          phase: typeof data.phase === "string" ? data.phase : "", component: typeof data.component === "string" ? data.component : "",
        },
      };
    case "session.plan":
      return { ...live, plan: planOf(data) };
    case "session.metrics": {
      const metrics: Metrics = {
        iteration: streamedNumber(data.iteration) ?? 0,
        loss: streamedNumber(data.loss),
        gradNorm: streamedNumber(data.grad_norm),
        learningRates: Array.isArray(data.lrs) ? data.lrs.map(streamedNumber).filter((rate) => rate !== null) : null,
        // Each a number (`data_recorder.scalars`); one not finite sent by its name.
        values: Object.fromEntries(Object.entries((data.values as Record<string, unknown> | undefined) ?? {})
          .map(([name, value]) => [name, streamedNumber(value) ?? value])),
      };
      return {
        ...live,
        maxIterations: streamedNumber(data.max_iterations) ?? live.maxIterations,
        metrics: [...live.metrics, metrics].slice(-KEPT_METRICS),
      };
    }
    case "run.started": // another attempt: it runs again
      return { ...live, stopping: null, finished: null, attempt: streamedNumber(data.attempt) };
    case "run.stopping":
      return { ...live, stopping: String(data.reason ?? "") };
    case "run.finished":
      return {
        ...live,
        stopping: null,
        finished: { status: String(data.status ?? ""), error: typeof data.error === "string" ? data.error : null },
      };
    default:
      return live;
  }
}

export function foldLive(live: Live, batch: StreamBatch): Live {
  const folded = batch.events.reduce(apply, batch.reset ? NOT_LIVE : live);
  const saved = foldSaved(folded.saved, { ...batch, reset: false });
  return saved === folded.saved ? folded : { ...folded, saved };
}

/** The metrics as one record per iteration, in iteration order: what every
 * record of an iteration has (each hook recording there writes its own),
 * a later record's value replacing an earlier one's (a resumed run
 * recording the iteration again; a field a record leaves out, null, keeps
 * the earlier value). */
export function metricsByIteration(metrics: Metrics[]): Metrics[] {
  const merged = new Map<number, Metrics>();
  for (const record of metrics) {
    const before = merged.get(record.iteration);
    merged.set(record.iteration, before ? {
      iteration: record.iteration,
      loss: record.loss ?? before.loss,
      gradNorm: record.gradNorm ?? before.gradNorm,
      learningRates: record.learningRates ?? before.learningRates,
      values: { ...before.values, ...record.values },
    } : record);
  }
  return [...merged.values()].sort((a, b) => a.iteration - b.iteration);
}

/** The names of every configured value the metrics have, in first-seen order. */
export function valueNames(metrics: Metrics[]): string[] {
  return [...new Set(metrics.flatMap((row) => Object.keys(row.values)))];
}

/** What its events say of the attempt its status is about (`attempt`; null: the launch's own): an earlier
 * attempt's stop and end are not this one's (a resumed run whose new attempt has not started yet). */
export function liveOfAttempt(live: Live, attempt: number | null | undefined): Live {
  return laterSource(live.attempt, attempt) === "status" ? { ...live, stopping: null, finished: null } : live;
}

/** The colour of its progress: how its run is going. Running: the highlight (`Tone`); stopping:
 * orange; ended: green when it succeeded (or its run finished ok), else red, whatever stopped it.
 * `ended`: how it ended (null while it is active); `succeeded`: it ran to its end. */
export function progressTone(live: Pick<Live, "stopping" | "finished">, ended: string | null, succeeded: boolean): Tone {
  if (succeeded || live.finished?.status === "ok") return "green";
  if (live.finished || ended !== null) return "red";
  if (live.stopping) return "orange";
  return "highlight";
}
