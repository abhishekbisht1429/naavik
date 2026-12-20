/** Rows of pills over a graph, each a group of its dots with its colour and
 * how many there are: the legend's (a click hides or shows a group) and the
 * filter by state's (a click lights a group and dims or hides the rest). */

import { Badge, Group, SegmentedControl, Stack, Tooltip, UnstyledButton } from "@mantine/core";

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

/** `small`: in their small size; `column`: one under another (in a legend's card). */
export function Pills({ label, pills, small = false, column = false, onToggle }: {
  label: string; pills: Pill[]; small?: boolean; column?: boolean; onToggle: (name: string) => void;
}) {
  const Line = column ? Stack : Group;
  return (
    <Line gap={small || column ? 4 : 6} role="group" aria-label={label} {...(column ? { align: "flex-start" } : {})}>
      {pills.map((pill) => (
        <Tooltip key={pill.name} label={pill.hint} position={column ? "right" : "top"}>
          <UnstyledButton onClick={() => onToggle(pill.name)} aria-pressed={pill.on} aria-label={pill.name}>
            <Badge variant="outline" color="gray" tt="none" size={small || column ? "sm" : "md"} style={{ opacity: pill.faded ? 0.45 : 1 }}
              leftSection={<span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 4, background: pill.colour }} />}>
              {pill.name} · {pill.count}
            </Badge>
          </UnstyledButton>
        </Tooltip>
      ))}
    </Line>
  );
}

/** The states the dots shown are in, those chosen lit and every other dot dimmed or (`mode` hide) hidden, with the
 * switch between the two when `onMode` is given; nothing when they are in none. */
export function StateFilter({ states, small, mode = "dim", onChange, onMode }: {
  states: StateCount[]; small?: boolean; mode?: "dim" | "hide"; onChange: (lit: string[]) => void; onMode?: (mode: "dim" | "hide") => void;
}) {
  if (states.length === 0) return null;
  const lit = states.filter((state) => state.lit).map((state) => state.name);
  const rest = mode === "hide" ? "hide" : "dim";
  return (
    <Group gap={6} wrap="wrap">
      <Pills label="States" {...(small ? { small } : {})} onToggle={(name) => onChange(lit.includes(name) ? lit.filter((each) => each !== name) : [...lit, name])}
        pills={states.map((state) => ({ ...state, on: state.lit, faded: lit.length > 0 && !state.lit,
          hint: state.lit ? `Stop lighting ${state.name.toLowerCase()}` : `Light ${state.name.toLowerCase()}, ${rest} the rest` }))} />
      {onMode && (
        <Tooltip label="What becomes of the launches and experiments in no state chosen">
          <SegmentedControl size="xs" aria-label="The other states" value={mode} onChange={(value) => onMode(value as "dim" | "hide")}
            data={[{ value: "dim", label: "Dim" }, { value: "hide", label: "Hide" }]} />
        </Tooltip>
      )}
    </Group>
  );
}
