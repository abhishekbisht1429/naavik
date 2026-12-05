/** Sessions compared, as `summarize` compares them: the missions and runs
 * picked (kept in the address), a table of seed groups and one of the
 * sessions (the hyperparameters that differ, then each metric), the config
 * they share, and the problems the bridge found. A mission that ran
 * elsewhere is read from its fetched copy: the page offers to fetch its
 * metrics (the Fetch operation, without checkpoints or logs), and to fetch
 * them again. */

import { Accordion, Alert, Button, Code, CopyButton, Group, List, MultiSelect, Stack, Switch, TagsInput, Text, Title } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { useDomain, usePaged } from "../../api/hooks";
import { DataTable, columnsOf } from "../../ui/DataTable";
import { at, valueText } from "../../ui/format";
import { Loading } from "../../ui/Loading";
import { REFRESH_MS } from "../missions/MissionsPage";
import { OperationAction } from "../operations/OperationAction";
import { AcrossCheckpointsSection } from "./AcrossCheckpointsSection";
import { CurvesSection } from "./CurvesSection";
import { type ComparisonSearch, comparisonQuery, comparisonSearch, hasSources, missionsToFetch } from "./search";
import {
  type GroupRow,
  type SessionRow,
  type Summary,
  fieldHeader,
  groupStats,
  hyperparameterColumns,
  sessionValue,
  statsText,
} from "./tables";

/** Each metric's fields reported, in order: its tag, the field, and
 * whether higher is better (a `max` metric sorts highest first). */
function metricFields(summary: Summary): { tag: string; field: string; highFirst: boolean }[] {
  return summary.metrics.flatMap((metric) =>
    summary.fields
      .filter((field) => field !== "best" || metric.direction !== null)
      .map((field) => ({ tag: metric.tag, field, highFirst: metric.direction === "max" })),
  );
}

function sessionColumns(summary: Summary) {
  const column = columnsOf<SessionRow>();
  return [
    column.accessor("session_id", { header: "Session", cell: (cell) => <Code>{cell.getValue()}</Code> }),
    ...(summary.groups ? [column.accessor((row) => row.group ?? "", { id: "group", header: "Group" })] : []),
    ...hyperparameterColumns(summary, false).map((hyper) =>
      column.accessor((row) => valueText(row.hyperparameters[hyper.name]), { id: `h:${hyper.name}`, header: hyper.name }),
    ),
    ...metricFields(summary).map(({ tag, field, highFirst }) =>
      column.accessor((row) => sessionValue(row, tag, field) ?? undefined, {
        id: `m:${tag}:${field}`,
        header: fieldHeader(tag, field, summary.last_n),
        sortFn: "basic",
        sortDescFirst: highFirst,
        sortUndefined: "last",
        cell: (cell) => valueText(cell.getValue()),
      }),
    ),
  ];
}

function groupColumns(summary: Summary) {
  const column = columnsOf<GroupRow>();
  return [
    column.accessor("name", { header: "Group" }),
    column.accessor((row) => row.members.length, { id: "members", header: "Sessions", sortFn: "basic" }),
    ...hyperparameterColumns(summary, true).map((hyper) =>
      column.accessor((row) => valueText(row.hyperparameters[hyper.name]), { id: `h:${hyper.name}`, header: hyper.name }),
    ),
    ...metricFields(summary).map(({ tag, field, highFirst }) =>
      column.accessor((row) => groupStats(row, tag, field)?.mean ?? undefined, {
        id: `m:${tag}:${field}`,
        header: fieldHeader(tag, field, summary.last_n),
        sortFn: "basic",
        sortDescFirst: highFirst,
        sortUndefined: "last",
        cell: (cell) => statsText(groupStats(cell.row.original, tag, field)),
      }),
    ),
  ];
}

/** Which of a mission's experiments to compare; none picked: all. */
function Experiments({ mission, search, onSearch }: { mission: string } & Searched) {
  const status = useDomain("/api/v1/missions/{mission}", { params: { path: { mission } } });
  const chosen = search.experiment ?? [];
  const mine = chosen.filter((name) => name.startsWith(`${mission}/`)).map((name) => name.slice(mission.length + 1));
  const names = [...new Set([...mine, ...(status.data?.experiments ?? []).map((item) => item.name)])];
  return (
    <MultiSelect
      label={`Experiments of ${mission}`}
      placeholder={mine.length ? undefined : "all of them"}
      error={status.error ? `its experiments could not be read: ${status.error.message}` : undefined}
      data={names}
      value={mine}
      onChange={(picked) =>
        onSearch(
          comparisonSearch({
            ...search,
            experiment: [...chosen.filter((name) => !name.startsWith(`${mission}/`)), ...picked.map((name) => `${mission}/${name}`)],
          }),
        )
      }
      searchable
      clearable
      miw={240}
    />
  );
}

function Sources({ search, onSearch }: { search: ComparisonSearch; onSearch: (search: ComparisonSearch) => void }) {
  const missions = usePaged("/api/v1/missions", {});
  // What is picked stays offered, though it is not on the lists' first pages.
  const missionIds = [...new Set([...search.mission, ...missions.items.map((item) => item.mission)])];
  return (
    <Group align="flex-end" wrap="wrap">
      <MultiSelect
        label="Missions"
        placeholder={search.mission.length ? undefined : "pick missions"}
        data={missionIds}
        value={search.mission}
        onChange={(mission) => onSearch(comparisonSearch({ ...search, mission }))}
        searchable
        clearable
        miw={280}
      />
      {/* Runs named in the address can be taken out; experiments are picked without them. */}
      {search.run.length > 0 ? (
        <MultiSelect
          label="Run records"
          data={search.run}
          value={search.run}
          onChange={(run) => onSearch({ ...search, run })}
          clearable
          miw={240}
        />
      ) : (
        search.mission.map((mission) => <Experiments key={mission} mission={mission} search={search} onSearch={onSearch} />)
      )}
      <TagsInput
        label="Metrics"
        description="tag, or tag:min / tag:max for its best"
        placeholder={search.metric.length ? undefined : "every tag"}
        value={search.metric}
        onChange={(metric) => onSearch({ ...search, metric })}
        miw={240}
      />
      <Switch
        label="Seed groups"
        checked={search.seed_groups}
        onChange={(event) => onSearch({ ...search, seed_groups: event.currentTarget.checked })}
        mb={8}
      />
    </Group>
  );
}

type Searched = { search: ComparisonSearch; onSearch: (search: ComparisonSearch) => void };

const COMPARED_PATHS: readonly unknown[] = ["/api/v1/comparisons/summary", "/api/v1/comparisons/curves"];

/** Asks the comparison again (its summary and curves), once a fetch has
 * brought what it reads. */
function useCompareAgain() {
  const client = useQueryClient();
  return useCallback(
    () => void client.invalidateQueries({ predicate: (query) => COMPARED_PATHS.includes(query.queryKey[0]) }),
    [client],
  );
}

/** Fetch a mission's metrics into the repository's copy: every file of its
 * experiments but checkpoints and logs, of running experiments too. */
function FetchMetrics({ mission, label }: { mission: string; label: string }) {
  const compareAgain = useCompareAgain();
  return (
    <OperationAction
      kind="fetch"
      request={{ mission, state: "all", checkpoints: "none", logs: false }}
      label={label}
      variant="light"
      onSucceeded={compareAgain}
    />
  );
}

/** Where each mission is read: a fetched copy says from where and when, and
 * can be fetched again (it is not refreshed by itself). */
function ReadFrom({ summary }: { summary: Summary }) {
  const copies = summary.sources.filter((source) => source.fetched);
  if (copies.length === 0) return null;
  return (
    <Stack gap={4} aria-label="Fetched copies">
      {copies.map((source) => (
        <Group key={source.mission} gap="xs">
          <Text size="sm">
            <Code>{source.mission}</Code> is read from a copy fetched
            {source.host ? ` from ${source.host}` : ""}
            {source.fetched_at ? ` at ${at(source.fetched_at)}` : " by hand"}
          </Text>
          <FetchMetrics mission={source.mission} label={`Fetch ${source.mission} again`} />
        </Group>
      ))}
    </Stack>
  );
}

/** The command that shows the sessions compared in TensorBoard, each under
 * its session id, to copy and run (the bridge serves no TensorBoard: it has
 * no sign-in, so whoever runs it chooses where it listens). */
function TensorBoardCommand({ command }: { command: string | null }) {
  if (!command) return null;
  return (
    <Stack gap={4}>
      <Group gap="xs">
        <Text size="sm" fw={600}>
          In TensorBoard
        </Text>
        <CopyButton value={command}>
          {({ copied, copy }) => (
            <Button size="compact-xs" variant="light" onClick={copy}>
              {copied ? "Copied" : "Copy the command"}
            </Button>
          )}
        </CopyButton>
      </Group>
      <Code block aria-label="The TensorBoard command">
        {command}
      </Code>
    </Stack>
  );
}

/** The missions that ran elsewhere and are not fetched here yet. */
function NotFetched({ missions }: { missions: string[] }) {
  return (
    <Alert color="blue" title="Not fetched yet">
      <Stack gap="xs">
        <Text size="sm">
          These missions ran elsewhere; their metrics are compared from a copy fetched into this repository.
        </Text>
        {missions.map((mission) => (
          <Group key={mission} gap="xs">
            <Code>{mission}</Code>
            <FetchMetrics mission={mission} label={`Fetch ${mission}'s metrics`} />
          </Group>
        ))}
      </Stack>
    </Alert>
  );
}

function Comparison({ summary, search, onSearch }: { summary: Summary } & Searched) {
  const shared = Object.entries(summary.shared);
  return (
    <Stack>
      <ReadFrom summary={summary} />
      {summary.problems.length > 0 && (
        <Alert color="yellow" title="Problems">
          <List size="sm" aria-label="Problems">
            {summary.problems.map((problem) => (
              <List.Item key={problem}>{problem}</List.Item>
            ))}
          </List>
        </Alert>
      )}
      {summary.groups && (
        <>
          <Title order={5}>Seed groups</Title>
          <DataTable rows={summary.groups} columns={groupColumns(summary)} rowKey={(row) => row.name} label="Seed groups" />
        </>
      )}
      <Title order={5}>Sessions</Title>
      <DataTable rows={summary.sessions} columns={sessionColumns(summary)} rowKey={(row) => row.session_id} label="Sessions" />
      <AcrossCheckpointsSection summary={summary} search={search} />
      <CurvesSection summary={summary} search={search} onSearch={onSearch} />
      <TensorBoardCommand command={summary.tensorboard_command} />
      <Accordion variant="contained">
        <Accordion.Item value="shared">
          <Accordion.Control>Shared by every session ({shared.length} keys)</Accordion.Control>
          <Accordion.Panel>
            <List size="xs" aria-label="Shared config" ff="monospace">
              {shared.map(([key, value]) => (
                <List.Item key={key}>
                  {key} = {valueText(value)}
                </List.Item>
              ))}
            </List>
            {summary.unknown_config_sessions.length > 0 && (
              <Text size="xs" c="dimmed" mt="xs">
                not known for {summary.unknown_config_sessions.join(", ")} (no config read)
              </Text>
            )}
          </Accordion.Panel>
        </Accordion.Item>
      </Accordion>
    </Stack>
  );
}

function Summarized({ search, onSearch }: Searched) {
  const summary = useDomain("/api/v1/comparisons/summary", { params: { query: comparisonQuery(search) } }, { refetchInterval: REFRESH_MS });
  const toFetch = missionsToFetch(summary.error, search.mission);
  if (toFetch.length > 0) return <NotFetched missions={toFetch} />;
  return <Loading query={summary}>{(data) => <Comparison summary={data} search={search} onSearch={onSearch} />}</Loading>;
}

export function ComparisonsPage({ search, onSearch }: { search: ComparisonSearch; onSearch: (search: ComparisonSearch) => void }) {
  return (
    <Stack>
      <Title order={3}>Comparisons</Title>
      <Sources search={search} onSearch={onSearch} />
      {hasSources(search) ? (
        <Summarized search={search} onSearch={onSearch} />
      ) : (
        <Text size="sm" c="dimmed">
          Pick missions to compare their sessions.
        </Text>
      )}
    </Stack>
  );
}
