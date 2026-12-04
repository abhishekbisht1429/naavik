/** Log presentation shared by operation events, mission events and process output. */

import { Box, ScrollArea, Stack, Text, Tooltip } from "@mantine/core";
import { useLayoutEffect, useRef } from "react";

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

interface LogGroup {
  key: string;
  title: string;
  command?: string;
  outcome?: string;
  level?: LogLevel;
  entries: LogEntry[];
}

/** These markers come from the setup and data preparation helpers. Installer
 * chatter and partial logs without a marker stay in their original order. */
export function setupGroups(text: string, first: number): LogGroup[] {
  const groups: LogGroup[] = [];
  const occurrences = new Map<string, number>();
  let current: LogGroup | undefined;
  let offset = 0;
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const raw of lines) {
    const key = `${first}:${offset}`;
    offset += raw.length + 1;
    const line = raw.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/\r$/, "").split("\r").at(-1)!;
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
        current = { key: `${line}:${occurrence}`, title, command: command ?? (title === "Check dependencies" ? "pip check" : undefined), entries: [] };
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
      current = { key, title: "", entries: [] };
      groups.push(current);
    }
    current.entries.push({ key, text: line });
  }
  return groups;
}

export function SetupLog({ groups }: { groups: LogGroup[] }) {
  const viewport = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    const view = viewport.current;
    if (view && following.current) view.scrollTop = view.scrollHeight;
  }, [groups]);
  return (
    <ScrollArea h={420} viewportRef={viewport}
      onScrollPositionChange={({ y }) => {
        const view = viewport.current;
        if (view) following.current = view.scrollHeight - view.clientHeight - y < 8;
      }}>
      <Stack gap="xs" p="xs" aria-label="Setup output" className="setup-log">
        {groups.map((group) => group.title ? (
          <Box component="details" key={group.key} open>
            <Box component="summary">
              {group.title}
              {group.outcome && <Text span size="xs" ml="xs" className="log-line" data-level={group.level}>{group.outcome}</Text>}
            </Box>
            {group.command && <Text size="xs" ff="monospace" className="log-line">{group.command}</Text>}
            <LogLines entries={group.entries} />
          </Box>
        ) : <LogLines key={group.key} entries={group.entries} />)}
      </Stack>
    </ScrollArea>
  );
}
