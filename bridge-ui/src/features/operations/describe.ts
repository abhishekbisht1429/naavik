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
    case "resume":
    case "extend":
      return [...summary.would_do, ...(summary.notes ?? [])];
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
        ...(summary.copies ?? []).map((copy) => {
          const from = copy.copied_from;
          if (!from) return `Copy ${copy.name}: ${copy.source} → ${copy.destination} (read when the launch runs)`;
          if (from.fetch_only) {
            return `Fetch checkpoint ${copy.name} from host ${from.host} into ${copy.destination} (when the launch runs)`;
          }
          const route = from.on_this_machine ? copy.source : `host ${from.host}, through ${copy.source},`;
          return `Copy checkpoint ${copy.name} from ${route} → ${copy.destination} (when the launch runs, unless the host has it)`;
        }),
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
      return [`${result.jobs.length} ${result.jobs.length === 1 ? "job" : "jobs"} asked to stop`];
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

/** How far a long step of an operation is (`operation.amount_done`). */
export interface Amount {
  /** One per step: its activity and what it works on. */
  key: string;
  activity: string;
  target: string;
  done: number;
  total: number | null;
  finished: boolean;
  /** Nothing counted yet: it is still working out what to do (an upload checking the host). */
  checking: boolean;
  text: string;
}

/** A copy's words, by its activity: an upload to the host, or a download
 * from a host to this machine (a checkpoint fetched before it is copied on). */
const TRANSFER_WORDS: Record<string, { doing: string; done: string }> = {
  upload: { doing: "Uploading to", done: "Uploaded to" },
  download: { doing: "Fetching into", done: "Fetched into" },
};

/** An amount in words. */
export function describeAmount(data: Record<string, unknown>): string {
  const done = Number(data.done ?? 0);
  const total = data.total === null || data.total === undefined ? null : Number(data.total);
  const target = String(data.target ?? "");
  const count = total === null ? done.toLocaleString() : `${done.toLocaleString()} / ${total.toLocaleString()}`;
  if (data.activity === "check_upload_source") {
    const bytes = data.bytes_done === null || data.bytes_done === undefined ? "" : `, ${size(Number(data.bytes_done))}`;
    const hashed = (data.details as { newly_hashed?: number } | undefined)?.newly_hashed;
    const read = hashed === undefined ? "" : ` (${hashed.toLocaleString()} read, the rest unchanged since the last check)`;
    return `${data.finished ? "Checked" : "Checking"} ${target}: ${count} files${bytes}${read}`;
  }
  const words = TRANSFER_WORDS[String(data.activity)];
  if (words) {
    const details = (data.details ?? {}) as { bytes_per_second?: number; seconds_left?: number; checking?: boolean };
    const of = total === null ? "" : ` of ${size(total)}`;
    if (data.finished) return `${words.done} ${target}: ${size(done)}${of} in place`;
    if (details.checking) {
      return `${words.doing} ${target}: checking which files are there already${total === null ? "" : ` (${size(total)})`}`;
    }
    const rate = details.bytes_per_second ? `, ${size(details.bytes_per_second)}/s` : "";
    const left = details.seconds_left === undefined ? "" : `, about ${duration(details.seconds_left)} left`;
    return `${words.doing} ${target}: ${size(done)}${of} in place${rate}${left}`;
  }
  return `${String(data.activity)} ${target}: ${count} ${String(data.unit ?? "")}`.trim();
}

/** Seconds as h:mm:ss. */
function duration(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${Math.floor(whole / 3600)}:${pad(Math.floor(whole / 60) % 60)}:${pad(whole % 60)}`;
}

/** The latest amount of each long step, in the order the steps began. */
export function foldAmounts(amounts: Amount[], batch: StreamBatch): Amount[] {
  let next = batch.reset ? [] : amounts;
  for (const event of batch.events) {
    if (event.type !== "operation.amount_done") continue;
    const data = event.data;
    const amount: Amount = {
      key: `${String(data.activity)}:${String(data.target)}`,
      activity: String(data.activity),
      target: String(data.target),
      done: Number(data.done ?? 0),
      total: data.total === null || data.total === undefined ? null : Number(data.total),
      finished: Boolean(data.finished),
      checking: Boolean((data.details as { checking?: boolean } | undefined)?.checking) && !data.finished,
      text: describeAmount(data),
    };
    const at = next.findIndex((known) => known.key === amount.key);
    next = at < 0 ? [...next, amount] : next.map((known, index) => (index === at ? amount : known));
  }
  return next;
}

/** An operation's log as a screen shows it: its lines and how far its long steps are. */
export interface OperationLog {
  lines: LogLine[];
  amounts: Amount[];
}

export function foldOperationLog(log: OperationLog, batch: StreamBatch): OperationLog {
  return { lines: foldLog(log.lines, batch), amounts: foldAmounts(log.amounts, batch) };
}
