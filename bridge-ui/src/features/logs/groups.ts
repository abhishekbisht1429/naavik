/** A log's text as groups of lines: what belongs together under one title, the rest as it came. A function
 * per kind of log (`setupGroups`, `runGroups`), each from the text alone, so any of them is shown by
 * `FormattedLog`. */

import type { LogEntry, LogLevel } from "./Log";

export interface LogGroup {
  key: string;
  /** "": lines that belong to no group. */
  title: string;
  command?: string;
  outcome?: string;
  level?: LogLevel;
  /** How many errors or warnings (its `level`) the group is, taken whole; left out, its lines count themselves. */
  counts?: number;
  /** Whether its lines are shown until a reader folds or opens it. */
  open: boolean;
  entries: LogEntry[];
}

/** What a log is read by: its text, whose first chunk is the `first` of the output. */
export type LogGrouping = (text: string, first: number) => LogGroup[];

function linesOf(text: string): string[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** A line as a terminal ends up showing it: without its colours, and a progress line rewritten by carriage
 * returns as it was last written. */
function asLastWritten(raw: string): string {
  return raw.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/\r+$/, "").split("\r").at(-1)!;
}

/** These markers come from the setup and data preparation helpers. Installer
 * chatter and partial logs without a marker stay in their original order. */
export function setupGroups(text: string, first: number): LogGroup[] {
  const groups: LogGroup[] = [];
  const occurrences = new Map<string, number>();
  let current: LogGroup | undefined;
  let offset = 0;
  const lines = linesOf(text);
  for (const raw of lines) {
    const key = `${first}:${offset}`;
    offset += raw.length + 1;
    const line = asLastWritten(raw);
    const marker = line.match(/^\[hpc (setup|prepare) \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\] (.*)$/);
    const message = marker?.[2];
    if (message) {
      const command = message.match(/^running: (.+)$/)?.[1];
      const title =
        command ? "Run preparation command" :
        /^creating the .+ environment at /.test(message) ? "Create environment" :
        message.startsWith("installing the pinned requirements") ? "Install dependencies" :
        message.startsWith("checking installed dependencies") ? "Check dependencies" :
        message.startsWith("running preflight") ? "Run preflight" : undefined;
      if (title) {
        const occurrence = occurrences.get(line) ?? 0;
        occurrences.set(line, occurrence + 1);
        if (current?.title && !current.outcome) {
          current.outcome = "Completed";
          current.level = "success";
        }
        current = { key: `${line}:${occurrence}`, title, command: command ?? (title === "Check dependencies" ? "pip check" : undefined), open: true, entries: [] };
        groups.push(current);
      }
      if (current && current.title && /^(?:FAILED:|prepared$|preflight ok:|environment ready$)/.test(message)) {
        current.outcome = message;
        current.level = message.startsWith("FAILED:") ? "error" : "success";
        current.entries.push({ key, text: line });
        current = undefined;
        continue;
      }
    }
    if (!current) {
      current = { key, title: "", open: true, entries: [] };
      groups.push(current);
    }
    current.entries.push({ key, text: line });
  }
  return groups;
}

/** A traceback's first line, what is before it (a rank: "[rank0]: ") being before each of its lines. */
const TRACEBACK = /^(\s*(?:\[[^\]]+\]:?\s*)?)Traceback \(most recent call last\):\s*$/;
/** Between two tracebacks of one failure. */
const CHAINED = /^(?:During handling of the above exception, another exception occurred|The above exception was the direct cause of the following exception):\s*$/;
/** "loader.py:12: UserWarning: the message". */
const PYTHON_WARNING = /^\s*\S.*:\d+: ([\w.]*Warning): ?(.*)$/;

/** Where the traceback starting at `start` ends (past its last line), and the exception it ends in (null: the
 * log stops, or something else was written, before it). */
function tracebackFrom(lines: string[], start: number): { end: number; exception: string | null } {
  const prefix = TRACEBACK.exec(lines[start]!)![1]!;
  /** The line after `prefix`; null when it is not the traceback's. */
  const own = (at: number) => {
    const line = lines[at];
    return line === undefined ? null : line.startsWith(prefix) ? line.slice(prefix.length) : line.trim() === prefix.trim() ? "" : null;
  };
  const indented = (line: string | null) => line !== null && /^\s+\S/.test(line);
  let at = start + 1;
  while (indented(own(at))) at += 1;
  const last = own(at);
  if (last === null || !/^[A-Za-z_][\w.]*(?:: ?.*)?$/.test(last)) return { end: at, exception: null };
  at += 1;
  while (indented(own(at))) at += 1;                       // the rest of a message of several lines
  // Another raised while this one was handled is the same failure: the last is what it ended in.
  let next = at;
  while (own(next) === "") next += 1;
  if (CHAINED.test(own(next) ?? "")) {
    next += 1;
    while (own(next) === "") next += 1;
    if (TRACEBACK.test(lines[next] ?? "") && TRACEBACK.exec(lines[next]!)![1] === prefix) {
      const later = tracebackFrom(lines, next);
      return { end: later.end, exception: later.exception ?? last };
    }
  }
  return { end: at, exception: last };
}

/** Where the Python warnings following each other from `start` end, and what each is (its category, its message). */
function warningsFrom(lines: string[], start: number): { end: number; warnings: [string, string][] } {
  const warnings: [string, string][] = [];
  let at = start;
  for (let found = PYTHON_WARNING.exec(lines[at] ?? ""); found; found = PYTHON_WARNING.exec(lines[at] ?? "")) {
    warnings.push([found[1]!, found[2]!]);
    at += 1;
    // The line of source it points at.
    while (/^\s+\S/.test(lines[at] ?? "") && !PYTHON_WARNING.test(lines[at]!)) at += 1;
  }
  return { end: at, warnings };
}

/** A run's output: a traceback folded under the exception it ends in, Python warnings following each other
 * folded together, every other line as it came. */
export const runGroups: LogGrouping = (text, first) => {
  const raw = linesOf(text);
  const lines = raw.map(asLastWritten);
  const keys: string[] = [];
  let offset = 0;
  for (const line of raw) {
    keys.push(`${first}:${offset}`);
    offset += line.length + 1;
  }
  const groups: LogGroup[] = [];
  const entries = (from: number, to: number): LogEntry[] => lines.slice(from, to).map((line, at) => ({ key: keys[from + at]!, text: line }));
  let at = 0;
  let plain = 0;                                           // where the lines in no group yet start
  const group = (end: number, made: Pick<LogGroup, "title" | "level" | "counts">) => {
    if (plain < at) groups.push({ key: `plain ${keys[plain]}`, title: "", open: true, entries: entries(plain, at) });
    groups.push({ key: keys[at]!, open: false, entries: entries(at, end), ...made });
    at = end;
    plain = end;
  };
  while (at < lines.length) {
    if (TRACEBACK.test(lines[at]!)) {
      const { end, exception } = tracebackFrom(lines, at);
      group(end, { title: exception ?? "Traceback, with no exception after it", level: "error", counts: 1 });
    } else if (PYTHON_WARNING.test(lines[at]!)) {
      const { end, warnings } = warningsFrom(lines, at);
      const categories = [...new Set(warnings.map(([category]) => category))];
      group(end, { title: warnings.length === 1 ? `${warnings[0]![0]}: ${warnings[0]![1]}` : `${warnings.length} warnings: ${categories.join(", ")}`,
        level: "warning", counts: warnings.length });
    } else at += 1;
  }
  if (plain < lines.length) groups.push({ key: `plain ${keys[plain]}`, title: "", open: true, entries: entries(plain, lines.length) });
  return groups;
};
