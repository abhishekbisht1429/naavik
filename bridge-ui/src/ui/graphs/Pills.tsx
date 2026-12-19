/** Rows of pills over a graph, each a group of its dots with its colour and
 * how many there are: the legend's (a click hides or shows a group) and the
 * filter by state's (a click lights a group and dims the rest). */

import { Badge, Group, Tooltip, UnstyledButton } from "@mantine/core";

import type { StateCount } from "./model";

export interface Pill {
  name: string;
  colour: string;
  count: number;
  /** Pressed in. */
  on: boolean;
  faded: boolean;
  /** What a click does, on hover. */
  hint: string;
}

export function Pills({ label, pills, small = false, onToggle }: { label: string; pills: Pill[]; small?: boolean; onToggle: (name: string) => void }) {
  return (
    <Group gap={small ? 4 : 6} role="group" aria-label={label}>
      {pills.map((pill) => (
        <Tooltip key={pill.name} label={pill.hint}>
          <UnstyledButton onClick={() => onToggle(pill.name)} aria-pressed={pill.on} aria-label={pill.name}>
            <Badge variant="outline" color="gray" tt="none" size={small ? "sm" : "md"} style={{ opacity: pill.faded ? 0.45 : 1 }}
              leftSection={<span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 4, background: pill.colour }} />}>
              {pill.name} · {pill.count}
            </Badge>
          </UnstyledButton>
        </Tooltip>
      ))}
    </Group>
  );
}

/** The states the dots shown are in, those chosen lit and every other dot dimmed; nothing when they are in none. */
export function StateFilter({ states, small, onChange }: { states: StateCount[]; small?: boolean; onChange: (lit: string[]) => void }) {
  if (states.length === 0) return null;
  const lit = states.filter((state) => state.lit).map((state) => state.name);
  return (
    <Pills label="States" {...(small ? { small } : {})} onToggle={(name) => onChange(lit.includes(name) ? lit.filter((each) => each !== name) : [...lit, name])}
      pills={states.map((state) => ({ ...state, on: state.lit, faded: lit.length > 0 && !state.lit,
        hint: state.lit ? `Stop lighting ${state.name.toLowerCase()}` : `Light ${state.name.toLowerCase()}, dim the rest` }))} />
  );
}
