/** The parts of an experiment's page, each what one of its tabs shows: its metrics (as charts or as their
 * numbers), its recorded data, its log, its checkpoints and attempts, its records. A training experiment's page
 * shows them as tabs; an analysis's one after the other, what it recorded first. */

import { Group, SegmentedControl, Stack, Text, Title } from "@mantine/core";
import { lazy, Suspense } from "react";

import type { Model } from "../../api/models";
import { DataTable, columnsOf } from "../../ui/DataTable";
import { valueText } from "../../ui/format";
import { ButtonLink } from "../../ui/links";
import { TextBlock } from "../../ui/TextBlock";
import { launchPage } from "../home/pages";
import { isActive } from "../launches/status";
import { ExperimentRuns } from "../runs/MissionRuns";
import type { DataSaved } from "../sessionData/views";
import { type Metrics, valueNames } from "./live";
import { Output, stageLabel } from "./stages";

const DataTab = lazy(() => import("../sessionData/DataTab"));
const MetricCharts = lazy(() => import("./MetricCharts"));

/** How an experiment's metrics are shown. */
export type MetricsShown = "charts" | "table";

/** The training figures every metrics record has a place for, as columns. */
const column = columnsOf<Metrics>();
const TRAINING_COLUMNS = [
  { has: (row: Metrics) => row.loss != null, column: column.accessor("loss", { header: "Loss", cell: (cell) => valueText(cell.getValue()) }) },
  { has: (row: Metrics) => row.gradNorm != null, column: column.accessor("gradNorm", { header: "Grad norm", cell: (cell) => valueText(cell.getValue()) }) },
  {
    has: (row: Metrics) => row.learningRates?.[0] != null,
    column: column.accessor((row) => row.learningRates?.[0] ?? null, { id: "lr", header: "Learning rate", cell: (cell) => valueText(cell.getValue()) }),
  },
];

/** The table's columns: the iteration, the training figures (`recordedOnly`: those some row of `rows` has, an
 * analysis records none of them), then each value recorded by name. */
function metricColumns(names: string[], rows: Metrics[], recordedOnly: boolean) {
  return [
    column.accessor("iteration", { header: "Iteration" }),
    ...TRAINING_COLUMNS.filter((each) => !recordedOnly || rows.some(each.has)).map((each) => each.column),
    ...names.map((name) =>
      column.accessor((row) => row.values[name] ?? null, {
        id: `value:${name}`,
        header: name,
        cell: (cell) => valueText(cell.getValue()),
      }),
    ),
  ];
}

/** Its metrics, as charts or as a table of their numbers (`shown`, chosen on it). `rows`: a row per iteration;
 * `metrics`: as its stream gave them. `recordedOnly`: the table leaves out a training figure it never recorded. */
export function MetricsPanel({ mission, experiment, rows, metrics, saved, active, shown, onShown, recordedOnly = false }: {
  mission: string; experiment: string; rows: Metrics[]; metrics: Metrics[]; saved: DataSaved[]; active: boolean;
  shown: MetricsShown; onShown: (shown: MetricsShown) => void; recordedOnly?: boolean;
}) {
  return (
    <Stack gap="sm">
      <SegmentedControl
        aria-label="Show metrics as"
        size="xs"
        w="fit-content"
        value={shown}
        onChange={(value) => onShown(value as MetricsShown)}
        data={[{ value: "charts", label: "Charts" }, { value: "table", label: "Table" }]}
      />
      {shown === "charts" ? (
        <Suspense fallback={<Text size="sm" c="dimmed">loading the charts…</Text>}>
          <MetricCharts mission={mission} experiment={experiment} saved={saved} active={active} />
        </Suspense>
      ) : (
        <DataTable
          rows={[...rows].reverse()}
          columns={metricColumns(valueNames(metrics), rows, recordedOnly)}
          rowKey={(item) => String(item.iteration)}
          label="Metrics"
          empty="no metrics recorded yet"
        />
      )}
    </Stack>
  );
}

/** Its recorded data (`data_recorder`), loaded when first shown. */
export function DataPanel({ mission, experiment, saved, live }: { mission: string; experiment: string; saved: DataSaved[]; live: boolean }) {
  return (
    <Suspense fallback={<Text size="sm" c="dimmed">loading the charts…</Text>}>
      <DataTab mission={mission} experiment={experiment} saved={saved} live={live} />
    </Suspense>
  );
}

/** Its run's log, read while it shows; `noRun`: why there is none to read. */
export function LogPanel({ mission, experiment, attempts, noRun }: {
  mission: string; experiment: string; attempts: Model<"Attempt">[]; noRun: string | null;
}) {
  return noRun ? <Text size="sm" c="dimmed">{noRun}</Text> : <Output mission={mission} name={experiment} attempts={attempts} />;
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

/** Its checkpoints (with the way to analyse them on its launch's run tree) and its attempts. */
export function AttemptsPanel({ mission, experiment, checkpoints, attempts }: {
  mission: string; experiment: string; checkpoints: Model<"ExperimentCheckpoint">[]; attempts: Model<"Attempt">[];
}) {
  return (
    <Stack>
      <DataTable
        rows={checkpoints}
        columns={checkpointColumns}
        rowKey={(item) => item.path}
        label="Checkpoints"
        empty="no checkpoints yet"
      />
      {checkpoints.length > 0 && (
        <Group>
          <ButtonLink {...launchPage(mission)} search={{ analyseExperiment: experiment }} size="xs"
            title="Select checkpoints on the launch's run tree, its newest selected">
            Analyse
          </ButtonLink>
        </Group>
      )}
      <DataTable rows={attempts} columns={attemptColumns} rowKey={(item) => String(item.attempt)} label="Attempts" />
    </Stack>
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

/** Its run records, then its run's record and each setup step's, under their own headings. */
export function RecordPanel({ mission, detail }: { mission: string; detail: Model<"ExperimentDetail"> }) {
  const row = detail.experiment;
  return (
    <Stack>
      <ExperimentRuns mission={mission} experiment={{ name: row.name, state: row.state, attempt: row.attempt ?? null, active: isActive(row) }} />
      <RecordSection title="Run" record={detail.record} empty="No record yet: the run has not finished" />
      {detail.steps.map((item) => (
        <RecordSection key={item.step.name} title={stageLabel(item.step.name)} record={item.record} empty="No record written" />
      ))}
    </Stack>
  );
}
