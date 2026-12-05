import { Accordion, Button, Divider, Group, Paper, Stack, Text, Tooltip } from "@mantine/core";
import { useState } from "react";

import { usePaged } from "../../api/hooks";
import type { Model } from "../../api/models";
import { columnsOf, DataTable } from "../../ui/DataTable";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { ago, at } from "../../ui/format";
import { AnchorLink } from "../../ui/links";
import { StateBadge, stateLabel } from "../../ui/StateBadge";
import { REFRESH_MS } from "./MissionsPage";

/** How often the launches' states are asked of their hosts: when one is
 * queued or running, and otherwise. */
const IDLE_REFRESH_MS = 60_000;

type Mission = Model<"Mission">;

const UNKNOWN = "State not known";
const ACTIVE = "Running or queued";
const CAMPAIGN_GROUPS = [[true, ACTIVE], [null, UNKNOWN], [false, "Not running"]] as const;
const STATE_ORDER = ["Running", "Launching", "Queued", ACTIVE, "Failed", "Completed"];

function globalState(launch: Mission, live: Mission | undefined): string {
  const state = live?.state ?? launch.state;
  if (!state) return (live?.active ?? launch.active) ? ACTIVE : UNKNOWN;
  if (["succeeded", "done", "completed"].includes(state)) return "Completed";
  if (state === "submit_failed" || state.startsWith("failed")) return "Failed";
  const label = stateLabel(state);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function byState(launches: Mission[], live: Map<string, Mission>) {
  const groups = new Map<string, Mission[]>();
  for (const launch of launches) {
    const state = globalState(launch, live.get(launch.mission));
    const group = groups.get(state);
    if (group) group.push(launch);
    else groups.set(state, [launch]);
  }
  const priority = (state: string) => {
    const index = STATE_ORDER.indexOf(state);
    return index >= 0 ? index : STATE_ORDER.length + Number(state === UNKNOWN);
  };
  return [...groups].sort(([a], [b]) => priority(a) - priority(b) || a.localeCompare(b));
}

/** A current launch ID is its manifest name followed by a UTC timestamp and digest.
 * Older or custom IDs are shown under their full identity. */
function byMission(rows: Mission[]) {
  const groups = new Map<string, { key: string; name: string; campaign: string | null; launches: Mission[] }>();
  for (const row of rows) {
    const name = row.mission.match(/^(.+)-\d{8}T\d{6}Z-[\da-f]{12}$/)?.[1] ?? row.mission;
    const key = JSON.stringify([row.campaign, name]);
    const group = groups.get(key);
    if (group) group.launches.push(row);
    else groups.set(key, { key, name, campaign: row.campaign, launches: [row] });
  }
  return [...groups.values()];
}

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

function LaunchLink({ mission }: { mission: string }) {
  return (
    <AnchorLink to="/missions/$mission" params={{ mission }} size="sm" ff="monospace"
      style={{ overflowWrap: "anywhere" }}>
      {mission}
    </AnchorLink>
  );
}

type LaunchRows = { launches: Mission[]; live: Map<string, Mission>; asking: boolean };
type LaunchGroup = LaunchRows & { title: string };

function CompactLaunches({ launches, live, asking }: LaunchRows) {
  return (
    <Stack gap={4}>
      {launches.map((launch) => {
        const details = [
          ago(launch.created) || "time not known",
          launch.launched_with_host ?? launch.host?.name,
          statesText(live.get(launch.mission)?.experiment_states, launch.experiment_count),
        ].filter(Boolean);
        return (
          <Paper key={launch.mission} withBorder p="xs">
            <Stack gap={3}>
              <LaunchLink mission={launch.mission} />
              <LaunchState launch={launch} live={live.get(launch.mission)} asking={asking} />
              <Text size="xs" c="dimmed" style={{ overflowWrap: "anywhere" }}>{details.join(" · ")}</Text>
            </Stack>
          </Paper>
        );
      })}
    </Stack>
  );
}

function GlobalLaunches({ launches, live, asking }: LaunchRows) {
  const groups = byState(launches, live).map(([state, rows]) => ({ state, rows, value: encodeURIComponent(state) }));
  // Track closures so states that appear during polling open by default.
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const opened = groups.map(({ value }) => value).filter((value) => !collapsed.has(value));
  const onChange = (next: string[]) => {
    const expanded = new Set(next);
    setCollapsed((previous) => {
      const closed = new Set(previous);
      for (const { value } of groups) {
        if (expanded.has(value)) closed.delete(value);
        else closed.add(value);
      }
      return closed;
    });
  };
  return (
    <Accordion multiple value={opened} onChange={onChange} order={5} transitionDuration={0}>
      {groups.map(({ state, rows, value }) => (
        <Accordion.Item key={value} value={value}>
          <Accordion.Control>
            <Text size="sm" fw={600}>{state} ({rows.length})</Text>
          </Accordion.Control>
          <Accordion.Panel>
            <Accordion multiple order={6}>
              {byMission(rows).map(({ key, name, campaign, launches }) => (
                <Accordion.Item key={key} value={encodeURIComponent(key)}>
                  <Accordion.Control>
                    <Text size="sm" fw={600} style={{ overflowWrap: "anywhere" }}>{name} ({launches.length})</Text>
                    {campaign && <Text size="xs" c="dimmed">{campaign}</Text>}
                  </Accordion.Control>
                  <Accordion.Panel><CompactLaunches launches={launches} live={live} asking={asking} /></Accordion.Panel>
                </Accordion.Item>
              ))}
            </Accordion>
          </Accordion.Panel>
        </Accordion.Item>
      ))}
    </Accordion>
  );
}

function LaunchTable({ title, launches, live, asking }: LaunchGroup) {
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
      cell: (cell) => <LaunchLink mission={cell.getValue()} />,
    }),
  ];
  return (
    <Stack gap={4}>
      <Divider label={`${title} (${launches.length})`} labelPosition="left" />
      <DataTable rows={launches} columns={columns} rowKey={(launch) => launch.mission} label={title} />
    </Stack>
  );
}

/** Launches for one campaign or the whole workspace, newest first. Live status
 * can move a launch to a different group once its host answers. */
export function Launches({ campaign }: { campaign?: string }) {
  const query = campaign === undefined ? {} : { campaign };
  const missions = usePaged("/api/v1/missions", { params: { query } }, { refetchInterval: REFRESH_MS });
  const states = usePaged("/api/v1/missions", { params: { query: { ...query, live: true } } }, {
    refetchInterval: (items) => (items.some((item) => item.active) ? REFRESH_MS : IDLE_REFRESH_MS),
  });
  if (missions.error) return <ErrorPanel error={missions.error} />;
  const rows = [...new Map(missions.items.map((row) => [row.mission, row])).values()];
  const live = new Map(states.items.map((item) => [item.mission, item]));
  const asking = states.isFetching;
  const global = campaign === undefined;
  return (
    <Stack gap="lg" aria-label={global ? "Global launches" : "Launched from this campaign"}>
      {states.error && <ErrorPanel error={states.error} title="The states cannot be read" />}
      {missions.isPending && <Text size="sm" c="dimmed">reading the launches…</Text>}
      {!missions.isPending && rows.length === 0 && (
        <Text size="sm" c="dimmed">
          {global ? "no launches yet" : "nothing launched from this campaign yet"}
        </Text>
      )}
      {global ? <GlobalLaunches launches={rows} live={live} asking={asking} /> : CAMPAIGN_GROUPS.map(([active, title]) => {
        const launches = rows.filter((row) => (live.get(row.mission)?.active ?? row.active ?? null) === active);
        return launches.length ? <LaunchTable key={title} title={title} launches={launches} live={live} asking={asking} /> : null;
      })}
      {missions.hasNextPage && (
        <Button variant="light" size="xs" w="fit-content" loading={missions.isFetchingNextPage}
          onClick={() => {
            void missions.more();
            if (states.hasNextPage) void states.more();
          }}>
          More
        </Button>
      )}
    </Stack>
  );
}
