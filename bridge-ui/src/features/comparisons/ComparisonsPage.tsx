/** Experiments compared: the launches, experiments, graph tags and runs
 * picked (kept in the address), looked at through one lens at a time (kept
 * there too). Outcomes: their sessions as `summarize` compares them, a
 * table of seed groups and one of the sessions (the hyperparameters that
 * differ, then each metric), their curves, the config they share, and the
 * problems the bridge found. The other lenses are of launches' experiments
 * (`targetsOf`): what their configs differ in, what their runs recorded of
 * the code and the machine, and what they cost. A mission that ran
 * elsewhere is read from its fetched copy: the page offers to fetch its
 * metrics (the Fetch operation, without checkpoints or logs), and to fetch
 * them again. */

import { Accordion, Alert, Button, Code, CopyButton, Group, List, MultiSelect, SegmentedControl, Stack, Switch, TagsInput, Text, Title } from "@mantine/core";
import { type RefObject, useMemo, useRef } from "react";

import { useDomain, usePaged } from "../../api/hooks";
import { DataTable, columnsOf } from "../../ui/DataTable";
import { at, valueText } from "../../ui/format";
import { Loading } from "../../ui/Loading";
import { REFRESH_MS } from "../launches/LaunchesPage";
import { InMission } from "./overview/InMission";
import { AcrossCheckpointsSection } from "./AcrossCheckpointsSection";
import { ConfigLens } from "./ConfigLens";
import { CurvesSection } from "./CurvesSection";
import { FetchMetrics, NotFetched } from "./FetchMetrics";
import { ExperimentsOverview } from "./overview/MissionOverview";
import { RecordsLens } from "./RecordsLens";
import { type ComparisonSearch, comparisonQuery, comparisonSearch, hasSources, type Lens, LENSES, missionsToFetch, targetsOf } from "./search";
import { pickedSides, wholeSides, withWhole } from "./sides";
import {
  type GroupRow,
  type SessionRow,
  type Summary,
  fieldHeader,
  groupCell,
  groupStats,
  hyperparameterColumns,
  sessionValue,
  statsText,
} from "./tables";
import { AnchorLink } from "../../ui/links";
import { launchPage } from "../home/pages";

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
      column.accessor((row) => groupCell(row, hyper.name), { id: `h:${hyper.name}`, header: hyper.name }),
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
    <Stack gap={4}>
      <MultiSelect
        label={`Experiments of ${mission}`}
        placeholder={mine.length ? undefined : "all of them"}
        error={status.error ? `Could not read experiments: ${status.error.message}` : undefined}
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
      {/* Up to the mission it is a launch of: its overview, on the first run picked of it. */}
      <InMission launch={mission} experiment={mine[0]} />
    </Stack>
  );
}

/** The checkout's graph tags: the experiments each selects are compared, of whatever launches. Where the address
 * says the sides outright, the tags among them: one picked here is a side more, one taken out is a side less. */
function Tags({ search, onSearch }: Searched) {
  const tags = useDomain("/api/v1/tags", {}, { refetchOnWindowFocus: false });
  const picked = search.sides ? wholeSides(search.sides, "tag") : search.tag ?? [];
  const names = [...new Set([...picked, ...(tags.data?.items ?? []).map((tag) => tag.name)])];
  if (!names.length) return null;
  return (
    <MultiSelect
      label="Tags"
      placeholder={picked.length ? undefined : "the experiments a tag selects"}
      data={names}
      value={picked}
      onChange={(tag) => onSearch(comparisonSearch(search.sides ? { ...search, sides: withWhole(search.sides, "tag", tag) } : { ...search, tag }))}
      searchable
      clearable
      miw={220}
    />
  );
}

function Sources({ search, onSearch, launchesRef }: Searched & {
  /** The launches' picker, for what brings the reader to it ("Compare this analysis with…"). */
  launchesRef: RefObject<HTMLInputElement | null>;
}) {
  const missions = usePaged("/api/v1/missions", {});
  // Where the address says the sides outright, the whole launches among them: one picked here is a side more.
  const launches = search.sides ? wholeSides(search.sides, "launch") : search.mission;
  // What is picked stays offered, though it is not on the lists' first pages.
  const missionIds = [...new Set([...launches, ...missions.items.map((item) => item.mission)])];
  return (
    <Group align="flex-end" wrap="wrap">
      {search.run.length === 0 && <Tags search={search} onSearch={onSearch} />}
      <MultiSelect
        ref={launchesRef}
        label="Launches"
        placeholder={launches.length ? undefined : "pick launches"}
        data={missionIds}
        value={launches}
        onChange={(mission) => onSearch(comparisonSearch(search.sides ? { ...search, sides: withWhole(search.sides, "launch", mission) } : { ...search, mission }))}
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
      {/* How the outcomes are read: of that lens alone. */}
      {lensOf(search) === "outcomes" && (
        <>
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
        </>
      )}
    </Group>
  );
}

type Searched = { search: ComparisonSearch; onSearch: (search: ComparisonSearch) => void };
/** Brings the reader to the page's pickers, to pick more to compare. */
type PickingMore = { onPickMore: () => void };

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
            <AnchorLink {...launchPage(source.mission)} ff="monospace" size="sm">{source.mission}</AnchorLink> is read from a copy fetched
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
  return (
    <Loading query={summary}>
      {(data) => (
        <Stack>
          {/* Launches a tag reaches whose runs are not here: what is here is compared, the rest offered. */}
          {(data.not_here ?? []).length > 0 && <NotFetched missions={data.not_here ?? []} />}
          <Comparison summary={data} search={search} onSearch={onSearch} />
        </Stack>
      )}
    </Loading>
  );
}

const LENS_NAMES: Record<Lens, string> = {
  outcomes: "Outcomes", overview: "Overview", config: "Config", code: "Code & environment", cost: "Cost",
};

/** The lenses offered: every one of launches' experiments; of recorded runs alone, their outcomes. */
function lensesOf(search: ComparisonSearch): Lens[] {
  return targetsOf(search).length && !search.run.length ? [...LENSES] : [LENSES[0]];
}

/** The experiments picked as a mission's launches are overviewed: their configurations on the ring or as a tree,
 * each scored, the best and the way to it, what each setting does. Two or more sides (those the address says
 * outright; else each launch, each tag; a side split: each of its configurations) are compared on that ring: each
 * side in its colour, read against the baseline. The baseline and the sides split are kept in the address; a side
 * said outright is taken out of it there. */
function OverviewLens({ search, onSearch, onPickMore }: Searched & PickingMore) {
  const named = JSON.stringify(targetsOf(search));
  const of = useMemo(() => ({ targets: JSON.parse(named) as string[] }), [named]);
  const said = search.sides;
  const sides = {
    sides: pickedSides(search), baseline: search.baseline, split: search.split ?? [],
    onChange: (change: { baseline?: string; split?: string[] }) => onSearch(comparisonSearch({ ...search, ...change })),
    onPickMore,
    ...(said ? { onRemove: (name: string) => onSearch(comparisonSearch({ ...search, sides: said.filter((side) => side.name !== name) })) } : {}),
  };
  return <ExperimentsOverview of={of} name="compared" sidesAsked={sides} />;
}

/** The lens looked at: the one the address names when it is offered, else the outcomes. */
function lensOf(search: ComparisonSearch): Lens {
  return search.lens && lensesOf(search).includes(search.lens) ? search.lens : LENSES[0];
}

function Lenses({ search, onSearch, onPickMore }: Searched & PickingMore) {
  const offered = lensesOf(search);
  const lens = lensOf(search);
  const targets = targetsOf(search);
  return (
    <Stack>
      {offered.length > 1 && (
        <SegmentedControl
          aria-label="What is looked at"
          data={offered.map((value) => ({ value, label: LENS_NAMES[value] }))}
          value={lens}
          onChange={(value) => onSearch(comparisonSearch({ ...search, lens: value }))}
          style={{ alignSelf: "flex-start" }}
        />
      )}
      {lens === "overview" ? <OverviewLens search={search} onSearch={onSearch} onPickMore={onPickMore} />
        : lens === "config" ? <ConfigLens targets={targets} />
        : lens === "code" || lens === "cost" ? <RecordsLens targets={targets} lens={lens} />
          : <Summarized search={search} onSearch={onSearch} />}
    </Stack>
  );
}

export function ComparisonsPage({ search, onSearch }: { search: ComparisonSearch; onSearch: (search: ComparisonSearch) => void }) {
  const launchesRef = useRef<HTMLInputElement>(null);
  // To the launches' picker, opened: where one more is picked to compare.
  const pickMore = () => {
    launchesRef.current?.scrollIntoView?.({ block: "center" });
    launchesRef.current?.focus();
  };
  return (
    <Stack>
      <Title order={3}>Comparisons</Title>
      <Sources search={search} onSearch={onSearch} launchesRef={launchesRef} />
      {hasSources(search) ? (
        <Lenses search={search} onSearch={onSearch} onPickMore={pickMore} />
      ) : (
        <Text size="sm" c="dimmed">
          Pick missions to compare their sessions.
        </Text>
      )}
    </Stack>
  );
}
