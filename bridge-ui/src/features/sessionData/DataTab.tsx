/** An experiment's recorded data (`data_recorder`): a value by name, drawn
 * at the iteration slid to. The files come from its session's events, as
 * they are written. */

import { Select, Stack, Text } from "@mantine/core";
import { useMemo, useState } from "react";

import { ValueAlongIterations } from "./DataViews";
import { recordedNames, type DataSaved } from "./views";

// The default export: the page loads this tab (and the figures) when it is first shown.
export default function DataTab({ mission, experiment, saved, live }: {
  mission: string; experiment: string; saved: DataSaved[];
  /** The experiment runs: more may be recorded. */
  live: boolean;
}) {
  const names = useMemo(() => recordedNames(saved), [saved]);
  const [name, setName] = useState<string | null>(null);
  const shown = names.find((entry) => entry.name === name) ?? names[0];
  if (shown === undefined) {
    return (
      <Text size="sm" c="dimmed">
        No data recorded: a session records tensors, tables and pictures with <Text span ff="monospace" inherit>data_recorder</Text>.
      </Text>
    );
  }
  return (
    <Stack>
      <Select label="Recorded value" size="xs" value={shown.name} allowDeselect={false} w={280} maw="100%"
        data={names.map((entry) => entry.name)} onChange={setName} />
      <ValueAlongIterations key={shown.name} mission={mission} experiment={experiment} name={shown.name} files={shown.files} saved={saved} live={live} />
    </Stack>
  );
}
