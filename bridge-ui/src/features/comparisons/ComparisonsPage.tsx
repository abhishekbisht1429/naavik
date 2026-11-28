/** Sessions compared, as `summarize` compares them: the missions and runs
 * picked (kept in the address), a table of seed groups and one of the
 * sessions (the hyperparameters that differ, then each metric), the config
 * they share, and the problems the bridge found. */

import { Accordion, Alert, Code, Group, List, MultiSelect, Stack, Switch, TagsInput, Text, Title } from "@mantine/core";

import { useDomain, usePaged } from "../../api/hooks";
import { DataTable, columnsOf } from "../../ui/DataTable";
import { valueText } from "../../ui/format";
import { Loading } from "../../ui/Loading";
import { REFRESH_MS } from "../missions/MissionsPage";
import { CurvesSection } from "./CurvesSection";
import { type ComparisonSearch, comparisonQuery, hasSources } from "./search";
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

function Sources({ search, onSearch }: { search: ComparisonSearch; onSearch: (search: ComparisonSearch) => void }) {
  const missions = usePaged("/api/v1/missions", {});
  const runs = usePaged("/api/v1/runs", {});
  // What is picked stays offered, though it is not on the lists' first pages.
  const missionIds = [...new Set([...search.mission, ...missions.items.map((item) => item.mission)])];
  const runIds = [...new Set([...search.run, ...runs.items.map((item) => item.run_id)])];
  return (
    <Group align="flex-end" wrap="wrap">
      <MultiSelect
        label="Missions"
        placeholder={search.mission.length ? undefined : "pick missions"}
        data={missionIds}
        value={search.mission}
        onChange={(mission) => onSearch({ ...search, mission })}
        searchable
        clearable
        miw={280}
      />
      <MultiSelect
        label="Runs"
        placeholder={search.run.length ? undefined : "pick runs"}
        data={runIds}
        value={search.run}
        onChange={(run) => onSearch({ ...search, run })}
        searchable
        clearable
        miw={240}
      />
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

function Comparison({ summary, search, onSearch }: { summary: Summary } & Searched) {
  const shared = Object.entries(summary.shared);
  return (
    <Stack>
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
      <CurvesSection summary={summary} search={search} onSearch={onSearch} />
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
          Pick missions or runs to compare their sessions.
        </Text>
      )}
    </Stack>
  );
}
