import { Group, SegmentedControl, Select, Stack, Switch } from "@mantine/core";
import { useLocalStorage } from "@mantine/hooks";
import { useMemo, useState } from "react";

import { useStream } from "../../api/hooks";
import type { Model } from "../../api/models";
import { streamUrl, type StreamBatch } from "../../api/stream";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { useThrottled } from "../../ui/debounce";
import { foldOutput, NO_OUTPUT } from "../../ui/output";
import { Terminal } from "../../ui/Terminal";
import { FormattedLog } from "../logs/FormattedLog";
import { type LogGrouping, runGroups, setupGroups } from "../logs/groups";
import { colorTerminal } from "../logs/Log";

/** How much of a long output is shown at first: its last 256 KiB. */
export const OUTPUT_TAIL_BYTES = 256 * 1024;

export function stageLabel(step: string): string {
  return step.charAt(0).toUpperCase() + step.slice(1);
}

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

/** Each kind of log: how its lines are grouped, and whether its terminal colours lines that begin with a level. */
const LOGS = {
  setup: { groups: setupGroups as LogGrouping, label: "Setup output", coloured: false },
  run: { groups: runGroups, label: "Run output", coloured: true },
};

type LogView = "formatted" | "terminal";
/** How logs are shown in this browser, until it is changed. */
const LOG_VIEW_KEY = "naavik.logView";
/** A log written to many times a second is grouped again this often. */
const GROUPED_EVERY_MS = 250;

/** The log of an experiment's run, or of a setup step of its mission (`kind`), read by its groups or as a
 * terminal shows it. */
export function Output({ mission, name, attempts, kind = "run" }: {
  mission: string; name: string; attempts: Model<"Attempt">[]; kind?: keyof typeof LOGS;
}) {
  const latest = attempts.at(-1)?.attempt ?? null;
  const [attempt, setAttempt] = useState<number | null>(null);
  const [whole, setWhole] = useState(false);
  const [view, setView] = useLocalStorage<LogView>({
    key: LOG_VIEW_KEY, defaultValue: "formatted", getInitialValueInEffect: false,
    serialize: (value) => value, deserialize: (text) => (text === "terminal" ? "terminal" : "formatted"),
  });
  const url = streamUrl("/api/v1/missions/{mission}/experiments/{experiment}/output", {
    path: { mission, experiment: name },
    query: { attempt: attempt ?? latest ?? undefined, tail: whole ? undefined : OUTPUT_TAIL_BYTES },
  });
  const output = useStream(url, foldLogOutput, NO_LOG);
  const { raw: source, styled } = output.state;
  const log = LOGS[kind];
  const read = useThrottled(source, GROUPED_EVERY_MS);
  const groups = useMemo(() => (view === "formatted" ? log.groups(read.chunks.join(""), read.first) : []), [log, view, read]);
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
          label="From the start (default: last 256 KiB)"
          checked={whole}
          onChange={(event) => setWhole(event.currentTarget.checked)}
        />
        <SegmentedControl size="xs" aria-label="Show the log as" value={view} onChange={(value) => setView(value as LogView)}
          data={[{ value: "formatted", label: "Formatted" }, { value: "terminal", label: "Terminal" }]} />
      </Group>
      {output.error ? (
        <ErrorPanel error={output.error} title="Could not read output" />
      ) : view === "formatted" ? (
        <FormattedLog key={output.epoch} groups={groups} label={log.label} startLeftOut={read.first > 0} />
      ) : (
        <Terminal key={output.epoch} output={log.coloured ? styled : source} />
      )}
    </Stack>
  );
}
