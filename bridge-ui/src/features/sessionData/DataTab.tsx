/** An experiment's recorded data (`data_recorder`): a value by name, at an
 * iteration, drawn. The files come from its session's events, as they are
 * written. */

import { Group, Select, Slider, Stack, Text } from "@mantine/core";
import { useState } from "react";

import { RecordedValueView } from "./DataViews";
import { recordedNames, type DataSaved } from "./views";

// The default export: the page loads this tab (and the figures) when it is first shown.
export default function DataTab({ mission, experiment, saved }: { mission: string; experiment: string; saved: DataSaved[] }) {
  const names = recordedNames(saved);
  const [name, setName] = useState<string | null>(null);
  // Null: follow the newest iteration as files arrive.
  const [iteration, setIteration] = useState<number | null>(null);
  const shown = names.find((entry) => entry.name === name) ?? names[0];
  if (shown === undefined) {
    return (
      <Text size="sm" c="dimmed">
        No data recorded: a session records tensors and tables with <Text span ff="monospace" inherit>data_recorder</Text>.
      </Text>
    );
  }
  const files = shown.files;
  const index = iteration === null ? files.length - 1 : Math.max(0, files.findIndex((file) => file.iteration === iteration));
  const file = files[index];
  if (file === undefined) return null; // (a name is listed for a file it has)
  return (
    <Stack>
      <Group align="flex-end" gap="md">
        <Select label="Recorded value" size="xs" value={shown.name} allowDeselect={false} miw={220}
          data={names.map((entry) => entry.name)}
          onChange={(value) => { setName(value); setIteration(null); }} />
        <Stack gap={2} flex={1} maw={480}>
          <Text size="xs" fw={500}>
            Iteration {file.iteration}{iteration === null && files.length > 1 ? " (newest)" : ""} · {index + 1} of {files.length}
          </Text>
          {files.length > 1 && (
            <Slider thumbLabel="Iteration" min={0} max={files.length - 1} value={index} label={(at) => files[at]?.iteration}
              onChange={(at) => setIteration(at === files.length - 1 ? null : files[at]?.iteration ?? null)} />
          )}
        </Stack>
      </Group>
      <RecordedValueView key={shown.name} mission={mission} experiment={experiment} name={shown.name} iteration={file.iteration}
        alongside={saved.filter((other) => other.iteration === file.iteration && other.name !== shown.name && other.kind === "tensor"
          && other.shape.length === 1).map((other) => ({ name: other.name, length: other.shape[0]! }))} />
    </Stack>
  );
}
