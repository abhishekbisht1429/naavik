/** A log read by its groups: each under its title, folded or open; errors and warnings counted, each count
 * going to the next one. Lines are broken at the width, as a terminal does, so every row is as high as the
 * next and only those in view are drawn: a log of many MB scrolls as a short one. At its end it follows what
 * is written. */

import { Button, Group, Stack, Text, UnstyledButton } from "@mantine/core";
import { IconChevronDown, IconChevronRight } from "@tabler/icons-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";

import { inView, useScrolled } from "../../ui/windowed";
import type { LogGroup } from "./groups";
import { type LogLevel, logLevel } from "./Log";
import "./log.css";

/** As `.formatted-log-row` (log.css) is drawn. */
const ROW_HEIGHT = 20;
const SIZES = { row: ROW_HEIGHT, column: 1, leading: 0, firstRows: 40, firstColumns: 1 };
const TAB = 8;

interface Row {
  key: string;
  text: string;
  level?: LogLevel | undefined;
  /** The group whose title it is. */
  titled?: LogGroup;
  inside: boolean;
  /** The kind it is a place of: its count goes here. */
  place?: LogLevel | undefined;
}

type Counted = "error" | "warning";
const COUNTED: Counted[] = ["error", "warning"];

/** `text` in pieces of at most `columns` characters, its tabs as spaces. */
function broken(text: string, columns: number): string[] {
  let spaced = text;
  for (let at = spaced.indexOf("\t"); at >= 0; at = spaced.indexOf("\t", at)) spaced = spaced.slice(0, at) + " ".repeat(TAB - (at % TAB)) + spaced.slice(at + 1);
  if (spaced.length <= columns) return [spaced];
  const pieces: string[] = [];
  for (let at = 0; at < spaced.length; at += columns) pieces.push(spaced.slice(at, at + columns));
  return pieces;
}

const isOpen = (group: LogGroup, turned: ReadonlySet<string>) => group.open !== turned.has(group.key);

/** The rows shown of `groups`, those `turned` folded where they open and open where they fold. */
function rowsOf(groups: LogGroup[], turned: ReadonlySet<string>, columns: number): Row[] {
  const rows: Row[] = [];
  for (const group of groups) {
    const inside = group.title !== "";
    const open = !inside || isOpen(group, turned);
    const levels = group.counts === undefined ? group.entries.map((entry) => entry.level ?? logLevel(entry.text)) : [];
    if (inside) {
      // Folded, a title stands for the errors and warnings inside.
      const hidden = open ? undefined : COUNTED.find((level) => levels.includes(level));
      rows.push({ key: `title ${group.key}`, text: group.title, level: group.level, titled: group, inside: false,
        place: group.counts === undefined ? hidden : group.level });
    }
    if (!open) continue;
    if (group.command) broken(group.command, columns).forEach((text, at) => rows.push({ key: `command ${group.key} ${at}`, text, inside, level: "note" }));
    group.entries.forEach((entry, at) => {
      const level = group.counts === undefined ? levels[at] : undefined;
      broken(entry.text, columns).forEach((text, piece) => rows.push({ key: `${entry.key} ${piece}`, text, inside, level, place: piece === 0 ? level : undefined }));
    });
  }
  return rows;
}

/** How many errors and warnings `groups` hold. */
function countsOf(groups: LogGroup[]): Record<Counted, number> {
  const counts = { error: 0, warning: 0 };
  const add = (level: LogLevel | undefined, count: number) => { if (level === "error" || level === "warning") counts[level] += count; };
  for (const group of groups) {
    if (group.counts !== undefined) add(group.level, group.counts);
    else for (const entry of group.entries) add(entry.level ?? logLevel(entry.text), 1);
  }
  return counts;
}

export function FormattedLog({ groups, label, startLeftOut = false, height = 420 }: {
  groups: LogGroup[]; label: string;
  /** The log was too long to be kept whole: its start is not among `groups`. */
  startLeftOut?: boolean;
  height?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const at = useScrolled(box);
  const [character, setCharacter] = useState(0);
  const [turned, setTurned] = useState<ReadonlySet<string>>(new Set());
  const [jumpedTo, setJumpedTo] = useState<string | null>(null);
  useLayoutEffect(() => {
    // 100 characters wide, also once the font has loaded.
    const read = () => setCharacter((ruler.current?.getBoundingClientRect().width ?? 0) / 100);
    read();
    const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(read);
    if (ruler.current) resized?.observe(ruler.current);
    return () => resized?.disconnect();
  }, []);
  // Beside the box's own padding (20) and the indent of a group's lines (2 characters). Not measured yet: whole lines.
  const columns = character > 0 && at.width > 0 ? Math.max(20, Math.floor((at.width - 20) / character) - 2) : Infinity;
  const rows = useMemo(() => rowsOf(groups, turned, columns), [groups, turned, columns]);
  const counts = useMemo(() => countsOf(groups), [groups]);
  useLayoutEffect(() => {
    const view = box.current;
    if (view && following.current) view.scrollTop = view.scrollHeight;
  }, [groups, columns]);

  const turn = (group: LogGroup) => {
    following.current = false;                  // what was just opened stays where it is
    setTurned((now) => {
      const next = new Set(now);
      if (!next.delete(group.key)) next.add(group.key);
      return next;
    });
  };
  /** To the next of `level`: after the one last gone to while it is in view, else from the top of the view; then round again. */
  const jump = (level: Counted) => {
    const view = box.current;
    const places = rows.flatMap((row, index) => (row.place === level ? [index] : []));
    if (!view || places.length === 0) return;
    const top = view.scrollTop / ROW_HEIGHT;
    const last = rows.findIndex((row) => row.key === jumpedTo);
    const from = last >= top - 1 && last <= top + view.clientHeight / ROW_HEIGHT ? last : Math.ceil(top) - 1;
    const to = places.find((index) => index > from) ?? places[0]!;
    following.current = false;
    view.scrollTop = Math.max(0, to * ROW_HEIGHT - view.clientHeight / 3);
    setJumpedTo(rows[to]!.key);
  };

  const [first, end] = inView(at, rows.length, 1, SIZES).rows;
  return (
    <Stack gap={6}>
      {(counts.error > 0 || counts.warning > 0) && (
        <Group gap={8}>
          {COUNTED.filter((level) => counts[level] > 0).map((level) => (
            <Button key={level} size="compact-xs" variant="light" color={level === "error" ? "red" : "yellow"}
              title={`Go to the next ${level}`} onClick={() => jump(level)}>
              {counts[level]} {level}{counts[level] === 1 ? "" : "s"}
            </Button>
          ))}
        </Group>
      )}
      {startLeftOut && <Text size="xs" c="dimmed">This log is too long to show whole: its start is left out.</Text>}
      <div ref={box} className="formatted-log" role="region" aria-label={label} tabIndex={0} style={{ height }}
        onScroll={(event) => {
          const view = event.currentTarget;
          following.current = view.scrollHeight - view.clientHeight - view.scrollTop < 8;
        }}>
        <div ref={ruler} className="formatted-log-ruler" aria-hidden />
        {rows.length === 0 && <Text size="sm" c="dimmed">nothing written yet</Text>}
        <div style={{ height: first * ROW_HEIGHT }} />
        {rows.slice(first, end).map((row) => (
          <div key={row.key} className="formatted-log-row" data-level={row.level} data-inside={row.inside || undefined} data-jumped-to={row.key === jumpedTo || undefined}>
            {row.titled ? <Title group={row.titled} open={isOpen(row.titled, turned)} onTurn={() => turn(row.titled!)} /> : row.text || " "}
          </div>
        ))}
        <div style={{ height: (rows.length - end) * ROW_HEIGHT }} />
      </div>
    </Stack>
  );
}

function Title({ group, open, onTurn }: { group: LogGroup; open: boolean; onTurn: () => void }) {
  const lines = group.entries.length;
  return (
    <UnstyledButton className="formatted-log-title" aria-expanded={open} title={group.title} onClick={onTurn}>
      {open ? <IconChevronDown size={14} style={{ flexShrink: 0 }} /> : <IconChevronRight size={14} style={{ flexShrink: 0 }} />}
      <span>{group.title}</span>
      {group.outcome && <span style={{ fontWeight: 400 }}>{group.outcome}</span>}
      {!open && <Text span size="xs" c="dimmed" fw={400} style={{ flexShrink: 0 }}>{lines} {lines === 1 ? "line" : "lines"}</Text>}
    </UnstyledButton>
  );
}
