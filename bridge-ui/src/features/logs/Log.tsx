/** Log presentation shared by operation events, mission events and process output. */

import { Stack, Text, Tooltip } from "@mantine/core";

import "./log.css";

export type LogLevel = "error" | "warning" | "info" | "progress" | "success" | "note";

export interface LogEntry {
  key: string;
  text: string;
  level?: LogLevel;
  time?: string;
}

export function logLevel(text: string): LogLevel | undefined {
  const message = text.trimStart().replace(/^\[hpc (?:setup|prepare) [^\]]+\] /, "");
  if (/^(?:ERROR|FATAL|FAILED)(?=[:\s\]])|^Traceback \(most recent call last\):|^[\w.]+(?:Error|Exception):/.test(message)) return "error";
  if (/^WARN(?:ING)?(?=[:\s\]])/.test(message)) return "warning";
  if (/^INFO(?=[:\s\]])|^\[hpc (?:setup|prepare) /.test(text.trimStart())) return "info";
  if (/^(?:SUCCESS:|Successfully (?:built|installed)\b)/.test(message)) return "success";
  if (/^(?:Downloading|Collecting|Using cached)\s/.test(message)) return "progress";
  return undefined;
}

const CSI = "\x1b[";
const ANSI_LEVEL: Record<LogLevel, number> = { error: 91, warning: 93, info: 96, progress: 37, success: 92, note: 37 };

export interface TerminalStyle {
  start: boolean;
  tinted: boolean;
  programControls: boolean;
}

/** Preserve the program's own controls. Only add color to plain segments that
 * begin with a recognizable cue, without altering copied terminal text. */
export function colorTerminal(chunk: string, style: TerminalStyle): string {
  return chunk.replace(/[^\n]*\n|[^\n]+$/g, (line) => {
    const newline = line.endsWith("\n");
    const text = newline ? line.slice(0, -1) : line;
    const controls = /[\x1b\r\x9b]/.test(text);
    let result = "";
    if (controls && style.tinted) {
      result += CSI + "39m";
      style.tinted = false;
    }
    style.programControls ||= /[\x1b\x9b]/.test(text);
    const level = style.start && !controls && !style.programControls ? logLevel(text) : undefined;
    if (level) {
      style.tinted = true;
      result += CSI + ANSI_LEVEL[level] + "m";
    }
    result += text;
    if (newline && style.tinted) {
      result += CSI + "39m";
      style.tinted = false;
    }
    style.start = newline;
    return result + (newline ? "\n" : "");
  });
}

function Line({ entry }: { entry: LogEntry }) {
  const level = entry.level ?? logLevel(entry.text);
  const line = (
    <Text size="sm" ff="monospace" className="log-line" data-level={level}>
      {level && <Text span className="log-level" size="xs">{level}</Text>}
      {entry.text || "\u00a0"}
    </Text>
  );
  return entry.time ? <Tooltip label={entry.time} position="left">{line}</Tooltip> : line;
}

export function LogLines({ entries, label }: { entries: LogEntry[]; label?: string }) {
  return <Stack gap={2} aria-label={label}>{entries.map((entry) => <Line key={entry.key} entry={entry} />)}</Stack>;
}
