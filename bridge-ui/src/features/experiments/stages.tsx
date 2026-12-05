import { Group, Select, Stack, Switch } from "@mantine/core";
import { useMemo, useState } from "react";

import { useStream } from "../../api/hooks";
import type { Model } from "../../api/models";
import { streamUrl, type StreamBatch } from "../../api/stream";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { foldOutput, NO_OUTPUT } from "../../ui/output";
import { Terminal } from "../../ui/Terminal";
import { colorTerminal, SetupLog, setupGroups } from "../logs/Log";

/** How much of a long output is shown at first: its last 256 KiB. */
export const OUTPUT_TAIL_BYTES = 256 * 1024;

export function stageLabel(step: string): string {
  return step.charAt(0).toUpperCase() + step.slice(1);
}

/** The log of an experiment's run, or of a step of its mission. */
const START_STYLE = { start: true, tinted: false, programControls: false };
const NO_LOG = { raw: NO_OUTPUT, styled: NO_OUTPUT, style: START_STYLE };

function foldLogOutput(output: typeof NO_LOG, batch: StreamBatch): typeof NO_LOG {
  const style = { ...(batch.reset ? START_STYLE : output.style) };
  return {
    raw: foldOutput(output.raw, batch),
    styled: foldOutput(output.styled, { ...batch, events: batch.events.map((event) =>
      typeof event.data.text === "string"
        ? { ...event, data: { ...event.data, text: colorTerminal(event.data.text, style) } }
        : event,
    ) }),
    style,
  };
}

export function Output({ mission, name, attempts, setup = false }: {
  mission: string; name: string; attempts: Model<"Attempt">[]; setup?: boolean;
}) {
  const latest = attempts.at(-1)?.attempt ?? null;
  const [attempt, setAttempt] = useState<number | null>(null);
  const [whole, setWhole] = useState(false);
  const [raw, setRaw] = useState(false);
  const url = streamUrl("/api/v1/missions/{mission}/experiments/{experiment}/output", {
    path: { mission, experiment: name },
    query: { attempt: attempt ?? latest ?? undefined, tail: whole ? undefined : OUTPUT_TAIL_BYTES },
  });
  const output = useStream(url, foldLogOutput, NO_LOG);
  const { raw: source, styled } = output.state;
  const groups = useMemo(() => setup && !raw ? setupGroups(source.chunks.join(""), source.first) : [], [setup, raw, source]);
  return (
    <Stack gap="xs">
      <Group>
        {attempts.length > 1 && (
          <Select
            label="Attempt"
            data={attempts.map((item) => String(item.attempt))}
            value={String(attempt ?? latest)}
            onChange={(value) => setAttempt(value === null ? null : Number(value))}
            w={120}
            allowDeselect={false}
          />
        )}
        <Switch
          label="From its start (else its last 256 KiB)"
          checked={whole}
          onChange={(event) => setWhole(event.currentTarget.checked)}
        />
        {setup && <Switch label="Terminal view" checked={raw} onChange={(event) => setRaw(event.currentTarget.checked)} />}
      </Group>
      {output.error ? (
        <ErrorPanel error={output.error} title="Its output could not be read" />
      ) : setup && !raw ? (
        <SetupLog key={output.epoch} groups={groups} />
      ) : (
        <Terminal key={output.epoch} output={setup ? source : styled} />
      )}
    </Stack>
  );
}
