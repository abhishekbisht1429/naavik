import { Accordion, Autocomplete, Button, Divider, Group, Paper, SegmentedControl, Stack, Text, Tooltip } from "@mantine/core";
import { useState } from "react";

import { useDomain, usePaged } from "../../api/hooks";
import type { Model } from "../../api/models";
import { columnsOf, DataTable } from "../../ui/DataTable";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { ago, at } from "../../ui/format";
import { AnchorLink } from "../../ui/links";
import { StateBadge, stateLabel } from "../../ui/StateBadge";
import { REFRESH_MS } from "./LaunchesPage";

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

/** Launches that have something in common: what (`name`), more about it (`detail`), and those launches. */
interface LaunchGroupOf {
  value: string;
  name: string;
  detail: string | null;
  launches: Mission[];
}

type GroupLabel = { key: unknown; name: string; detail: string | null };

/** `rows` grouped by what `label` says they have in common, in the order of each group's newest launch. */
function groupedBy(rows: Mission[], label: (row: Mission) => GroupLabel): LaunchGroupOf[] {
  const groups = new Map<string, LaunchGroupOf>();
  for (const row of rows) {
    const { key, name, detail } = label(row);
    const value = encodeURIComponent(JSON.stringify(key));
    const group = groups.get(value);
    if (group) group.launches.push(row);
    else groups.set(value, { value, name, detail, launches: [row] });
  }
  return [...groups.values()];
}

/** The file a launch was launched from (`launched_file`): its name, then its folder (from the repository's
 * root) and campaign. One whose receipt records no file goes by the name its ID starts with: a current ID is
 * that name, a UTC timestamp and a digest; an older or custom ID is its own group. */
function launchedFrom(row: Mission): GroupLabel {
  const file = row.launched_file ?? null;
  if (file === null) {
    const name = row.mission.match(/^(.+)-\d{8}T\d{6}Z-[\da-f]{12}$/)?.[1] ?? row.mission;
    return { key: ["named", row.campaign, name], name, detail: row.campaign };
  }
  const slash = file.lastIndexOf("/");
  const detail = [slash > 0 ? file.slice(0, slash) : null, row.campaign].filter(Boolean).join(" · ");
  return { key: ["file", file], name: file.slice(slash + 1), detail: detail || null };
}

function valueText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** The values a launch's experiments have at the place asked (`session_values`). */
function sessionValueOf(row: Mission): GroupLabel {
  const values = row.session_values ?? null;
  if (values === null) return { key: ["not recorded"], name: "not recorded", detail: "launched before launches recorded their sessions" };
  if (values.length === 0) return { key: ["not set"], name: "not set", detail: "no experiment has it" };
  const texts = values.map(valueText);
  if (texts.length === 1) return { key: ["value", texts[0]], name: texts[0]!, detail: null };
  return { key: ["varies", [...texts].sort()], name: "varies", detail: texts.join(", ") };
}

/** Which of `values` are expanded: as chosen, and otherwise as `byDefault` says (so a group
 * that appears later follows it too). */
function useExpanded(values: string[], byDefault: (value: string) => boolean) {
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const opened = values.filter((value) => choices[value] ?? byDefault(value));
  const onChange = (next: string[]) => {
    const expanded = new Set(next);
    setChoices((previous) => ({ ...previous, ...Object.fromEntries(values.map((value) => [value, expanded.has(value)])) }));
  };
  return [opened, onChange] as const;
}

function GroupTitle({ group }: { group: LaunchGroupOf }) {
  return (
    <>
      <Text size="sm" fw={600} style={{ overflowWrap: "anywhere" }}>{group.name} ({group.launches.length})</Text>
      {group.detail && <Text size="xs" c="dimmed" style={{ overflowWrap: "anywhere" }}>{group.detail}</Text>}
    </>
  );
}

/** A launch's state now: from its host (or from here alone, while it is launching), or why it is not known. */
export function LaunchState({ launch, live, asking }: { launch: Mission; live: Mission | undefined; asking: boolean }) {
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
export function statesText(states: Record<string, number> | null | undefined, total: number | null): string {
  const counts = Object.entries(states ?? {}).sort((a, b) => b[1] - a[1]);
  if (counts.length > 0) return counts.map(([state, count]) => `${count} ${state}`).join(", ");
  return total === null ? "" : String(total);
}

export function LaunchLink({ mission }: { mission: string }) {
  return (
    <AnchorLink to="/launches/$launch" params={{ launch: mission }} size="sm" ff="monospace"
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
  const [opened, onChange] = useExpanded(groups.map(({ value }) => value), (value) => value === "Running");
  return (
    <Accordion multiple value={opened} onChange={onChange} order={5} transitionDuration={0}>
      {groups.map(({ state, rows, value }) => (
        <Accordion.Item key={value} value={value}>
          <Accordion.Control>
            <Text size="sm" fw={600}>{state} ({rows.length})</Text>
          </Accordion.Control>
          <Accordion.Panel>
            <Accordion multiple order={6}>
              {groupedBy(rows, launchedFrom).map((group) => (
                <Accordion.Item key={group.value} value={group.value}>
                  <Accordion.Control><GroupTitle group={group} /></Accordion.Control>
                  <Accordion.Panel><CompactLaunches launches={group.launches} live={live} asking={asking} /></Accordion.Panel>
                </Accordion.Item>
              ))}
            </Accordion>
          </Accordion.Panel>
        </Accordion.Item>
      ))}
    </Accordion>
  );
}

/** A campaign's launches in one state, grouped as `label` says: those running open. */
function CampaignLaunches({ title, launches, live, asking, label }: LaunchGroup & { label: (row: Mission) => GroupLabel }) {
  const groups = groupedBy(launches, label);
  const [opened, onChange] = useExpanded(groups.map(({ value }) => value), () => title === ACTIVE);
  return (
    <Stack component="section" gap={4} aria-label={title}>
      <Divider label={`${title} (${launches.length})`} labelPosition="left" />
      <Accordion multiple value={opened} onChange={onChange} order={6} transitionDuration={0}>
        {groups.map((group) => (
          <Accordion.Item key={group.value} value={group.value}>
            <Accordion.Control><GroupTitle group={group} /></Accordion.Control>
            <Accordion.Panel>
              <LaunchTable title={group.name} launches={group.launches} live={live} asking={asking} />
            </Accordion.Panel>
          </Accordion.Item>
        ))}
      </Accordion>
    </Stack>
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
  return <DataTable rows={launches} columns={columns} rowKey={(launch) => launch.mission} label={title} />;
}

/** What a campaign's launches are grouped by in each state: the file each was launched from, or the
 * values its experiments have at a place of their sessions (`path`: as an override writes it; "" none yet). */
type Grouping = { by: "file" } | { by: "session value"; path: string };

/** Chooses the grouping; the places offered are those whose values differ between the campaign's launches. */
function LaunchGrouping({ campaign, grouping, onChange }: { campaign: string; grouping: Grouping; onChange: (next: Grouping) => void }) {
  const [text, setText] = useState(grouping.by === "session value" ? grouping.path : "");
  const bySession = grouping.by === "session value";
  const paths = useDomain("/api/v1/missions/session-paths", { params: { query: { campaign } } }, { enabled: bySession });
  const choose = (path: string) => {
    setText(path);
    onChange({ by: "session value", path: path.trim() });
  };
  return (
    <Group gap="sm" align="center">
      <Text size="sm" c="dimmed">Group by</Text>
      <SegmentedControl size="xs" aria-label="Group launches by" value={grouping.by}
        data={[{ value: "file", label: "File" }, { value: "session value", label: "Session value" }]}
        onChange={(by) => onChange(by === "file" ? { by: "file" } : { by: "session value", path: text.trim() })} />
      {bySession && (
        <Autocomplete size="xs" w={380} aria-label="Session path" placeholder="session_config.max_iterations"
          data={paths.data?.paths ?? []} value={text} onChange={setText} onOptionSubmit={choose}
          onKeyDown={(event) => { if (event.key === "Enter") choose(text); }} onBlur={() => choose(text)} />
      )}
    </Group>
  );
}

/** Launches for one campaign or the whole workspace, newest first. Live status
 * can move a launch to a different group once its host answers. */
export function Launches({ campaign }: { campaign?: string }) {
  const [grouping, setGrouping] = useState<Grouping>({ by: "file" });
  const sessionPath = grouping.by === "session value" && grouping.path ? grouping.path : null;
  const query = campaign === undefined ? {} : { campaign };
  const missions = usePaged("/api/v1/missions", { params: { query: sessionPath ? { ...query, session_path: sessionPath } : query } },
    { refetchInterval: REFRESH_MS });
  const states = usePaged("/api/v1/missions", { params: { query: { ...query, live: true } } }, {
    refetchInterval: (items) => (items.some((item) => item.active) ? REFRESH_MS : IDLE_REFRESH_MS),
  });
  const grouper = campaign !== undefined && (
    <LaunchGrouping campaign={campaign} grouping={grouping} onChange={setGrouping} />
  );
  if (missions.error) {
    return (
      <Stack gap="lg">
        {grouper}
        <ErrorPanel error={missions.error} />
      </Stack>
    );
  }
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
      {grouper}
      {global ? <GlobalLaunches launches={rows} live={live} asking={asking} /> : CAMPAIGN_GROUPS.map(([active, title]) => {
        const launches = rows.filter((row) => (live.get(row.mission)?.active ?? row.active ?? null) === active);
        return launches.length ? (
          <CampaignLaunches key={title} title={title} launches={launches} live={live} asking={asking}
            label={sessionPath ? sessionValueOf : launchedFrom} />
        ) : null;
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
