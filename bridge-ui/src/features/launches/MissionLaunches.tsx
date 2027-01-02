/** A mission's launches (those made from its file), each with the version of the file it ran, and the
 * file two of them ran (or one ran and the file now) compared. */

import { Badge, Button, Checkbox, Code, Group, Stack, Text, Tooltip } from "@mantine/core";

import { useDomain, usePaged } from "../../api/hooks";
import type { Model } from "../../api/models";
import { columnsOf, DataTable } from "../../ui/DataTable";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { ago, at } from "../../ui/format";
import { Loading } from "../../ui/Loading";
import { UnifiedDiff } from "../../ui/UnifiedDiff";
import { LaunchLink, LaunchState, ObservationProblem, statesText } from "./Launches";
import { type LaunchObservation, REFRESH_MS, useLaunchObservation } from "./launchStates";
import { versionLabels, type VersionLabel } from "./versions";
import { showsItsResults } from "./analysisResults";
import { attemptCount, byLastAttempt, lastResumed } from "./attempts";
import { launchPage } from "../home/pages";
import { AnchorLink } from "../../ui/links";
import { overviewLink } from "../comparisons/overview/overviewAddress";
import { useKept } from "../../ui/kept";
import { plural } from "../missions/describe";

type Launch = Model<"Mission">;


/** What an analysis launch analysed: each launch whose checkpoints it read (its page), how many checkpoints (an
 * experiment each), and the results of this launch's analyses of it. */
function AnalysedCell({ launch }: { launch: Launch }) {
  const sources = launch.source_missions ?? [];
  if (sources.length === 0) return null;
  const count = launch.experiment_count ?? null;
  return (
    <Stack gap={0}>
      {sources.map((source) => (
        <Text key={source} size="sm" span style={{ whiteSpace: "nowrap" }}>
          <AnchorLink to="/launches/$launch" params={{ launch: source }} size="sm" ff="monospace"
            aria-label={`Analysed launch ${source}`}>{source}</AnchorLink>
          {sources.length === 1 && count !== null && ` · ${plural(count, "checkpoint")}`}
          {" · "}
          {showsItsResults(launch)
            ? <AnchorLink {...launchPage(launch.mission)} size="sm" aria-label={`The results of ${launch.mission} on ${source}`}>results</AnchorLink>
            : (
              <AnchorLink to="/launches/$launch/analysis/results" params={{ launch: source }}
                search={{ file: launch.one_session_file ?? "", launches: [launch.mission] }}
                size="sm" aria-label={`The results of ${launch.mission} on ${source}`}>results</AnchorLink>
            )}
        </Text>
      ))}
    </Stack>
  );
}

function VersionCell({ label, version }: { label: VersionLabel | undefined; version: string | null }) {
  if (!label) return null;
  return (
    <Group gap={6} wrap="nowrap">
      <Tooltip label={version ?? "its version cannot be known (see the launch's file)"}>
        <Text size="sm" ff="monospace">{label.label}</Text>
      </Tooltip>
      {label.current === true && <Badge size="xs" variant="light" color="green" tt="none">current file</Badge>}
      {label.current === false && <Badge size="xs" variant="light" color="yellow" tt="none">edited since</Badge>}
    </Group>
  );
}

/** The mission file a launch ran. A generated one: the text the launch generated, and the session file it
 * was generated from as it was then (a launch from before generated texts were kept has only the latter). */
function RanFile({ file, launch }: { file: Model<"MissionFileContent">; launch: string }) {
  const unread = file.text === null && <Text size="sm" c="dimmed">The file it ran cannot be read: {file.problem}</Text>;
  if (!file.generated_from) return unread || <Code block aria-label={`The file ${launch} ran`}>{file.text}</Code>;
  return (
    <Stack gap="xs">
      {file.generated_mission_file !== null && file.generated_mission_file !== undefined ? (
        <Code block aria-label={`The file ${launch} ran`}>{file.generated_mission_file}</Code>
      ) : (
        <Text size="sm" c="dimmed">This launch is older than saved generated mission files; its source session file is below.</Text>
      )}
      <details open={file.generated_mission_file === null || file.generated_mission_file === undefined}>
        <summary>Source session file, as launched: <Code>{file.generated_from}</Code></summary>
        {unread || <Code block aria-label={`The session file ${launch} generated it from`}>{file.text}</Code>}
      </details>
    </Stack>
  );
}

/** The comparison asked: two launches' files (the older first), or one launch's and the file now. */
export type Comparison = { left: string; right: string | null } | { shown: string };

export function FileComparison({ comparison }: { comparison: Comparison }) {
  const shownLaunch = "shown" in comparison ? comparison.shown : null;
  const shown = useDomain("/api/v1/missions/{mission}/mission-file", { params: { path: { mission: shownLaunch ?? "" } } },
    { enabled: shownLaunch !== null });
  const pair = "left" in comparison ? comparison : null;
  const compared = useDomain("/api/v1/missions/{mission}/mission-file/difference", {
    params: { path: { mission: pair?.left ?? "" }, query: pair?.right ? { compared_with: pair.right } : {} },
  }, { enabled: pair !== null });
  if (shownLaunch !== null) {
    return (
      <Loading query={shown}>
        {(file) => <RanFile file={file} launch={shownLaunch} />}
      </Loading>
    );
  }
  return (
    <Loading query={compared}>
      {(result) => {
        const sides = `${result.left.launch} and ${result.right.launch ?? "the file now"}`;
        if (result.same) return <Text size="sm">{sides} are the same mission file version.</Text>;
        const problems = [result.left.problem, result.right.problem].filter(Boolean);
        if (!result.difference) {
          return <Text size="sm" c="dimmed">{sides} cannot be compared: {problems.join("; ") || "their texts are not known"}</Text>;
        }
        return <UnifiedDiff text={result.difference} label={`The file ${sides} ran`} />;
      }}
    </Loading>
  );
}

/** A mission's launches as its page follows them while it is shown: the list, read again every `REFRESH_MS` and as
 * each host answers how its launches stand, and the observation that has the hosts asked. */
export interface FollowedLaunches {
  launches: ReturnType<typeof usePaged<"/api/v1/missions">>;
  observation: LaunchObservation;
  /** Says how its launches stand: another text once one is launched, resumed or seen to stand otherwise (null: not
   * read yet). What is dear to read (the mission's overview) is read again when this changes. */
  standing: string | null;
}

export function useMissionLaunches(file: string): FollowedLaunches {
  const launches = usePaged("/api/v1/missions", { params: { query: { launched_file: file } } }, { refetchInterval: REFRESH_MS });
  const observation = useLaunchObservation(() => launches.refetch());
  const standing = launches.data
    ? JSON.stringify(launches.items.map((row) => [row.mission, row.state, row.experiment_states, row.observed_at, row.attempts.length])) : null;
  return { launches, observation, standing };
}

export function MissionLaunches({ file, followed: { launches, observation }, currentVersion, onHoverLaunch }: {
  file: string; followed: FollowedLaunches; currentVersion: string | null;
  /** Told the launch whose row the pointer is on (null: none): the mission's overview lights it. */
  onHoverLaunch?: (launch: string | null) => void;
}) {
  // Kept while the page is open: the list folded away and shown again has the launches picked, and what compares them.
  const [picked, setPicked] = useKept<string[]>(`missionLaunches:picked:${file}`, []);
  const [comparison, setComparison] = useKept<Comparison | null>(`missionLaunches:comparison:${file}`, null);
  if (launches.error) return <ErrorPanel error={launches.error} />;
  // A launch resumed (or retried, or extended) lately comes first: by its last attempt, then when it was launched.
  const rows = [...new Map(launches.items.map((row) => [row.mission, row])).values()].sort(byLastAttempt);
  const labels = versionLabels(rows, currentVersion);
  const pick = (mission: string, chosen: boolean) => {
    setComparison(null);
    // Two at most: a third replaces the one picked first.
    setPicked((current) => (chosen ? [...current.filter((item) => item !== mission), mission].slice(-2) : current.filter((item) => item !== mission)));
  };
  const created = new Map(rows.map((row) => [row.mission, row.created ? Date.parse(row.created) : 0]));
  const [older, newer] = [...picked].sort((a, b) => (created.get(a) ?? 0) - (created.get(b) ?? 0));
  const column = columnsOf<Launch>();
  const columns = [
    column.display({
      id: "pick", header: "Compare",
      cell: (cell) => {
        const mission = cell.row.original.mission;
        return <Checkbox aria-label={`Pick ${mission}`} checked={picked.includes(mission)}
          onChange={(event) => pick(mission, event.currentTarget.checked)} />;
      },
    }),
    column.display({
      id: "number", header: "#",
      cell: (cell) => {
        const said = `#${cell.row.original.number ?? "?"}`;
        return (
          <AnchorLink {...overviewLink(file, { launch: cell.row.original.mission })} size="sm" ff="monospace"
            aria-label={`Launch ${said} on the overview`} title="Light it on the mission's overview">{said}</AnchorLink>
        );
      },
    }),
    column.accessor("created", {
      header: "Launched", sortFn: "datetime",
      cell: (cell) => (
        <Tooltip label={at(cell.getValue())}>
          <Text size="sm" style={{ whiteSpace: "nowrap" }}>{ago(cell.getValue()) || "time not known"}</Text>
        </Tooltip>
      ),
    }),
    // Of a mission whose launches analyse (an analysis session file's own: each analysis is a launch of it).
    ...(rows.some((row) => (row.source_missions ?? []).length > 0)
      ? [column.display({ id: "analysed", header: "Analysed", cell: (cell) => <AnalysedCell launch={cell.row.original} /> })] : []),
    column.display({
      id: "version", header: "Mission file version",
      cell: (cell) => <VersionCell label={labels.get(cell.row.original.mission)} version={cell.row.original.mission_file_version ?? null} />,
    }),
    column.display({ id: "state", header: "State",
      cell: (cell) => <LaunchState launch={cell.row.original} waiting={observation.waiting(cell.row.original)} /> }),
    column.accessor((launch) => statesText(launch.experiment_states, launch.experiment_count), { id: "experiments", header: "Experiments" }),
    column.display({ id: "attempts", header: "Attempts", cell: (cell) => <AttemptsCell launch={cell.row.original} /> }),
    column.accessor((launch) => launch.launched_with_host ?? launch.host?.name ?? "", { id: "host", header: "Host" }),
    column.accessor("mission", { header: "Launch", cell: (cell) => <LaunchLink mission={cell.getValue()} /> }),
  ];
  return (
    <Stack gap="sm">
      <ObservationProblem problem={observation.problem} />
      {launches.isPending ? <Text size="sm" c="dimmed">Loading…</Text> : rows.length === 0 ? (
        <Text size="sm" c="dimmed">Not launched yet</Text>
      ) : (
        <DataTable rows={rows} columns={columns} rowKey={(launch) => launch.mission} label="Launches"
          onHover={onHoverLaunch && ((launch) => onHoverLaunch(launch?.mission ?? null))} />
      )}
      {launches.hasNextPage && (
        <Button variant="light" size="xs" w="fit-content" loading={launches.isFetchingNextPage}
          onClick={() => {
            void launches.more();
          }}>
          More
        </Button>
      )}
      {rows.length > 0 && (
        <Group gap="xs" aria-label="Compare files">
          {picked.length === 0 && <Text size="sm" c="dimmed">Pick one launch to view or compare its file, or two to compare them.</Text>}
          {picked.length === 1 && (
            <>
              <Button size="xs" variant="light" onClick={() => setComparison({ left: picked[0]!, right: null })}>Compare with the file now</Button>
              <Button size="xs" variant="subtle" onClick={() => setComparison({ shown: picked[0]! })}>Show the file it ran</Button>
            </>
          )}
          {picked.length === 2 && (
            <Button size="xs" variant="light" onClick={() => setComparison({ left: older!, right: newer! })}>Compare their files</Button>
          )}
        </Group>
      )}
      {comparison && <FileComparison key={JSON.stringify(comparison)} comparison={comparison} />}
    </Stack>
  );
}

/** How many attempts it has (the launch counted), and when it was last resumed. */
function AttemptsCell({ launch }: { launch: Launch }) {
  const resumed = lastResumed(launch);
  return (
    <Stack gap={0}>
      <Text size="sm">{attemptCount(launch)}</Text>
      {resumed && (
        <Tooltip label={at(resumed)}>
          <Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>resumed {ago(resumed)}</Text>
        </Tooltip>
      )}
    </Stack>
  );
}
