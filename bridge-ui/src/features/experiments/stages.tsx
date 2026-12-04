/** An experiment's stages: the steps it runs after (setup, data
 * preparation), then its run; each with its state, opening its log. */

import { Button, Group, SegmentedControl, Select, Stack, Switch, Text } from "@mantine/core";
import { Fragment, useState } from "react";

import { useStream } from "../../api/hooks";
import type { Model } from "../../api/models";
import { streamUrl } from "../../api/stream";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { foldOutput, NO_OUTPUT } from "../../ui/output";
import { StateBadge } from "../../ui/StateBadge";
import { Terminal } from "../../ui/Terminal";

/** How much of a long output is shown at first: its last 256 KiB. */
export const OUTPUT_TAIL_BYTES = 256 * 1024;

/** The run's stage: no step has this name (they are setup and prepare-...). */
export const RUN = "run";

export interface Stage {
  /** The step's name, or `RUN`. */
  name: string;
  label: string;
  state: string;
  /** Why it has no log; null when it has one. */
  noLog: string | null;
  attempts: Model<"Attempt">[];
}

export function stageLabel(step: string): string {
  return step.charAt(0).toUpperCase() + step.slice(1);
}

export function stagesOf(detail: Model<"ExperimentDetail">): Stage[] {
  const blockedBy = detail.experiment.blocked_by;
  return [
    ...detail.steps.map(({ step, log }) => ({
      name: step.name,
      label: stageLabel(step.name),
      state: step.state,
      noLog: log === null ? "it has no log" : null,
      attempts: [],
    })),
    {
      name: RUN,
      label: "Run",
      state: detail.experiment.state,
      noLog: blockedBy
        ? `it never started: ${blockedBy} did not complete`
        : detail.attempts.length === 0
          ? "not submitted yet: no output"
          : null,
      attempts: detail.attempts,
    },
  ];
}

export function Stages({ stages, onOpen }: { stages: Stage[]; onOpen: (stage: string) => void }) {
  return (
    <Group gap="xs" aria-label="Stages" role="group">
      {stages.map((stage, index) => (
        <Fragment key={stage.name}>
          {index > 0 && (
            <Text span c="dimmed" aria-hidden>
              →
            </Text>
          )}
          <Button
            variant="default"
            size="xs"
            aria-label={`${stage.label}: ${stage.state}; show its log`}
            rightSection={<StateBadge state={stage.state} />}
            onClick={() => onOpen(stage.name)}
          >
            {stage.label}
          </Button>
        </Fragment>
      ))}
    </Group>
  );
}

/** The log of an experiment's run, or of a step of its mission. */
export function Output({ mission, name, attempts }: { mission: string; name: string; attempts: Model<"Attempt">[] }) {
  const latest = attempts.at(-1)?.attempt ?? null;
  const [attempt, setAttempt] = useState<number | null>(null);
  const [whole, setWhole] = useState(false);
  const url = streamUrl("/api/v1/missions/{mission}/experiments/{experiment}/output", {
    path: { mission, experiment: name },
    query: { attempt: attempt ?? latest ?? undefined, tail: whole ? undefined : OUTPUT_TAIL_BYTES },
  });
  const output = useStream(url, foldOutput, NO_OUTPUT);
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
      </Group>
      {output.error ? (
        <ErrorPanel error={output.error} title="Its output could not be read" />
      ) : (
        <Terminal key={output.epoch} output={output.state} />
      )}
    </Stack>
  );
}

/** Each stage's log in its own section; only the shown one is read. */
export function StageLogs({
  mission,
  experiment,
  stages,
  shown,
  onShow,
}: {
  mission: string;
  experiment: string;
  stages: Stage[];
  shown: string;
  onShow: (stage: string) => void;
}) {
  const stage = stages.find((item) => item.name === shown) ?? stages.at(-1)!;
  return (
    <Stack gap="xs">
      {stages.length > 1 && (
        <SegmentedControl
          aria-label="Whose log"
          data={stages.map((item) => ({ value: item.name, label: item.label }))}
          value={stage.name}
          onChange={onShow}
          w="fit-content"
        />
      )}
      {stage.noLog !== null ? (
        <Text size="sm" c="dimmed">
          {stage.noLog}
        </Text>
      ) : (
        <Output key={stage.name} mission={mission} name={stage.name === RUN ? experiment : stage.name} attempts={stage.attempts} />
      )}
    </Stack>
  );
}
