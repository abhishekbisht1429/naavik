import { missionNameOf } from "./launchIds";
import { Accordion, Autocomplete, Button, Divider, Group, Loader, Paper, SegmentedControl, Stack, Text, Tooltip } from "@mantine/core";
import { IconAlertTriangle, IconArrowUpRight } from "@tabler/icons-react";
import { useState } from "react";

import { useDomain, usePaged } from "../../api/hooks";
import type { Model } from "../../api/models";
import { columnsOf, DataTable } from "../../ui/DataTable";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { ago, at } from "../../ui/format";
import { ActionIconLink, AnchorLink } from "../../ui/links";
import { StateBadge, stateLabel } from "../../ui/StateBadge";
import { type LaunchObservation, useLaunchObservation } from "./launchStates";
import { REFRESH_MS } from "./LaunchesPage";
import { launchPage } from "../home/pages";
import { overviewLink } from "../comparisons/overview/overviewAddress";

type Mission = Model<"Mission">;

const UNKNOWN = "Unknown state";
/** Launches never observed, while their hosts are being asked. */
const ASKING = "Loading";
const ACTIVE = "Running or queued";
const CAMPAIGN_GROUPS = [[true, ACTIVE], [null, UNKNOWN], [false, "Not running"]] as const;
const STATE_ORDER = ["Running", "Launching", "Queued", ACTIVE, "Failed", "Partly failed", "Completed", ASKING];

function globalState(launch: Mission, waiting: boolean): string {
  const state = launch.state;
  if (!state) return launch.active ? ACTIVE : waiting ? ASKING : UNKNOWN;
  if (["succeeded", "done", "completed"].includes(state)) return "Completed";
  if (state === "submit_failed" || state.startsWith("failed")) return "Failed";
  const label = stateLabel(state);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function byState(launches: Mission[], waiting: (launch: Mission) => boolean) {
  const groups = new Map<string, Mission[]>();
  for (const launch of launches) {
    const state = globalState(launch, waiting(launch));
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
  /** The mission file the group's launches were launched from (none for a group by name or by value). */
  file?: string;
  launches: Mission[];
}

type GroupLabel = { key: unknown; name: string; detail: string | null; file?: string };

/** `rows` grouped by what `label` says they have in common, in the order of each group's newest launch. */
function groupedBy(rows: Mission[], label: (row: Mission) => GroupLabel): LaunchGroupOf[] {
  const groups = new Map<string, LaunchGroupOf>();
  for (const row of rows) {
    const { key, name, detail, file } = label(row);
    const value = encodeURIComponent(JSON.stringify(key));
    const group = groups.get(value);
    if (group) group.launches.push(row);
    else groups.set(value, { value, name, detail, ...(file ? { file } : {}), launches: [row] });
  }
  return [...groups.values()];
}

/** The file a launch was launched from, where it is now (`file_now`: followed through renames and moves; the
 * path launched from when it is gone): its name, then its folder (from the repository's root) and campaign. One
 * whose receipt records no file goes by the name its ID starts with: a current ID is that name, a UTC timestamp
 * and a digest; an older or custom ID is its own group. */
function launchedFrom(row: Mission): GroupLabel {
  const file = row.file_now ?? row.launched_file ?? null;
  if (file === null) {
    const name = missionNameOf(row.mission);
    return { key: ["named", row.campaign, name], name, detail: row.campaign };
  }
  const slash = file.lastIndexOf("/");
  const detail = [slash > 0 ? file.slice(0, slash) : null, row.campaign].filter(Boolean).join(" · ");
  return { key: ["file", file], name: file.slice(slash + 1), detail: detail || null, file };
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

/** A group's header, which opens and closes it; a mission file's group links to its mission's overview beside it
 * (a link cannot be inside the header's button). */
function GroupControl({ group }: { group: LaunchGroupOf }) {
  if (!group.file) return <Accordion.Control><GroupTitle group={group} /></Accordion.Control>;
  return (
    <Group gap={0} wrap="nowrap">
      <Accordion.Control><GroupTitle group={group} /></Accordion.Control>
      <ActionIconLink {...overviewLink(group.file)} variant="subtle" size="sm" mx="xs"
        aria-label={`The overview of mission ${group.file}`} title="Open its mission's overview">
        <IconArrowUpRight size={14} />
      </ActionIconLink>
    </Group>
  );
}

function GroupTitle({ group }: { group: LaunchGroupOf }) {
  return (
    <>
      <Text size="sm" fw={600} style={{ overflowWrap: "anywhere" }}>{group.name} ({group.launches.length})</Text>
      {group.detail && <Text size="xs" c="dimmed" style={{ overflowWrap: "anywhere" }}>{group.detail}</Text>}
    </>
  );
}

/** Why the launches' states cannot be asked for now (the observer's stream refused, or its last
 * round failed); nothing when they can. */
export function ObservationProblem({ problem }: { problem: LaunchObservation["problem"] }) {
  if (problem === null) return null;
  return typeof problem === "string"
    ? <Text size="sm" c="orange">Could not load launch states: {problem}</Text>
    : <ErrorPanel error={problem} title="Could not load launch states" />;
}

/** A launch's state as last observed: said with how long ago while its host is asked again
 * (`waiting`), or when its host could not be read; or why it is not known. */
export function LaunchState({ launch, waiting }: { launch: Mission; waiting: boolean }) {
  const { state, problem } = launch;
  const observedAt = launch.observed_at ?? null;
  const refreshing = waiting;
  if (state) {
    return (
      <Group gap={6} wrap="nowrap">
        <StateBadge state={state} />
        {refreshing && <Loader size={10} aria-label="Loading state" />}
        {(refreshing || problem) && observedAt && <Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>updated {ago(observedAt)}</Text>}
        {problem && (
          <Tooltip label={`Last updated ${at(observedAt)}. ${problem}`} multiline maw={360}>
            <IconAlertTriangle size={14} color="var(--mantine-color-orange-text)" aria-label="State unavailable" />
          </Tooltip>
        )}
      </Group>
    );
  }
  const why = problem;
  if (!why && waiting) {
    return (
      <Group gap={6} wrap="nowrap">
        <Loader size={10} />
        <Text size="sm" c="dimmed">Loading…</Text>
      </Group>
    );
  }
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
    <AnchorLink {...launchPage(mission)} size="sm" ff="monospace"
      style={{ overflowWrap: "anywhere" }}>
      {mission}
    </AnchorLink>
  );
}

type LaunchRows = { launches: Mission[]; waiting: (launch: Mission) => boolean };
type LaunchGroup = LaunchRows & { title: string };

function CompactLaunches({ launches, waiting }: LaunchRows) {
  return (
    <Stack gap={4}>
      {launches.map((launch) => {
        const details = [
          ago(launch.created) || "time not known",
          launch.launched_with_host ?? launch.host?.name,
          statesText(launch.experiment_states, launch.experiment_count),
        ].filter(Boolean);
        return (
          <Paper key={launch.mission} withBorder p="xs">
            <Stack gap={3}>
              <LaunchLink mission={launch.mission} />
              <LaunchState launch={launch} waiting={waiting(launch)} />
              <Text size="xs" c="dimmed" style={{ overflowWrap: "anywhere" }}>{details.join(" · ")}</Text>
            </Stack>
          </Paper>
        );
      })}
    </Stack>
  );
}

function GlobalLaunches({ launches, waiting }: LaunchRows) {
  const groups = byState(launches, waiting).map(([state, rows]) => ({ state, rows, value: encodeURIComponent(state) }));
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
                  <GroupControl group={group} />
                  <Accordion.Panel><CompactLaunches launches={group.launches} waiting={waiting} /></Accordion.Panel>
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
function CampaignLaunches({ title, launches, waiting, label }: LaunchGroup & { label: (row: Mission) => GroupLabel }) {
  const groups = groupedBy(launches, label);
  const [opened, onChange] = useExpanded(groups.map(({ value }) => value), () => title === ACTIVE);
  return (
    <Stack component="section" gap={4} aria-label={title}>
      <Divider label={`${title} (${launches.length})`} labelPosition="left" />
      <Accordion multiple value={opened} onChange={onChange} order={6} transitionDuration={0}>
        {groups.map((group) => (
          <Accordion.Item key={group.value} value={group.value}>
            <GroupControl group={group} />
            <Accordion.Panel>
              <LaunchTable title={group.name} launches={group.launches} waiting={waiting} />
            </Accordion.Panel>
          </Accordion.Item>
        ))}
      </Accordion>
    </Stack>
  );
}

function LaunchTable({ title, launches, waiting }: LaunchGroup) {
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
      cell: (cell) => <LaunchState launch={cell.row.original} waiting={waiting(cell.row.original)} /> }),
    column.accessor((launch) => statesText(launch.experiment_states, launch.experiment_count), { id: "experiments", header: "Experiments" }),
    column.accessor((launch) => launch.launched_with_host ?? launch.host?.name ?? "", { id: "host", header: "Host" }),
    column.accessor("mission", {
      header: "Launch",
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
  const observation = useLaunchObservation(() => missions.refetch());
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
  const { waiting } = observation;
  // Some host still to answer: what is shown of its launches is as last observed.
  const asking = rows.some(waiting);
  const global = campaign === undefined;
  return (
    <Stack gap="lg" aria-label={global ? "Global launches" : "Launched from this campaign"}>
      <ObservationProblem problem={observation.problem} />
      {missions.isPending && <Text size="sm" c="dimmed">Loading…</Text>}
      {!missions.isPending && asking && (
        <Group gap="xs" aria-label="Loading launch states">
          <Loader size="xs" />
          <Text size="sm" c="dimmed">Loading…</Text>
        </Group>
      )}
      {!missions.isPending && rows.length === 0 && (
        <Text size="sm" c="dimmed">
          {global ? "no launches yet" : "nothing launched from this campaign yet"}
        </Text>
      )}
      {grouper}
      {global ? <GlobalLaunches launches={rows} waiting={waiting} /> : CAMPAIGN_GROUPS.map(([active, named]) => {
        const launches = rows.filter((row) => (row.active ?? null) === active);
        const title = active === null && launches.some(waiting) ? ASKING : named;
        return launches.length ? (
          <CampaignLaunches key={named} title={title} launches={launches} waiting={waiting}
            label={sessionPath ? sessionValueOf : launchedFrom} />
        ) : null;
      })}
      {missions.hasNextPage && (
        <Button variant="light" size="xs" w="fit-content" loading={missions.isFetchingNextPage}
          onClick={() => {
            void missions.more();
          }}>
          More
        </Button>
      )}
    </Stack>
  );
}
