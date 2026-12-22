/** Rows of pills over a graph, each a group of its dots with its colour and
 * how many there are: the legend's (a click hides or shows a group) and the
 * filter by state's (a click lights a group and dims or hides the rest). */

import { Badge, Group, Stack, Tooltip, UnstyledButton } from "@mantine/core";

import type { StateCount } from "./model";

export interface Pill {
  name: string;
  colour: string;
  /** Its dots' colours when they are several (a group each of whose dots takes its own): the swatch shows them all. */
  colours?: string[];
  count: number;
  /** Pressed in. */
  on: boolean;
  faded: boolean;
  /** What a click does, on hover. */
  hint: string;
}

/** A swatch of `colours`: one, or as many equal slices of a disc. */
function swatch(colours: string[]): string {
  if (colours.length === 1) return colours[0]!;
  const slice = 360 / colours.length;
  return `conic-gradient(${colours.map((colour, at) => `${colour} ${at * slice}deg ${(at + 1) * slice}deg`).join(", ")})`;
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
              leftSection={<span data-colours={(pill.colours ?? [pill.colour]).join(" ")}
                style={{ display: "inline-block", width: 8, height: 8, borderRadius: 4, background: swatch(pill.colours ?? [pill.colour]) }} />}>
              {pill.name} · {pill.count}
            </Badge>
          </UnstyledButton>
        </Tooltip>
      ))}
    </Line>
  );
}

/** The states the dots shown are in, but those `hidden` (in View): those chosen lit and every other dot dimmed;
 * nothing when they are in none. */
export function StateFilter({ states, hidden = [], small, onChange }: {
  states: StateCount[]; hidden?: string[]; small?: boolean; onChange: (lit: string[]) => void;
}) {
  // A state hidden (in View) has nothing drawn to light.
  const shown = states.filter((state) => !hidden.includes(state.name));
  if (shown.length === 0) return null;
  const lit = shown.filter((state) => state.lit).map((state) => state.name);
  return (
    <Pills label="States" {...(small ? { small } : {})} onToggle={(name) => onChange(lit.includes(name) ? lit.filter((each) => each !== name) : [...lit, name])}
      pills={shown.map((state) => ({ ...state, on: state.lit, faded: lit.length > 0 && !state.lit,
        hint: state.lit ? `Stop lighting ${state.name.toLowerCase()}` : `Light ${state.name.toLowerCase()}, dim the rest` }))} />
  );
}
