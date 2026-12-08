/** The hosts of the hosts file, and what one is doing now for this user
 * (`naavik hosts`): its GPUs (memory, which experiment holds each, or busy
 * outside naavik) and this user's queued and running jobs, with why those
 * waiting wait. A host's page refreshes while it is open. */

import { Alert, Badge, Button, Code, Group, Modal, Progress, Stack, Text, Title } from "@mantine/core";
import { useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { useDomain } from "../../api/hooks";
import type { Model } from "../../api/models";
import { DataTable, columnsOf } from "../../ui/DataTable";
import { Loading } from "../../ui/Loading";
import { AnchorLink } from "../../ui/links";
import { StateBadge } from "../../ui/StateBadge";
import { AddHost } from "../settings/AddHost";

type Host = Model<"HostEntryView">;
type Gpu = Model<"GpuUsageView">;
type Job = Model<"JobUsageView">;

/** How often an open host page asks again. */
export const HOST_REFRESH_MS = 10_000;

function Warnings({ warnings }: { warnings: string[] }) {
  return warnings.map((warning) => (
    <Alert key={warning} color="yellow">
      {warning}
    </Alert>
  ));
}

function hostColumns() {
  const column = columnsOf<Host>();
  return [
    column.accessor("name", {
      header: "Host",
      cell: (cell) => (
        <AnchorLink to="/hosts/$host" params={{ host: cell.getValue() }} ff="monospace" size="sm">
          {cell.getValue()}
        </AnchorLink>
      ),
    }),
    column.display({
      id: "settings",
      header: "",
      cell: (cell) => (
        <AnchorLink to="/hosts/$host/settings" params={{ host: cell.row.original.name }} size="sm">
          Settings
        </AnchorLink>
      ),
    }),
    column.accessor((host) => host.transport ?? "", { id: "transport", header: "Reached by" }),
    column.accessor((host) => host.scheduler ?? "", { id: "scheduler", header: "Scheduler" }),
    column.accessor((host) => host.problem ?? "", { id: "problem", header: "Problem" }),
  ];
}

/** The hosts, each opening its page (the Hosts tool window's, and the page's). */
export function HostsList() {
  const hosts = useDomain("/api/v1/hosts", {});
  const [adding, setAdding] = useState(false);
  return (
    <Stack>
      <Group>
        <Button size="compact-xs" variant="light" leftSection={<ActionGlyph action="insert" />} onClick={() => setAdding(true)}>
          Add host
        </Button>
      </Group>
      <Modal opened={adding} onClose={() => setAdding(false)} title="Add a host" size="lg">
        <AddHost onClose={() => setAdding(false)} />
      </Modal>
      <Loading query={hosts}>
        {(data) => (
          <>
            <Warnings warnings={data.warnings ?? []} />
            <DataTable rows={data.items} columns={hostColumns()} rowKey={(row) => row.name} label="Hosts" />
          </>
        )}
      </Loading>
    </Stack>
  );
}

export function HostsPage() {
  return (
    <Stack>
      <Title order={3}>Hosts</Title>
      <HostsList />
    </Stack>
  );
}

/** What runs there: the experiment (linked), else the mission's job node,
 * else the scheduler's job name (no receipt here). */
function WhatRuns({ mission, node, experiment, name }: { mission: string | null; node?: string | null; experiment: string | null; name?: string | null }) {
  if (mission && experiment) {
    return (
      <AnchorLink to="/launches/$launch/experiments/$" params={{ launch: mission, _splat: experiment }} ff="monospace" size="sm">
        {experiment}
      </AnchorLink>
    );
  }
  if (mission) {
    return (
      <Group gap={4}>
        <AnchorLink to="/launches/$launch" params={{ launch: mission }} ff="monospace" size="sm">
          {mission}
        </AnchorLink>
        {node && <Code>{node}</Code>}
      </Group>
    );
  }
  return name ? <Code>{name}</Code> : null;
}

/** Memory used as a bar and its numbers; unknown when `nvidia-smi` did not say. */
export function memoryText(gpu: Pick<Gpu, "memory_used_mib" | "memory_total_mib">): string {
  if (gpu.memory_used_mib === null || gpu.memory_total_mib === null) return "memory unknown";
  return `${gpu.memory_used_mib} / ${gpu.memory_total_mib} MiB`;
}

function gpuColumns() {
  const column = columnsOf<Gpu>();
  return [
    column.accessor("index", { header: "GPU", sortFn: "basic" }),
    column.display({
      id: "memory",
      header: "Memory",
      cell: (cell) => {
        const gpu = cell.row.original;
        const share = gpu.memory_used_mib !== null && gpu.memory_total_mib ? (100 * gpu.memory_used_mib) / gpu.memory_total_mib : null;
        return (
          <Stack gap={2} miw={160}>
            {share !== null && <Progress value={share} size="sm" aria-label={`GPU ${gpu.index} memory`} />}
            <Text size="xs">{memoryText(gpu)}</Text>
          </Stack>
        );
      },
    }),
    column.display({
      id: "held",
      header: "Used by",
      cell: (cell) => {
        const gpu = cell.row.original;
        if (gpu.held_by) {
          return gpu.mission ? <WhatRuns mission={gpu.mission} experiment={gpu.experiment} /> : <Code>{gpu.held_by}</Code>;
        }
        return gpu.busy_outside ? <Badge color="orange" variant="light">busy outside naavik</Badge> : <Text size="sm" c="dimmed">free</Text>;
      },
    }),
    column.accessor((gpu) => (gpu.in_pool ? "" : "not in the pool"), { id: "pool", header: "Pool" }),
  ];
}

function jobColumns() {
  const column = columnsOf<Job>();
  return [
    column.accessor("job", { header: "Job", cell: (cell) => <Code>{cell.getValue()}</Code> }),
    column.accessor("state", { header: "State", cell: (cell) => <StateBadge state={cell.getValue()} /> }),
    column.display({
      id: "runs",
      header: "Runs",
      cell: (cell) => {
        const job = cell.row.original;
        return <WhatRuns mission={job.mission} node={job.node} experiment={job.experiment} name={job.name} />;
      },
    }),
    column.accessor((job) => (job.gpus === null ? "" : String(job.gpus)), { id: "gpus", header: "GPUs" }),
    column.accessor((job) => job.waiting ?? "", { id: "waiting", header: "Waiting because" }),
  ];
}

/** The GPU pool and limit as the hosts file sets them. */
export function poolText(usage: Pick<Model<"HostUsageView">, "gpu_pool" | "gpu_limit">): string {
  const pool = usage.gpu_pool === null ? "every GPU" : `GPUs ${usage.gpu_pool.join(", ")}`;
  return usage.gpu_limit === null ? pool : `${pool}, at most ${usage.gpu_limit} at once`;
}

export function HostPage({ host }: { host: string }) {
  const usage = useDomain("/api/v1/hosts/{host}/usage", { params: { path: { host } } }, { refetchInterval: HOST_REFRESH_MS });
  return (
    <Stack>
      <Group justify="space-between">
        <Title order={3}>
          <Code fz="inherit">{host}</Code>
        </Title>
        <AnchorLink to="/hosts/$host/settings" params={{ host }} size="sm">
          Settings
        </AnchorLink>
      </Group>
      <Loading query={usage}>
        {(data) => (
          <Stack>
            <Warnings warnings={data.warnings ?? []} />
            <Text size="sm" c="dimmed">
              {data.scheduler} scheduler{data.gpus !== null ? `; experiments may use ${poolText(data)}` : ""}
            </Text>
            {data.gpu_problem && (
              <Alert color="yellow" title="Its GPUs cannot be read">
                {data.gpu_problem}
              </Alert>
            )}
            {data.gpus !== null && (
              <>
                <Title order={5}>GPUs</Title>
                <DataTable rows={data.gpus} columns={gpuColumns()} rowKey={(row) => row.uuid} label="GPUs" />
              </>
            )}
            <Title order={5}>Your jobs</Title>
            {data.jobs.length === 0 ? (
              <Text size="sm" c="dimmed">
                None queued or running.
              </Text>
            ) : (
              <DataTable rows={data.jobs} columns={jobColumns()} rowKey={(row) => row.job} label="Your jobs" />
            )}
          </Stack>
        )}
      </Loading>
    </Stack>
  );
}
