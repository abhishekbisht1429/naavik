/** What a mission used: its GPU time from this machine's run records
 * (`naavik gpu-hours`: every attempt, each run's GPUs x its hours) and,
 * when asked, the disk it takes on its host (`naavik disk-use`). */

import { Alert, Button, Group, Stack, Text } from "@mantine/core";
import { useState } from "react";

import { useDomain } from "../../api/hooks";
import type { Model } from "../../api/models";
import { DataTable, columnsOf } from "../../ui/DataTable";
import { size } from "../../ui/format";
import { AnchorLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";

type RunHours = Model<"RunGpuHoursView">;

export function hoursText(hours: number | null): string {
  return hours === null ? "?" : hours.toFixed(2);
}

function runColumns(mission: string) {
  const column = columnsOf<RunHours>();
  return [
    column.accessor("experiment", {
      header: "Experiment",
      cell: (cell) =>
        cell.getValue() ? (
          <AnchorLink to="/launches/$launch/experiments/$" params={{ launch: mission, _splat: cell.getValue() ?? "" }} ff="monospace" size="sm">
            {cell.getValue()}
          </AnchorLink>
        ) : (
          "?"
        ),
    }),
    column.accessor("attempt", { header: "Attempt" }),
    column.accessor("gpus", { header: "GPUs" }),
    column.accessor("gpu_hours", {
      header: "GPU-hours",
      cell: (cell) => `${hoursText(cell.getValue())}${cell.row.original.open_ended ? ` (so far: ${cell.row.original.state})` : ""}`,
    }),
    column.accessor("run_id", {
      header: "Run",
      enableSorting: false,
      cell: (cell) => (
        <AnchorLink to="/launches/$launch/runs/$run" params={{ launch: mission, run: cell.getValue() }} ff="monospace" size="sm">
          {cell.getValue()}
        </AnchorLink>
      ),
    }),
  ];
}

function GpuHours({ mission }: { mission: string }) {
  const found = useDomain("/api/v1/missions/{mission}/gpu-hours", { params: { path: { mission } } });
  return (
    <Loading query={found}>
      {(data) => {
        const missing = data.experiment_count === null ? 0 : data.experiment_count - data.experiments_with_runs;
        return (
          <Stack gap="xs">
            <Text size="sm">
              <b>{hoursText(data.gpu_hours)} GPU-hours</b> from the runs of {data.experiments_with_runs}
              {data.experiment_count === null ? "" : ` of ${data.experiment_count}`} experiments
            </Text>
            {data.warnings.map((warning) => (
              <Alert key={warning} color="yellow">
                {warning}
              </Alert>
            ))}
            {missing > 0 && (
              <Alert color="yellow" title={`${missing} experiment${missing === 1 ? " has" : "s have"} no run here`}>
                Runs an earlier naavik recorded are in the host's own registry until <code>naavik runs sync</code> brings them; until then they are not counted.
              </Alert>
            )}
            <DataTable rows={data.runs} columns={runColumns(mission)} rowKey={(row) => row.run_id} label="GPU time" empty="no run of it recorded here" />
          </Stack>
        );
      }}
    </Loading>
  );
}

type DiskUse = Model<"MissionDiskUseView">;

const diskColumn = columnsOf<DiskUse["experiments"][number]>();
const diskColumns = [
  diskColumn.accessor("experiment", { header: "Experiment" }),
  diskColumn.accessor("kib", { header: "Disk", cell: (cell) => size(cell.getValue() * 1024) }),
];

function DiskUse({ mission }: { mission: string }) {
  const [asked, setAsked] = useState(false);
  const found = useDomain("/api/v1/missions/{mission}/disk-use", { params: { path: { mission } } }, { enabled: asked, refetchOnWindowFocus: false });
  return (
    <Stack gap="xs">
      <Group>
        <Button size="xs" variant="light" loading={found.isFetching} onClick={() => (asked ? void found.refetch() : setAsked(true))}>
          {asked ? "Measure again" : "Measure disk use"}
        </Button>
      </Group>
      {asked && (
        <Loading query={found}>
          {(data) =>
            data.problem ? (
              <Text size="sm" c="red">
                {data.problem}
              </Text>
            ) : (
              <Stack gap="xs">
                <Text size="sm">
                  <b>{size((data.kib ?? 0) * 1024)}</b> in <code>{data.batch_dir}</code> on {data.host}
                </Text>
                <DataTable rows={data.experiments} columns={diskColumns} rowKey={(row) => row.experiment} label="Disk use" />
              </Stack>
            )
          }
        </Loading>
      )}
    </Stack>
  );
}

export function LaunchUsage({ mission }: { mission: string }) {
  return (
    <Stack gap="sm">
      <GpuHours mission={mission} />
      <DiskUse mission={mission} />
    </Stack>
  );
}
