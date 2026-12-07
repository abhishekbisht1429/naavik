/** One experiment of a mission: its state and stages, what its session says
 * now, its metrics, recorded data, session files, logs, checkpoints, attempts and records; its config,
 * fixed at launch, in a side panel. */

import { Button, Drawer, Group, MultiSelect, SegmentedControl, Stack, Tabs, Text, Title } from "@mantine/core";
import { lazy, Suspense, useMemo, useState } from "react";

import { NOT_FOUND_RETRY_MS, useDomain, useStream } from "../../api/hooks";
import type { Model } from "../../api/models";
import { streamUrl } from "../../api/stream";
import { ActionGlyph } from "../../ui/actionIcons";
import { DataTable, columnsOf } from "../../ui/DataTable";
import { valueText } from "../../ui/format";
import { AnchorLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { StateBadge, stateLabel } from "../../ui/StateBadge";
import { TextBlock } from "../../ui/TextBlock";
import { isActive } from "../missions/status";
import { AnalyseCheckpoints, useLaunchedWithHost } from "../missions/AnalyseCheckpoints";
import type { Picks } from "../missionFiles/draft";
import { REFRESH_MS } from "../missions/MissionsPage";
import { foldLive, LIVE_TYPES, type Metrics, metricsByIteration, NOT_LIVE, valueNames } from "./live";
import { LivePanel } from "./LivePanel";
import { Output, stageLabel } from "./stages";
import { ExperimentRuns } from "../runs/MissionRuns";
import { AnnotationBar } from "../annotations/Annotations";
import { FilesTab } from "../sessionData/FilesTab";
import { recordedNames } from "../sessionData/views";

const DataTab = lazy(() => import("../sessionData/DataTab"));
const MetricCharts = lazy(() => import("./MetricCharts"));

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

/** A new analysis mission over some of this experiment's checkpoints
 * (its newest picked first); the same controls as the mission's
 * checkpoint grid. */
function AnalyseExperimentCheckpoints({ mission, experiment, checkpoints }: {
  mission: string; experiment: string; checkpoints: { iteration: number | null }[];
}) {
  const iterations = useMemo(
    () => [...new Set(checkpoints.flatMap((item) => (item.iteration === null ? [] : [item.iteration])))].sort((a, b) => a - b),
    [checkpoints],
  );
  const [chosen, setChosen] = useState<string[] | null>(null);
  const host = useLaunchedWithHost(mission);
  if (iterations.length === 0) return null;
  const picked = chosen ?? [String(iterations[iterations.length - 1])];
  const picks: Picks = picked.length > 0 ? { [experiment]: picked.map(Number).sort((a, b) => a - b) } : {};
  return (
    <Group align="end" role="group" aria-label="Analyse its checkpoints">
      <MultiSelect size="xs" label="Checkpoints to analyse" w={260} value={picked} onChange={setChosen}
        data={iterations.map((iteration) => ({ value: String(iteration), label: `iteration ${iteration}` }))} />
      <AnalyseCheckpoints mission={mission} picks={picks} host={host} />
    </Group>
  );
}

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
  // One row per iteration: what every hook recorded there.
  const metricRows = useMemo(() => metricsByIteration(live.state.metrics), [live.state.metrics]);
  // Null until chosen: the page opens on what matters in its state.
  const [tab, setTab] = useState<string | null>(null);
  const [configShown, setConfigShown] = useState(false);
  const [metricsShown, setMetricsShown] = useState<"charts" | "table">("charts");
  return (
    <Loading query={detail}>
      {(data) => {
        const row = data.experiment;
        const succeeded = row.state === "done";
        const endedUnstarted = !isActive(row) && !succeeded && live.error?.code === "not_found";
        // Said once: in the panel below when it ended before its session.
        const said = endedUnstarted ? null : (row.waiting ?? row.detail);
        const facts = [row.attempt != null && `attempt ${row.attempt}`, row.values, said].filter(Boolean);
        const noRun = row.blocked_by
          ? `It never started: ${row.blocked_by} did not complete.`
          : data.attempts.length === 0 ? "No run log yet." : null;
        return (
          <Stack>
            <AnchorLink to="/missions/$mission" params={{ mission }} size="sm" ff="monospace">
              ← {mission}
            </AnchorLink>
            <Stack gap={4} align="flex-start">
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
              <Button variant="transparent" size="compact-xs" px={0} leftSection={<ActionGlyph action="viewConfig" />}
                onClick={() => setConfigShown(true)}>
                View config
              </Button>
            </Stack>
            {data.warnings.map((warning) => (
              <Text key={warning} size="sm" c="yellow">
                {warning}
              </Text>
            ))}
            {row.blocked_by && (
              <Group gap="xs">
                <Text size="sm">Blocked by {stageLabel(row.blocked_by)}</Text>
                <AnchorLink to="/missions/$mission" params={{ mission }} search={{ setup: row.blocked_by }} size="sm">
                  View setup log
                </AnchorLink>
              </Group>
            )}
            {data.steps.some(({ step }) => step.name !== row.blocked_by) && (
              <Group gap="xs" role="group" aria-label="Setup prerequisites">
                <Text size="sm" c="dimmed">Setup prerequisites</Text>
                {data.steps.filter(({ step }) => step.name !== row.blocked_by).map(({ step }) => (
                  <AnchorLink key={step.name} to="/missions/$mission" params={{ mission }} search={{ setup: step.name }} size="sm">
                    {stageLabel(step.name)} · {stateLabel(step.state)}
                  </AnchorLink>
                ))}
              </Group>
            )}
            <LivePanel
              live={live}
              retrySeconds={NOT_FOUND_RETRY_MS / 1000}
              ended={isActive(row) ? null : [row.state, row.detail].filter(Boolean).join(": ")}
              succeeded={succeeded}
            />
            <Tabs value={tab ?? (endedUnstarted || row.blocked_by ? "logs" : "metrics")} onChange={setTab} keepMounted={false}>
              <Tabs.List>
                <Tabs.Tab value="metrics">Metrics ({metricRows.length})</Tabs.Tab>
                <Tabs.Tab value="data">Data ({recordedNames(live.state.saved).length})</Tabs.Tab>
                <Tabs.Tab value="files">Files</Tabs.Tab>
                <Tabs.Tab value="logs">Logs</Tabs.Tab>
                <Tabs.Tab value="attempts">
                  Checkpoints and attempts ({data.checkpoints.length}, {data.attempts.length})
                </Tabs.Tab>
                <Tabs.Tab value="record">Record</Tabs.Tab>
              </Tabs.List>
              <Tabs.Panel value="metrics" pt="sm">
                <Stack gap="sm">
                  <SegmentedControl
                    aria-label="Show metrics as"
                    size="xs"
                    w="fit-content"
                    value={metricsShown}
                    onChange={(value) => setMetricsShown(value as "charts" | "table")}
                    data={[{ value: "charts", label: "Charts" }, { value: "table", label: "Table" }]}
                  />
                  {metricsShown === "charts" ? (
                    <Suspense fallback={<Text size="sm" c="dimmed">loading the charts…</Text>}>
                      <MetricCharts metrics={live.state.metrics} />
                    </Suspense>
                  ) : (
                    <DataTable
                      rows={[...metricRows].reverse()}
                      columns={metricColumns(valueNames(live.state.metrics))}
                      rowKey={(item) => String(item.iteration)}
                      label="Metrics"
                      empty="no metrics recorded yet"
                    />
                  )}
                </Stack>
              </Tabs.Panel>
              <Tabs.Panel value="data" pt="sm">
                <Suspense fallback={<Text size="sm" c="dimmed">loading the charts…</Text>}>
                  <DataTab mission={mission} experiment={experiment} saved={live.state.saved} />
                </Suspense>
              </Tabs.Panel>
              <Tabs.Panel value="files" pt="sm">
                {/* Listed on its host while this tab shows. */}
                <FilesTab mission={mission} experiment={experiment} />
              </Tabs.Panel>
              <Tabs.Panel value="logs" pt="sm">
                {/* Read only while this tab shows. */}
                {noRun ? <Text size="sm" c="dimmed">{noRun}</Text> : (
                  <Output mission={mission} name={experiment} attempts={data.attempts} />
                )}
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
                  <AnalyseExperimentCheckpoints mission={mission} experiment={experiment} checkpoints={data.checkpoints} />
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
