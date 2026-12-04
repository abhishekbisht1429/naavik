/** One campaign: its missions (files, and New mission from one of its
 * sessions), its sessions (`SessionList`), its shared components (with
 * what uses each), and its launches. */

import { Badge, Button, Code, Divider, Group, Modal, Select, Stack, Tabs, Text, Title, Tooltip } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { useDomain, usePaged } from "../../api/hooks";
import type { Model } from "../../api/models";
import { columnsOf, DataTable } from "../../ui/DataTable";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { ago, at } from "../../ui/format";
import { AnchorLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { LoadOlder, useRecent } from "../../ui/recent";
import { StateBadge } from "../../ui/StateBadge";
import { useFileTimes } from "../configs/fileTimes";
import { REFRESH_MS } from "../missions/MissionsPage";
import { nameOf } from "../sessions/sessions";
import { SessionList } from "../sessions/SessionList";
import { type Campaign, usedBy } from "./campaigns";
import { SharedComponents } from "./CampaignsPage";

function NewMission({ campaign, onClose }: { campaign: Campaign; onClose: () => void }) {
  const navigate = useNavigate();
  const [session, setSession] = useState<string | null>(null);
  return (
    <Stack>
      <Select
        label="Session"
        description={`what its experiments start from: one of ${campaign.name}'s sessions`}
        searchable
        data-autofocus
        data={campaign.sessions.map((path) => ({ value: path, label: `${nameOf(path)} · ${path}` }))}
        value={session}
        onChange={setSession}
        nothingFoundMessage="no sessions in this campaign"
      />
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>
          Cancel
        </Button>
        <Button
          disabled={session === null}
          onClick={() => {
            onClose();
            void navigate({ to: "/mission-files/new", search: { from: session! } });
          }}
        >
          Build it
        </Button>
      </Group>
    </Stack>
  );
}

function Missions({ campaign }: { campaign: Campaign }) {
  const [creating, setCreating] = useState(false);
  const times = useFileTimes();
  const { shown, older, showOlder } = useRecent(campaign.missions, times);
  return (
    <Stack gap="sm">
      <Group>
        <Button size="xs" variant="light" onClick={() => setCreating(true)} disabled={campaign.sessions.length === 0}>
          New mission
        </Button>
        {campaign.sessions.length === 0 && (
          <Text size="xs" c="dimmed">
            a mission runs the campaign's sessions: make one first
          </Text>
        )}
      </Group>
      <Stack gap={4} aria-label="Mission files">
        {campaign.missions.length === 0 && (
          <Text size="sm" c="dimmed">
            no mission files yet
          </Text>
        )}
        {shown.map((path) => (
          <AnchorLink key={path} to="/mission-files/$" params={{ _splat: path }} size="sm">
            {nameOf(path)} <Code fz="xs">{path}</Code>
          </AnchorLink>
        ))}
        <LoadOlder older={older} onClick={showOlder} />
      </Stack>
      <Modal opened={creating} onClose={() => setCreating(false)} title="New mission" overlayProps={{ blur: 2 }}>
        <NewMission campaign={campaign} onClose={() => setCreating(false)} />
      </Modal>
    </Stack>
  );
}

function Sessions({ campaign }: { campaign: Campaign }) {
  const graph = useDomain("/api/v1/config-graph", {});
  if (graph.error) return <ErrorPanel error={graph.error} />;
  const own = new Set(campaign.sessions);
  return <SessionList files={(graph.data?.files ?? []).filter((file) => own.has(file.path))} campaign={campaign} />;
}

function Shared({ campaign }: { campaign: Campaign }) {
  const graph = useDomain("/api/v1/config-graph", {});
  const files = graph.data?.files ?? [];
  const references = graph.data?.references ?? [];
  return (
    <Stack gap={4} aria-label="Shared components">
      {campaign.shared_components.length === 0 && (
        <Text size="sm" c="dimmed">
          none yet: share a component from one of its sessions (Share in campaign), and the others can include it
        </Text>
      )}
      <SharedComponents paths={campaign.shared_components} users={(path) => usedBy(files, references, path)} />
    </Stack>
  );
}

/** How often the launches' states are asked of their hosts: when one is
 * queued or running, and otherwise. */
const IDLE_REFRESH_MS = 60_000;

type Mission = Model<"Mission">;

/** A launch's state now: from its host (or from here alone, while it is launching), or why it is not known. */
function LaunchState({ launch, live, asking }: { launch: Mission; live: Mission | undefined; asking: boolean }) {
  const state = live?.state ?? launch.state;
  if (state) return <StateBadge state={state} />;
  const why = live?.problem ?? null;
  if (!why && asking) return <Text size="sm" c="dimmed">asking its host…</Text>;
  return (
    <Tooltip label={why ?? "its host did not say"} multiline maw={360}>
      <Group gap={6} wrap="nowrap">
        <Text size="sm" c="dimmed">not known</Text>
        <StateBadge state={launch.status} />
      </Group>
    </Tooltip>
  );
}

/** A mission's experiments by state, the commonest first: "3 done, 1 failed". */
function statesText(states: Record<string, number> | null | undefined, total: number | null): string {
  const counts = Object.entries(states ?? {}).sort((a, b) => b[1] - a[1]);
  if (counts.length > 0) return counts.map(([state, count]) => `${count} ${state}`).join(", ");
  return total === null ? "" : String(total);
}

function LaunchTable({ title, launches, live, asking }: { title: string; launches: Mission[]; live: Map<string, Mission>; asking: boolean }) {
  const column = columnsOf<Mission>();
  const columns = [
    column.accessor("created", {
      header: "Launched",
      sortFn: "datetime",
      cell: (cell) => (
        <Tooltip label={at(cell.getValue())}>
          <Text size="sm" style={{ whiteSpace: "nowrap" }}>{ago(cell.getValue()) || "time not known"}</Text>
        </Tooltip>
      ),
    }),
    column.display({ id: "state", header: "State",
      cell: (cell) => <LaunchState launch={cell.row.original} live={live.get(cell.row.original.mission)} asking={asking} /> }),
    column.accessor((launch) => statesText(live.get(launch.mission)?.experiment_states, launch.experiment_count), { id: "experiments", header: "Experiments" }),
    column.accessor((launch) => launch.launched_with_host ?? launch.host?.name ?? "", { id: "host", header: "Host" }),
    column.accessor("mission", {
      header: "Mission",
      cell: (cell) => (
        <AnchorLink to="/missions/$mission" params={{ mission: cell.getValue() }} size="sm" ff="monospace">
          {cell.getValue()}
        </AnchorLink>
      ),
    }),
  ];
  return (
    <Stack gap={4}>
      <Divider label={`${title} (${launches.length})`} labelPosition="left" />
      <DataTable rows={launches} columns={columns} rowKey={(launch) => launch.mission} label={title} />
    </Stack>
  );
}

/** The campaign's launches, newest first: at once as recorded here, then,
 * as their hosts answer, those queued or running apart from the others. */
function Launches({ campaign }: { campaign: Campaign }) {
  const query = { campaign: campaign.name };
  const missions = usePaged("/api/v1/missions", { params: { query } }, { refetchInterval: REFRESH_MS });
  const states = usePaged("/api/v1/missions", { params: { query: { ...query, live: true } } }, {
    refetchInterval: (items) => (items.some((item) => item.active) ? REFRESH_MS : IDLE_REFRESH_MS),
  });
  if (missions.error) return <ErrorPanel error={missions.error} />;
  const rows = missions.items;
  const live = new Map(states.items.map((item) => [item.mission, item]));
  const asking = states.isFetching;
  const group = (active: boolean | null) => rows.filter((row) => (live.get(row.mission)?.active ?? row.active ?? null) === active);
  const table = (title: string, launches: Mission[]) => launches.length > 0 && <LaunchTable title={title} launches={launches} live={live} asking={asking} />;
  return (
    <Stack gap="lg" aria-label="Launched from this campaign">
      {states.error && <ErrorPanel error={states.error} title="The states cannot be read" />}
      {missions.isPending && <Text size="sm" c="dimmed">reading the launches…</Text>}
      {!missions.isPending && rows.length === 0 && (
        <Text size="sm" c="dimmed">
          nothing launched from this campaign yet
        </Text>
      )}
      {table("Running or queued", group(true))}
      {table("State not known", group(null))}
      {table("Not running", group(false))}
      {missions.hasNextPage && (
        <Button variant="light" size="xs" w="fit-content" loading={missions.isFetchingNextPage}
          onClick={() => { void missions.more(); void states.more(); }}>
          More
        </Button>
      )}
    </Stack>
  );
}

export function CampaignPage({ name }: { name: string }) {
  const campaign = useDomain("/api/v1/campaigns/{name}", { params: { path: { name } } });
  const [tab, setTab] = useState("missions");
  return (
    <Loading query={campaign}>
      {(data) => (
        <Stack>
          <Group justify="space-between" align="baseline">
            <Group gap="sm" align="baseline">
              <Title order={3}>{data.name}</Title>
              <Text size="sm" c="dimmed" ff="monospace">
                {data.folder}
              </Text>
            </Group>
            <AnchorLink to="/campaigns" size="sm">
              all campaigns
            </AnchorLink>
          </Group>
          {data.problem ? (
            <Text c="red" size="sm">
              {data.problem}
            </Text>
          ) : (
            data.description && <Text size="sm">{data.description}</Text>
          )}
          <Tabs value={tab} onChange={(value) => value && setTab(value)} keepMounted={false}>
            <Tabs.List>
              <Tabs.Tab value="missions">
                Missions <Badge size="xs" variant="default">{data.missions.length}</Badge>
              </Tabs.Tab>
              <Tabs.Tab value="sessions">
                Sessions <Badge size="xs" variant="default">{data.sessions.length}</Badge>
              </Tabs.Tab>
              <Tabs.Tab value="shared">
                Shared components <Badge size="xs" variant="default">{data.shared_components.length}</Badge>
              </Tabs.Tab>
              <Tabs.Tab value="launches">Launches</Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel value="missions" pt="sm">
              <Missions campaign={data} />
            </Tabs.Panel>
            <Tabs.Panel value="sessions" pt="sm">
              <Sessions campaign={data} />
            </Tabs.Panel>
            <Tabs.Panel value="shared" pt="sm">
              <Shared campaign={data} />
            </Tabs.Panel>
            <Tabs.Panel value="launches" pt="sm">
              <Launches campaign={data} />
            </Tabs.Panel>
          </Tabs>
        </Stack>
      )}
    </Loading>
  );
}
