/** An operation in words: what it would do (its summary), what it did
 * (its result), and its log (the events its action reported). */

import type { Model } from "../../api/models";
import type { StreamBatch, StreamedEvent } from "../../api/stream";
import { size } from "../../ui/format";

export type Summary = Model<"OperationView">["summary"];
export type Result = NonNullable<Model<"OperationView">["result"]>;

/** A page where what an operation acted on is followed. */
export type FollowedAt =
  | { page: "experiment"; mission: string; experiment: string }
  | { page: "mission"; mission: string };

/** Where what an operation acted on is followed, the closest first: the
 * experiment when it acted on one, or its mission. None for a launch that
 * has made no mission (yet). */
export function followedAt(
  operation: Pick<Model<"OperationView">, "mission" | "summary" | "result">,
): FollowedAt[] {
  const { result, summary } = operation;
  const mission =
    result?.kind === "launch"
      ? result.submitted
        ? result.mission
        : operation.mission
      : operation.mission;
  if (!mission) return [];
  const experiments =
    result?.kind === "launch" && summary.kind === "launch"
      ? summary.experiments
      : result?.kind === "resume" || result?.kind === "extend"
        ? result.experiments
        : [];
  const at: FollowedAt[] = [{ page: "mission", mission }];
  return experiments.length === 1
    ? [{ page: "experiment", mission, experiment: experiments[0]! }, ...at]
    : at;
}

/** What the action says it would do, one line each (as it is checked
 * again when it runs: a change between is refused). */
export function summaryLines(summary: Summary): string[] {
  switch (summary.kind) {
    case "sync":
      return summary.hosts.map((host) => `sync the runs of ${host}`);
    case "fetch":
      return [
        ...summary.would_do,
        `${summary.files} files, ${size(summary.bytes_to_fetch)} to fetch of ${size(summary.total_bytes)}` +
          (summary.present ? ` (${summary.present} here already, ${size(summary.present_bytes)})` : ""),
      ];
    case "launch":
      return [
        ...summary.would_do,
        ...(summary.uploads?.items.map((upload) =>
          `Upload ${upload.name}: ${upload.source} → ${upload.destination} (${upload.bytes === null ? "size unknown" : size(upload.bytes)})`
        ) ?? []),
      ];
    default:
      return summary.would_do;
  }
}

/** What the action did, one line each. */
export function resultLines(result: Result): string[] {
  switch (result.kind) {
    case "resume":
      return [`attempt ${result.attempt}: ${result.experiments.length} experiments resubmitted`];
    case "extend":
      return [`attempt ${result.attempt}: ${result.experiments.length} experiments extended with ${result.overrides.join(" ")}`];
    case "cancel":
      return [`${result.jobs.length} jobs asked to stop`];
    case "fetch":
      return [
        `${result.fetched} of ${result.files} files fetched (${size(result.bytes)}) into ${result.index}`,
        ...(result.bad_checkpoints ? [`${result.bad_checkpoints} checkpoints failed verification`] : []),
      ];
    case "sync":
      return result.hosts.map((host) => `${host.host}: ${host.outcome}${host.error ? ` (${host.error})` : ""}`);
    case "fetch-datasets":
      return [...result.sources.map((source) => `Downloaded ${source}`),
        "Choose Launch to review and confirm the uploads."];
    case "launch":
      return [
        result.submitted ? `mission ${result.mission} submitted` : `mission ${result.mission} not submitted (${result.status})`,
        ...(result.error ? [result.error] : []),
        ...result.notes,
      ];
  }
}

/** One line of an operation's log. */
export interface LogLine {
  key: string;
  level: "progress" | "info" | "note" | "warning" | "finished";
  text: string;
}

const LEVELS = new Set<LogLine["level"]>(["progress", "info", "note", "warning", "finished"]);

/** The most lines an operation's log keeps (the latest). */
export const KEPT_LINES = 500;

function line(event: StreamedEvent): LogLine | null {
  const level = event.type.replace(/^operation\./, "") as LogLine["level"];
  if (!event.type.startsWith("operation.") || !LEVELS.has(level)) return null;
  const text = level === "finished" ? `finished: ${String(event.data.state)}` : String(event.data.text ?? "");
  return { key: `${event.epoch}:${event.seq}`, level, text };
}

export function foldLog(lines: LogLine[], batch: StreamBatch): LogLine[] {
  const added = batch.events.map(line).filter((found): found is LogLine => found !== null);
  return (batch.reset ? added : [...lines, ...added]).slice(-KEPT_LINES);
}
