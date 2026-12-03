/** One experiment of a mission: its state, what its session says now, its
 * metrics, raw output (Logs), record, config, attempts and checkpoints. */

import { Group, Select, Stack, Switch, Tabs, Text, Title } from "@mantine/core";
import { useState } from "react";

import { NOT_FOUND_RETRY_MS, useDomain, useStream } from "../../api/hooks";
import type { Model } from "../../api/models";
import { streamUrl } from "../../api/stream";
import { DataTable, columnsOf } from "../../ui/DataTable";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { valueText } from "../../ui/format";
import { AnchorLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { foldOutput, NO_OUTPUT } from "../../ui/output";
import { StateBadge } from "../../ui/StateBadge";
import { Terminal } from "../../ui/Terminal";
import { TextBlock } from "../../ui/TextBlock";
import { isActive } from "../missions/status";
import { REFRESH_MS } from "../missions/MissionsPage";
import { foldLive, LIVE_TYPES, type Metrics, NOT_LIVE, valueNames } from "./live";
import { LivePanel } from "./LivePanel";
import { AnnotationBar } from "../annotations/Annotations";

/** How much of a long output is shown at first: its last 256 KiB. */
export const OUTPUT_TAIL_BYTES = 256 * 1024;

function metricColumns(names: string[]) {
  const column = columnsOf<Metrics>();
  return [
    column.accessor("iteration", { header: "Iteration" }),
    column.accessor("loss", { header: "Loss", cell: (cell) => valueText(cell.getValue()) }),
    column.accessor("gradNorm", { header: "Grad norm", cell: (cell) => valueText(cell.getValue()) }),
    column.accessor((row) => row.learningRates?.[0] ?? null, {
      id: "lr",
      header: "Learning rate",
      cell: (cell) => valueText(cell.getValue()),
    }),
    ...names.map((name) =>
      column.accessor((row) => row.values[name] ?? null, {
        id: `value:${name}`,
        header: name,
        cell: (cell) => valueText(cell.getValue()),
      }),
    ),
  ];
}

const attemptColumn = columnsOf<Model<"Attempt">>();
const attemptColumns = [
  attemptColumn.accessor("attempt", { header: "Attempt" }),
  attemptColumn.accessor("job_ref", { header: "Job" }),
  attemptColumn.accessor("log", { header: "Output file", enableSorting: false }),
];

const checkpointColumn = columnsOf<Model<"ExperimentCheckpoint">>();
const checkpointColumns = [
  checkpointColumn.accessor("iteration", { header: "Iteration" }),
  checkpointColumn.accessor("total_iterations", { header: "Of" }),
  checkpointColumn.accessor("path", { header: "Path", enableSorting: false }),
];

function Output({ mission, experiment, attempts }: { mission: string; experiment: string; attempts: Model<"Attempt">[] }) {
  const latest = attempts.at(-1)?.attempt ?? null;
  const [attempt, setAttempt] = useState<number | null>(null);
  const [whole, setWhole] = useState(false);
  const shown = attempt ?? latest;
  const url = streamUrl("/api/v1/missions/{mission}/experiments/{experiment}/output", {
    path: { mission, experiment },
    query: { attempt: shown ?? undefined, tail: whole ? undefined : OUTPUT_TAIL_BYTES },
  });
  const output = useStream(url, foldOutput, NO_OUTPUT);
  return (
    <Stack gap="xs">
      <Group>
        {attempts.length > 1 && (
          <Select
            label="Attempt"
            data={attempts.map((item) => String(item.attempt))}
            value={shown === null ? null : String(shown)}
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
        <Terminal output={output.state} />
      )}
    </Stack>
  );
}

export function ExperimentPage({ mission, experiment }: { mission: string; experiment: string }) {
  const detail = useDomain(
    "/api/v1/missions/{mission}/experiments/{experiment}",
    { params: { path: { mission, experiment } } },
    { refetchInterval: (query) => (query.state.data && isActive(query.state.data.experiment) ? REFRESH_MS : false) },
  );
  const live = useStream(
    streamUrl("/api/v1/missions/{mission}/experiments/{experiment}/events", {
      path: { mission, experiment },
      query: { types: LIVE_TYPES },
    }),
    foldLive,
    NOT_LIVE,
    detail.data && !isActive(detail.data.experiment) ? null : NOT_FOUND_RETRY_MS,
  );
  return (
    <Loading query={detail}>
      {(data) => (
        <Stack>
          <AnchorLink to="/missions/$mission" params={{ mission }} size="sm" ff="monospace">
            ← {mission}
          </AnchorLink>
          <Group justify="space-between">
            <Title order={3} ff="monospace">
              {data.experiment.name}
            </Title>
            <StateBadge state={data.experiment.state} />
          </Group>
          <AnnotationBar target={{ mission, experiment }} />
          <Text size="sm" c="dimmed">
            {data.experiment.values && <>{data.experiment.values} · </>}
            on <b>{data.host.name}</b>
            {data.experiment.attempt != null && <> · attempt {data.experiment.attempt}</>}
            {(data.experiment.waiting ?? data.experiment.detail) && <> · {data.experiment.waiting ?? data.experiment.detail}</>}
          </Text>
          {data.warnings.map((warning) => (
            <Text key={warning} size="sm" c="yellow">
              {warning}
            </Text>
          ))}
          <LivePanel
            live={live}
            retrySeconds={NOT_FOUND_RETRY_MS / 1000}
            ended={isActive(data.experiment) ? null : [data.experiment.state, data.experiment.detail].filter(Boolean).join(": ")}
          />
          <Tabs defaultValue="metrics" keepMounted={false}>
            <Tabs.List>
              <Tabs.Tab value="metrics">Metrics ({live.state.metrics.length})
              </Tabs.Tab>
              <Tabs.Tab value="logs">Logs</Tabs.Tab>
              <Tabs.Tab value="record">Record</Tabs.Tab>
              <Tabs.Tab value="config">Config</Tabs.Tab>
              <Tabs.Tab value="attempts">
                Attempts and checkpoints ({data.attempts.length}, {data.checkpoints.length})
              </Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel value="metrics" pt="sm">
              <DataTable
                rows={[...live.state.metrics].reverse()}
                columns={metricColumns(valueNames(live.state.metrics))}
                rowKey={(row) => String(row.iteration)}
                label="Metrics"
                empty="no metrics recorded yet"
              />
            </Tabs.Panel>
            <Tabs.Panel value="logs" pt="sm">
              {/* Its output: read only while this tab shows. */}
              {data.experiment.blocked_by ? (
                <Stack gap="xs">
                  <Text size="sm">It never started: this is the log of {data.experiment.blocked_by}, which did not complete.</Text>
                  <Output mission={mission} experiment={data.experiment.blocked_by} attempts={[]} />
                </Stack>
              ) : data.attempts.length > 0 ? (
                <Output
                  mission={mission}
                  experiment={experiment}
                  attempts={data.attempts}
                />
              ) : (
                <Text size="sm" c="dimmed">
                  not submitted yet: no output
                </Text>
              )}
            </Tabs.Panel>
            <Tabs.Panel value="record" pt="sm">
              <TextBlock value={data.record} empty="no record yet: its run has not finished" />
            </Tabs.Panel>
            <Tabs.Panel value="config" pt="sm">
              <Stack gap="xs">
                <Text size="xs" c="dimmed">
                  <Text span ff="monospace" inherit>
                    tasks/{data.experiment.name}/config.yaml
                  </Text>{" "}
                  on {data.host.name}, as the launcher compiled it for this experiment
                </Text>
                <TextBlock value={data.config_text ?? data.config} empty="its session config is not on its host yet" />
              </Stack>
            </Tabs.Panel>
            <Tabs.Panel value="attempts" pt="sm">
              <Stack>
                <DataTable rows={data.attempts} columns={attemptColumns} rowKey={(row) => String(row.attempt)} label="Attempts" />
                <DataTable
                  rows={data.checkpoints}
                  columns={checkpointColumns}
                  rowKey={(row) => row.path}
                  label="Checkpoints"
                  empty="no checkpoints yet"
                />
              </Stack>
            </Tabs.Panel>
          </Tabs>
        </Stack>
      )}
    </Loading>
  );
}
