/** One experiment of a mission: its state and stages, what its session says
 * now, its metrics, logs, checkpoints, attempts and records; its config,
 * fixed at launch, in a side panel. */

import { Button, Drawer, Group, Stack, Tabs, Text, Title } from "@mantine/core";
import { useState } from "react";

import { NOT_FOUND_RETRY_MS, useDomain, useStream } from "../../api/hooks";
import type { Model } from "../../api/models";
import { streamUrl } from "../../api/stream";
import { DataTable, columnsOf } from "../../ui/DataTable";
import { valueText } from "../../ui/format";
import { AnchorLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { StateBadge } from "../../ui/StateBadge";
import { TextBlock } from "../../ui/TextBlock";
import { isActive } from "../missions/status";
import { REFRESH_MS } from "../missions/MissionsPage";
import { foldLive, LIVE_TYPES, type Metrics, NOT_LIVE, valueNames } from "./live";
import { LivePanel } from "./LivePanel";
import { RUN, StageLogs, stageLabel, Stages, stagesOf } from "./stages";
import { ExperimentRuns } from "../runs/MissionRuns";
import { AnnotationBar } from "../annotations/Annotations";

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

/** One record under its own heading. */
function RecordSection({ title, record, empty }: { title: string; record: unknown; empty: string }) {
  return (
    <Stack gap={4} component="section" aria-label={`Record of ${title}`}>
      <Title order={5}>{title}</Title>
      <TextBlock value={record} empty={empty} />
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
  // Null until chosen: the page opens on what matters in its state.
  const [tab, setTab] = useState<string | null>(null);
  const [stage, setStage] = useState<string | null>(null);
  const [configShown, setConfigShown] = useState(false);
  const openLog = (name: string) => {
    setStage(name);
    setTab("logs");
  };
  return (
    <Loading query={detail}>
      {(data) => {
        const row = data.experiment;
        const stages = stagesOf(data);
        const succeeded = row.state === "done";
        const endedUnstarted = !isActive(row) && !succeeded && live.error?.code === "not_found";
        // Said once: in the panel below when it ended before its session.
        const said = endedUnstarted ? null : (row.waiting ?? row.detail);
        const facts = [row.attempt != null && `attempt ${row.attempt}`, row.values, said].filter(Boolean);
        return (
          <Stack>
            <AnchorLink to="/missions/$mission" params={{ mission }} size="sm" ff="monospace">
              ← {mission}
            </AnchorLink>
            <Group justify="space-between" align="flex-start">
              <Stack gap={4}>
                <Group gap="sm">
                  <Title order={3} ff="monospace">
                    {row.name}
                  </Title>
                  <StateBadge state={row.state} />
                  <AnnotationBar target={{ mission, experiment }} compact />
                </Group>
                <Text size="sm" c="dimmed">
                  on <b>{data.host.name}</b>
                  {facts.map((fact) => ` · ${fact}`)}
                </Text>
              </Stack>
              <Button variant="light" size="xs" onClick={() => setConfigShown(true)}>
                Config
              </Button>
            </Group>
            {data.warnings.map((warning) => (
              <Text key={warning} size="sm" c="yellow">
                {warning}
              </Text>
            ))}
            <Stages stages={stages} onOpen={openLog} />
            <LivePanel
              live={live}
              retrySeconds={NOT_FOUND_RETRY_MS / 1000}
              ended={isActive(row) ? null : [row.state, row.detail].filter(Boolean).join(": ")}
              succeeded={succeeded}
              action={
                row.blocked_by && (
                  <Button variant="light" color="red" size="xs" onClick={() => openLog(row.blocked_by!)}>
                    Show {row.blocked_by} log
                  </Button>
                )
              }
            />
            <Tabs value={tab ?? (endedUnstarted || row.blocked_by ? "logs" : "metrics")} onChange={setTab} keepMounted={false}>
              <Tabs.List>
                <Tabs.Tab value="metrics">Metrics ({live.state.metrics.length})</Tabs.Tab>
                <Tabs.Tab value="logs">Logs</Tabs.Tab>
                <Tabs.Tab value="attempts">
                  Checkpoints and attempts ({data.checkpoints.length}, {data.attempts.length})
                </Tabs.Tab>
                <Tabs.Tab value="record">Record</Tabs.Tab>
              </Tabs.List>
              <Tabs.Panel value="metrics" pt="sm">
                <DataTable
                  rows={[...live.state.metrics].reverse()}
                  columns={metricColumns(valueNames(live.state.metrics))}
                  rowKey={(item) => String(item.iteration)}
                  label="Metrics"
                  empty="no metrics recorded yet"
                />
              </Tabs.Panel>
              <Tabs.Panel value="logs" pt="sm">
                {/* Read only while this tab shows. */}
                <StageLogs
                  mission={mission}
                  experiment={experiment}
                  stages={stages}
                  shown={stage ?? row.blocked_by ?? RUN}
                  onShow={setStage}
                />
              </Tabs.Panel>
              <Tabs.Panel value="attempts" pt="sm">
                <Stack>
                  <DataTable
                    rows={data.checkpoints}
                    columns={checkpointColumns}
                    rowKey={(item) => item.path}
                    label="Checkpoints"
                    empty="no checkpoints yet"
                  />
                  <DataTable rows={data.attempts} columns={attemptColumns} rowKey={(item) => String(item.attempt)} label="Attempts" />
                </Stack>
              </Tabs.Panel>
              <Tabs.Panel value="record" pt="sm">
                <Stack>
                  <ExperimentRuns mission={mission} experiment={{ name: row.name, state: row.state, attempt: row.attempt ?? null, active: isActive(row) }} />
                  <RecordSection title="Run" record={data.record} empty="no record yet: its run has not finished" />
                  {data.steps.map((item) => (
                    <RecordSection key={item.step.name} title={stageLabel(item.step.name)} record={item.record} empty="it wrote no record" />
                  ))}
                </Stack>
              </Tabs.Panel>
            </Tabs>
            <Drawer opened={configShown} onClose={() => setConfigShown(false)} position="right" size="lg" title="Config, fixed at launch">
              <Stack gap="xs">
                <Text size="xs" c="dimmed">
                  <Text span ff="monospace" inherit>
                    tasks/{row.name}/config.yaml
                  </Text>{" "}
                  on {data.host.name}, as the launcher compiled it for this experiment
                </Text>
                <TextBlock value={data.config_text ?? data.config} empty="its session config is not on its host yet" maxHeight={900} />
              </Stack>
            </Drawer>
          </Stack>
        );
      }}
    </Loading>
  );
}
