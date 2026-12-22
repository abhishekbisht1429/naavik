/** "Figure settings": the reader's preferences for curves (`preferences.ts`), set from a figure's toolbar. */

import { ActionIcon, Popover, Select, Stack, Text, Tooltip } from "@mantine/core";
import { IconAdjustmentsHorizontal } from "@tabler/icons-react";

import { type FigurePreferences, PREFERENCE_CHOICES, useFigurePreferences } from "./preferences";

const every = (ms: number | null) => ms === null ? "never (paused)" : `every ${ms / 1000} s`;
const number = (value: number) => value.toLocaleString("en-US");

/** Each preference: what it is called and how each choice reads. */
const SETTINGS: { [Key in keyof FigurePreferences]: { label: string; text: (value: FigurePreferences[Key]) => string } } = {
  pointsPerLine: { label: "Points drawn per line", text: (value) => number(value) },
  runningEveryMs: { label: "Ask a running experiment for new values", text: every },
  comparedEveryMs: { label: "Ask compared sessions for new values", text: every },
  runningOpensOn: { label: "A long running curve opens on", text: (value) => value === null ? "everything" : `the last ${number(value)} iterations` },
};

function Setting<Key extends keyof FigurePreferences>({ name, value, onChange }: {
  name: Key; value: FigurePreferences[Key]; onChange: (value: FigurePreferences[Key]) => void;
}) {
  const { label, text } = SETTINGS[name];
  const choices = PREFERENCE_CHOICES[name] as readonly FigurePreferences[Key][];
  const ordered = [...choices].sort((a, b) => (a ?? Infinity) - (b ?? Infinity));
  return (
    <Select size="xs" label={label} allowDeselect={false} comboboxProps={{ withinPortal: false }}
      data={ordered.map((choice) => ({ value: String(choice), label: text(choice) }))} value={String(value)}
      onChange={(chosen) => { const found = choices.find((choice) => String(choice) === chosen); if (found !== undefined) onChange(found); }} />
  );
}

export function FigureSettings() {
  const [preferences, change] = useFigurePreferences();
  return (
    <Popover position="bottom-end" shadow="md" width={280} trapFocus>
      <Popover.Target>
        <Tooltip label="Figure settings" openDelay={400}>
          <ActionIcon variant="subtle" color="gray" size="sm" aria-label="Figure settings"><IconAdjustmentsHorizontal size={15} /></ActionIcon>
        </Tooltip>
      </Popover.Target>
      <Popover.Dropdown aria-label="Figure settings">
        <Stack gap="xs">
          {(Object.keys(SETTINGS) as (keyof FigurePreferences)[]).map((name) => (
            <Setting key={name} name={name} value={preferences[name]} onChange={(value) => change({ [name]: value })} />
          ))}
          <Text size="xs" c="dimmed">Kept in this browser, for every curve.</Text>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
