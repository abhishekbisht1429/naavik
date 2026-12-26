/** What an analysis launch's page leads with (a launch whose every experiment analyses a checkpoint: the core's
 * `kind`): the line saying what it analysed, with which session file and where; what it analysed as a table (a
 * training run a row, a checkpoint a column, each cell the launch's experiment there: its state, its page); and what
 * it recorded, its results drawn in place as its results page draws them (`LaunchResults`). */

import { Group, Stack, Table, Text, Title } from "@mantine/core";
import { Fragment } from "react";

import type { Model } from "../../api/models";
import { ago } from "../../ui/format";
import { AnchorLink, ButtonLink } from "../../ui/links";
import { StateBadge, stateLabel, stateTone } from "../../ui/StateBadge";
import { TitledSection } from "../../ui/TitledSection";
import { launchPage, runPage } from "../home/pages";
import { plural } from "../missions/describe";
import { SessionLink } from "../missions/JobTree";
import { analysedCounts, analysedTables, type AnalysedTable } from "./analysedGrid";
import { LaunchResults } from "./AnalysisResultsPage";
import { attemptCount } from "./attempts";

type Status = Model<"MissionStatus">;
type Experiment = Model<"ExperimentState">;

/** What `analysed` holds of a status (one from before it said so has none). */
const analysedOf = (data: Status) => data.analysed ?? {};

/** The results page of the analysis launch `launch`'s analyses of the training launch `source`. */
function resultsOf(launch: Model<"Mission">, source: string) {
  return {
    to: "/launches/$launch/analysis/results" as const, params: { launch: source },
    search: { file: launch.one_session_file ?? "", launches: [launch.mission] },
  };
}

/** Under the title: each launch analysed (its page), how many of its runs and checkpoints, the analysis session
 * file, where it ran and when. */
export function AnalysedLine({ data }: { data: Status }) {
  const launch = data.mission;
  const sources = launch.source_missions ?? [];
  const { runs, iterations } = analysedCounts(analysedOf(data));
  return (
    <Text size="sm" c="dimmed" aria-label="What it analysed, with what, where">
      {sources.length > 0 && "analysed "}
      {sources.map((source, index) => (
        <Fragment key={source}>
          {index > 0 && ", "}
          <AnchorLink {...launchPage(source)} size="sm" ff="monospace" aria-label={`Analysed launch ${source}`}>{source}</AnchorLink>
        </Fragment>
      ))}
      {sources.length > 0 && " · "}
      {runs > 0 && `${plural(runs, "run")}${iterations > 0 ? ` × ${plural(iterations, "checkpoint")}` : ""} · `}
      {launch.one_session_file && <>with <SessionLink path={launch.one_session_file} /> · </>}
      on <b>{data.host.name}</b> ({data.host.transport}) · launched {ago(launch.created)} · {plural(attemptCount(launch), "attempt")}
      {launch.description ? ` · ${launch.description}` : ""}
    </Text>
  );
}

/** The results pages of an analysis launch, as buttons: one of each launch it analysed. */
export function ResultsLinks({ launch }: { launch: Model<"Mission"> }) {
  const sources = launch.source_missions ?? [];
  return sources.map((source) => (
    <ButtonLink key={source} {...resultsOf(launch, source)} size="xs" variant="filled">
      {sources.length === 1 ? "Results" : `Results of ${source}`}
    </ButtonLink>
  ));
}

/** One of the launch's experiments where it is placed: its state as a badge that opens its page; one that failed
 * also says where its log is. `named`: its name is said beside it (it is not alone there). */
function ExperimentAt({ mission, name, row, named }: { mission: string; name: string; row: Experiment | undefined; named: boolean }) {
  const state = row?.state ?? "no status";
  const failed = stateTone(state) === "red";
  return (
    <Group gap={6} wrap="nowrap">
      <AnchorLink {...runPage(mission, name)} underline="never" aria-label={`${name}: ${stateLabel(state)}`}
        title={row ? (row.waiting ?? row.detail) || name : name}>
        <StateBadge state={state} />
      </AnchorLink>
      {named && <Text size="xs" ff="monospace" c="dimmed">{name}</Text>}
      {failed && <AnchorLink {...runPage(mission, name)} size="xs" aria-label={`The log of ${name}`}>→ its log</AnchorLink>}
    </Group>
  );
}

/** One analysed training launch's table. */
function AnalysedGrid({ mission, table, rows }: { mission: string; table: AnalysedTable; rows: ReadonlyMap<string, Experiment> }) {
  return (
    <Table.ScrollContainer minWidth={200 + 130 * table.iterations.length}>
      <Table aria-label={`What it analysed of ${table.source}`} w="auto" verticalSpacing={4} horizontalSpacing="md" withRowBorders={false}>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>training run</Table.Th>
            {table.iterations.map((iteration) => (
              <Table.Th key={String(iteration)} title={iteration === null ? "Its checkpoint is chosen when the analysis starts" : `iteration ${iteration}`}>
                {iteration ?? "when it starts"}
              </Table.Th>
            ))}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {table.runs.map((run) => (
            <Table.Tr key={run}>
              <Table.Th scope="row" fw={400}>
                <AnchorLink {...runPage(table.source, run)} size="sm" ff="monospace" aria-label={`Training run ${run}`}>{run}</AnchorLink>
              </Table.Th>
              {table.iterations.map((iteration) => {
                const names = table.at(run, iteration);
                const failed = names.some((name) => stateTone(rows.get(name)?.state ?? "") === "red");
                return (
                  <Table.Td key={String(iteration)} data-failed={failed || undefined}
                    bg={failed ? "var(--mantine-color-red-light)" : undefined}>
                    {names.length === 0 ? <Text size="sm" c="dimmed" title="Not analysed by this launch">—</Text> : (
                      <Stack gap={4}>
                        {names.map((name) => <ExperimentAt key={name} mission={mission} name={name} row={rows.get(name)} named={names.length > 1} />)}
                      </Stack>
                    )}
                  </Table.Td>
                );
              })}
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

/** "What it analysed": a table per training launch analysed, and under them every experiment of the launch that
 * names no checkpoint, so each of its experiments is on the page. */
export function WhatItAnalysed({ data }: { data: Status }) {
  const mission = data.mission.mission;
  const analysed = analysedOf(data);
  const tables = analysedTables(analysed, data.mission.source_missions ?? []);
  const rows = new Map(data.experiments.map((row) => [row.name, row]));
  const others = data.experiments.filter((row) => !(row.name in analysed));
  return (
    <TitledSection title="What it analysed">
      {tables.map((table) => (
        <Stack key={table.source} gap={4}>
          {tables.length > 1 && (
            <Text size="sm">of <AnchorLink {...launchPage(table.source)} size="sm" ff="monospace">{table.source}</AnchorLink></Text>
          )}
          <AnalysedGrid mission={mission} table={table} rows={rows} />
        </Stack>
      ))}
      {others.length > 0 && (
        <Stack gap={4}>
          <Text size="sm" c="dimmed">
            {tables.length > 0 ? "Its other experiments, whose checkpoint is not known:" : "Its experiments, whose checkpoints are not known:"}
          </Text>
          <Stack component="ul" role="list" aria-label="Experiments whose checkpoint is not known" gap={4} m={0} p={0} style={{ listStyle: "none" }}>
            {others.map((row) => (
              <Group key={row.name} component="li" gap="xs">
                <AnchorLink {...runPage(mission, row.name)} size="sm" ff="monospace">{row.name}</AnchorLink>
                <StateBadge state={row.state} />
              </Group>
            ))}
          </Stack>
        </Stack>
      )}
      {tables.length === 0 && others.length === 0 && <Text size="sm" c="dimmed">Its experiments are not known yet.</Text>}
    </TitledSection>
  );
}

/** "What it recorded": the results of the launch's analyses of each training launch, in place, and the way to
 * their page. */
export function WhatItRecorded({ launch }: { launch: Model<"Mission"> }) {
  const sources = launch.source_missions ?? [];
  const open = (source: string) => (
    <ButtonLink {...resultsOf(launch, source)} size="compact-sm" variant="light"
      aria-label={sources.length === 1 ? undefined : `Open results of ${source}`}>
      Open results
    </ButtonLink>
  );
  const one = sources.length === 1 ? sources[0]! : null;
  return (
    <TitledSection title="What it recorded" aside={one !== null && open(one)}>
      <Text size="sm" c="dimmed">Each outcome along training, of the checkpoints it analysed.</Text>
      {sources.length === 0 && (
        <Text size="sm">Its receipt does not name the launch it analysed, so its results cannot be drawn here: its run details compare its sessions.</Text>
      )}
      {sources.map((source) => (
        <Stack key={source} gap="xs">
          {one === null && (
            <Group gap="sm" justify="space-between" align="baseline">
              <Title order={5} ff="monospace" style={{ overflowWrap: "anywhere" }}>{source}</Title>
              {open(source)}
            </Group>
          )}
          <LaunchResults launch={source} file={launch.one_session_file ?? ""} analysis={launch.mission} />
        </Stack>
      ))}
    </TitledSection>
  );
}
