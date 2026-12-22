/** The Hosts tool window: the hosts, and the one chosen in their place (its
 * GPUs and this user's jobs), laid out for a narrow panel. Nothing here opens
 * a page tab on a plain click, but what runs on a host; with Cmd or Ctrl held
 * a host opens its page (`HostPage`, with its tables) in a tab. The host shown
 * is kept in this browser. Narrower than `NARROWEST`, the window scrolls. */

import { Alert, Box, Button, Collapse, Group, Progress, Stack, Text, UnstyledButton } from "@mantine/core";
import { useLocalStorage } from "@mantine/hooks";
import { IconChevronRight } from "@tabler/icons-react";
import { useState } from "react";

import { useDomain } from "../../api/hooks";
import type { Model } from "../../api/models";
import { ActionGlyph } from "../../ui/actionIcons";
import { size } from "../../ui/format";
import { AnchorLink, opensHere } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { StateBadge, stateTone } from "../../ui/StateBadge";
import { HostSettingsLink } from "../settings/HostSettingsDialog";
import { AddHostButton, HOST_REFRESH_MS, memoryText, poolText } from "./HostsPage";

type Host = Model<"HostEntryView">;
type Gpu = Model<"GpuUsageView">;
type Job = Model<"JobUsageView">;

/** The width the rows are laid out for at the least, in pixels. */
const NARROWEST = 256;

const REACHED: Record<string, string> = { ssh: "SSH", local: "this machine" };
const SCHEDULERS: Record<string, string> = { slurm: "Slurm", host: "naavik's own scheduler", builtin: "naavik's own scheduler" };

/** How a host is reached and what starts its jobs, in a line: "SSH · Slurm". */
export function hostText(host: Pick<Host, "transport" | "scheduler">): string {
  return [host.transport && (REACHED[host.transport] ?? host.transport), host.scheduler && (SCHEDULERS[host.scheduler] ?? host.scheduler)]
    .filter(Boolean).join(" · ");
}

export function HostsPanel() {
  const [kept, setShown] = useLocalStorage({ key: "naavik.hosts-panel.host", defaultValue: "", getInitialValueInEffect: false });
  const hosts = useDomain("/api/v1/hosts", {});
  // A host kept that is no longer in the hosts file: the list.
  const shown = kept !== "" && (hosts.data?.items.some((host) => host.name === kept) ?? true) ? kept : "";
  return (
    <Box miw={NARROWEST}>
      {shown !== ""
        ? <OneHost key={shown} host={shown} onBack={() => setShown("")} />
        : (
          <Stack gap="sm">
            <Group><AddHostButton /></Group>
            <Loading query={hosts}>
              {(data) => (
                <>
                  <Warnings warnings={data.warnings ?? []} />
                  {data.items.length === 0 && <Text size="sm" c="dimmed">no hosts yet</Text>}
                  <Stack role="list" aria-label="Hosts" gap="xs">
                    {data.items.map((host) => <HostRow key={host.name} host={host} onShow={() => setShown(host.name)} />)}
                  </Stack>
                </>
              )}
            </Loading>
          </Stack>
        )}
    </Box>
  );
}

function HostRow({ host, onShow }: { host: Host; onShow: () => void }) {
  return (
    <Box role="listitem">
      <Group gap="xs" wrap="nowrap" justify="space-between">
        <AnchorLink to="/hosts/$host" params={{ host: host.name }} ff="monospace" size="sm" truncate title={host.name} {...opensHere(onShow)}>
          {host.name}
        </AnchorLink>
        <HostSettingsLink host={host.name} />
      </Group>
      <Text size="xs" c="dimmed">{hostText(host)}</Text>
      {host.problem && <Text size="xs" c="red" style={{ overflowWrap: "anywhere" }}>{host.problem}</Text>}
    </Box>
  );
}

/** One host in the panel; refreshed while it is shown. */
function OneHost({ host, onBack }: { host: string; onBack: () => void }) {
  const usage = useDomain("/api/v1/hosts/{host}/usage", { params: { path: { host } } }, { refetchInterval: HOST_REFRESH_MS });
  return (
    <Stack gap="sm">
      <Box>
        <Button variant="subtle" size="compact-xs" leftSection={<ActionGlyph action="back" />} onClick={onBack}>All hosts</Button>
        <Group gap="xs" wrap="nowrap" justify="space-between">
          <Text fw={600} ff="monospace" truncate title={host}>{host}</Text>
          <HostSettingsLink host={host} />
        </Group>
      </Box>
      <Loading query={usage}>
        {(data) => (
          <>
            <Text size="xs" c="dimmed">
              {SCHEDULERS[data.scheduler] ?? data.scheduler}{data.gpus !== null ? `; experiments may use ${poolText(data)}` : ""}
            </Text>
            <Warnings warnings={data.warnings ?? []} />
            {data.gpu_problem && (
              <Alert color="yellow" p="xs" title="Could not read GPUs">
                <Text size="xs" style={{ overflowWrap: "anywhere" }}>{data.gpu_problem}</Text>
              </Alert>
            )}
            {data.gpus !== null && data.gpus.length > 0 && <Gpus gpus={data.gpus} />}
            <Jobs jobs={data.jobs} />
          </>
        )}
      </Loading>
    </Stack>
  );
}

/** How a host's GPUs stand, in a line: "3 free · 4 yours · 1 busy outside naavik". */
export function gpuSummary(gpus: Pick<Gpu, "held_by" | "busy_outside" | "in_pool">[]): string {
  const count = (which: (gpu: (typeof gpus)[number]) => boolean) => gpus.filter(which).length;
  const free = (gpu: (typeof gpus)[number]) => !gpu.held_by && !gpu.busy_outside;
  const counts: [number, string][] = [
    [count((gpu) => free(gpu) && gpu.in_pool), "free"],
    [count((gpu) => Boolean(gpu.held_by)), "yours"],
    [count((gpu) => gpu.busy_outside), "busy outside naavik"],
    [count((gpu) => free(gpu) && !gpu.in_pool), "not in the pool"],
  ];
  return counts.filter(([number], at) => number > 0 || at === 0).map(([number, what]) => `${number} ${what}`).join(" · ");
}

function Heading({ title, says }: { title: string; says?: string }) {
  return (
    <Group gap="xs" align="baseline">
      <Text size="sm" fw={600} component="h3">{title}</Text>
      {says && <Text size="xs" c="dimmed">{says}</Text>}
    </Group>
  );
}

const MIB = 1024 * 1024;

function Gpus({ gpus }: { gpus: Gpu[] }) {
  return (
    <Stack gap={6}>
      <Heading title="GPUs" says={gpuSummary(gpus)} />
      <Stack role="list" aria-label="GPUs" gap={8}>
        {gpus.map((gpu) => {
          const known = gpu.memory_used_mib !== null && Boolean(gpu.memory_total_mib);
          return (
            <Box role="listitem" key={gpu.uuid}>
              <Group gap="xs" wrap="nowrap">
                <Text size="xs" ff="monospace" style={{ flexShrink: 0 }}>GPU {gpu.index}</Text>
                {known && <Progress value={(100 * gpu.memory_used_mib!) / gpu.memory_total_mib!} size="sm" flex={1} miw={40} aria-label={`GPU ${gpu.index} memory`} />}
                <Text size="xs" c="dimmed" title={memoryText(gpu)} style={{ flexShrink: 0 }}>
                  {known ? `${size(gpu.memory_used_mib! * MIB)} / ${size(gpu.memory_total_mib! * MIB)}` : memoryText(gpu)}
                </Text>
              </Group>
              <Box pl="md" miw={0}>
                {gpu.held_by
                  ? <Runs mission={gpu.mission} experiment={gpu.experiment} node={null} name={gpu.held_by} job={gpu.held_by} />
                  : <Text size="xs" c={gpu.busy_outside ? "orange" : "dimmed"}>{gpu.busy_outside ? "busy outside naavik" : gpu.in_pool ? "free" : "free, not in the pool"}</Text>}
              </Box>
            </Box>
          );
        })}
      </Stack>
    </Stack>
  );
}

/** What a job runs, on a line: its experiment, else its mission's job, else its name (no receipt here). Cut at
 * its start, as names differ at their ends; whole on hover, with the job's ID. */
function Runs({ mission, experiment, node, name, job }: { mission: string | null; experiment: string | null; node: string | null; name: string | null; job: string }) {
  const says = (what: string | null) => [what, `job ${job}`].filter(Boolean).join("\n");
  if (mission && experiment) {
    return (
      <AnchorLink to="/launches/$launch/experiments/$" params={{ launch: mission, _splat: experiment }} ff="monospace" size="xs" display="block"
        truncate="start" ta="left" title={says(experiment)}>
        <bdi dir="ltr">{experiment}</bdi>
      </AnchorLink>
    );
  }
  if (mission) {
    return (
      <AnchorLink to="/launches/$launch" params={{ launch: mission }} ff="monospace" size="xs" display="block" truncate="start" ta="left" title={says(mission)}>
        <bdi dir="ltr">{node ?? mission}</bdi>
      </AnchorLink>
    );
  }
  return <Text size="xs" ff="monospace" truncate title={says(name)}>{name ?? job}</Text>;
}

export interface LaunchJobs {
  /** The launch the jobs are of; null: none known here. */
  launch: string | null;
  jobs: Job[];
}

/** The jobs by the launch they are of, those running first (the launches with one, and in each launch), then
 * those waiting for one thing together, else as given; jobs of no launch known here last. */
export function jobsByLaunch(jobs: Job[]): LaunchJobs[] {
  const runs = (job: Job) => stateTone(job.state) === "blue";
  const runningFirst = (all: Job[]) => [...all.filter(runs), ...all.filter((job) => !runs(job))];
  const groups = new Map<string | null, Job[]>();
  for (const job of runningFirst(jobs)) groups.set(job.mission, [...(groups.get(job.mission) ?? []), job]);
  const all = [...groups].map(([launch, of]) => {
    const reasons = [...new Set(of.map((job) => job.waiting))];
    return { launch, jobs: reasons.flatMap((reason) => of.filter((job) => job.waiting === reason)) };
  });
  return [...all.filter((group) => group.launch !== null), ...all.filter((group) => group.launch === null)];
}

function Jobs({ jobs }: { jobs: Job[] }) {
  const running = jobs.filter((job) => stateTone(job.state) === "blue").length;
  if (jobs.length === 0) return <Box><Heading title="Your jobs" /><Text size="xs" c="dimmed">None queued or running.</Text></Box>;
  return (
    <Stack gap={6}>
      <Heading title="Your jobs" says={`${running} running · ${jobs.length - running} waiting`} />
      {jobsByLaunch(jobs).map(({ launch, jobs: of }) => (
        <Box key={launch ?? ""}>
          {launch
            ? <AnchorLink to="/launches/$launch" params={{ launch }} size="xs" fw={600} display="block" truncate title={launch}>{launch}</AnchorLink>
            : <Text size="xs" fw={600}>Of no launch known here</Text>}
          <Stack role="list" aria-label={launch ? `Jobs of ${launch}` : "Other jobs"} gap={4} pl="xs">
            {of.map((job, at) => (
              <Box role="listitem" key={job.job}>
                {/* Why it waits, once for the jobs waiting for the same. */}
                {job.waiting && job.waiting !== of[at - 1]?.waiting && <Text size="xs" c="dimmed" mt={at > 0 ? 4 : 0}>{job.waiting}</Text>}
                <Group gap="xs" wrap="nowrap">
                  <StateBadge state={job.state} />
                  <Box flex={1} miw={0}><Runs mission={job.mission} experiment={job.experiment} node={job.node} name={job.name} job={job.job} /></Box>
                  {job.gpus !== null && <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>{job.gpus} GPU{job.gpus === 1 ? "" : "s"}</Text>}
                </Group>
              </Box>
            ))}
          </Stack>
        </Box>
      ))}
    </Stack>
  );
}

/** Warnings folded into a line saying how many there are. */
function Warnings({ warnings }: { warnings: string[] }) {
  const [open, setOpen] = useState(false);
  if (warnings.length === 0) return null;
  return (
    <Box>
      <UnstyledButton onClick={() => setOpen(!open)} aria-expanded={open}>
        <Group gap={4} wrap="nowrap">
          <IconChevronRight size={12} style={{ transform: open ? "rotate(90deg)" : undefined }} />
          <Text size="xs" c="orange">{warnings.length} warning{warnings.length === 1 ? "" : "s"}</Text>
        </Group>
      </UnstyledButton>
      <Collapse expanded={open}>
        <Stack gap={4} pl="md">
          {warnings.map((warning) => <Text key={warning} size="xs" style={{ overflowWrap: "anywhere" }}>{warning}</Text>)}
        </Stack>
      </Collapse>
    </Box>
  );
}
