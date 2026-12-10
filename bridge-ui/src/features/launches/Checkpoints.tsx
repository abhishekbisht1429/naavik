/** A mission's checkpoints, read where it ran once they are first shown
 * (`naavik checkpoints`), as a grid: a row per training iteration, a column per
 * experiment (with what it varied), grouped by one varied setting when the
 * sweep varies several. Checkpoints are picked one by one, or a whole row,
 * column or group at once, or by a rule (every multiple of n, a range, the
 * newest few: `PickByRule`), and **Analyse picked** opens the sweep builder
 * on a new analysis mission over them, with the analysis session file
 * chosen here (only analysis session files are offered). The missions
 * analysing it so far put their results in the grid (`AnalysisResults`). */

import { Button, Checkbox, Code, Group, Select, Stack, Switch, Table, Text } from "@mantine/core";
import { type ReactNode, useEffect, useMemo, useState } from "react";

import { useDomain } from "../../api/hooks";
import { ago } from "../../ui/format";
import { ButtonLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { markOf, toggledMark, type ExperimentRef } from "../sessionData/compare";
import { AnalyseCheckpoints } from "./AnalyseCheckpoints";
import { AnalysisResults, ResultValue } from "./AnalysisResults";
import { PickByRule, useRuleMatches } from "./PickByRule";
import type { CheckpointRule } from "../missions/draft";
import {
  checkpointGrid,
  type GridColumn,
  groupableSettings,
  keysIn,
  latestOf,
  latestOfEach,
  type Listed,
  pickedState,
  pickKey,
  picksOf,
  toggled,
} from "./checkpointGrid";

/** A checkbox picking every checkpoint in `keys` (none: disabled). */
function PickAll({ label, keys, picked, onPicked }: { label: string; keys: string[]; picked: Set<string>; onPicked: (next: Set<string>) => void }) {
  const state = pickedState(picked, keys);
  return (
    <Checkbox
      size="xs"
      aria-label={label}
      disabled={keys.length === 0}
      checked={state === "all"}
      indeterminate={state === "some"}
      onChange={() => onPicked(toggled(picked, keys))}
    />
  );
}

const STICKY = { position: "sticky", left: 0, zIndex: 1, background: "var(--mantine-color-body)" } as const;

function cellTitle(column: GridColumn, iteration: number): string {
  const checkpoint = column.at.get(iteration)!;
  const total = checkpoint.total_iterations !== null ? ` of ${checkpoint.total_iterations}` : "";
  const written = checkpoint.created_at ? `, written ${ago(checkpoint.created_at)}` : "";
  return `${column.experiment} at ${iteration}${total}${written}\n${checkpoint.path}`;
}

/** Picking checkpoints: those picked (by pick key) and how to change them. */
export interface Picking {
  picked: Set<string>;
  onPicked: (next: Set<string>) => void;
}

/** A launch's checkpoints as a grid (a row per iteration, a column per
 * experiment, grouped by a varied setting when chosen). `pick`: checkboxes
 * picking checkpoints (none: shown only); `rows`: iterations given a row
 * though no checkpoint is listed there (analysed ones since removed);
 * `cell`: more in a checkpoint's cell, by its pick key; `highlighted`:
 * checkpoints whose cells stand out. */
export function CheckpointGrid({ listed, pick, rows, cell, highlighted }: {
  listed: Listed;
  pick?: Picking;
  rows?: number[];
  cell?: (key: string) => ReactNode;
  highlighted?: Set<string>;
}) {
  const settings = useMemo(() => groupableSettings(listed), [listed]);
  const [groupBy, setGroupBy] = useState<string | null>(null);
  const grouping = groupBy !== null && settings.includes(groupBy) ? groupBy : null;
  const grid = useMemo(() => checkpointGrid(listed, grouping, rows), [listed, grouping, rows]);
  let start = 0;
  return (
    <Stack gap="xs">
      {settings.length > 1 && (
        <Select
          size="xs"
          label="Group columns by"
          placeholder="no grouping"
          data={settings}
          value={grouping}
          onChange={setGroupBy}
          clearable
          w={320}
        />
      )}
      <Table.ScrollContainer minWidth={160 + 150 * grid.columns.length} type="native">
        <Table withTableBorder withColumnBorders aria-label="Checkpoints">
          <Table.Thead>
            {grid.groups.length > 0 && (
              <Table.Tr>
                <Table.Th style={STICKY} />
                {grid.groups.map((group) => {
                  const members = grid.columns.slice(start, (start += group.span));
                  return (
                    <Table.Th key={group.group} colSpan={group.span}>
                      <Group gap={6} wrap="nowrap">
                        {pick && <PickAll label={`Pick every checkpoint of ${group.group}`} keys={keysIn(members, grid.iterations)} {...pick} />}
                        <Text size="xs" fw={600}>{group.group}</Text>
                      </Group>
                    </Table.Th>
                  );
                })}
              </Table.Tr>
            )}
            <Table.Tr>
              <Table.Th style={STICKY}>Iteration</Table.Th>
              {grid.columns.map((column) => (
                <Table.Th key={column.experiment}>
                  <Group gap={6} wrap="nowrap" align="flex-start">
                    {pick && <PickAll label={`Pick every checkpoint of ${column.experiment}`} keys={keysIn([column], grid.iterations)} {...pick} />}
                    <Stack gap={0}>
                      <Code>{column.experiment}</Code>
                      {column.settings && <Text size="xs">{column.settings}</Text>}
                      {column.at.size === 0 && column.unknown === 0 && (
                        <Text size="xs" c="dimmed">no complete checkpoint yet</Text>
                      )}
                    </Stack>
                  </Group>
                </Table.Th>
              ))}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {grid.iterations.map((iteration) => (
              <Table.Tr key={iteration}>
                <Table.Th scope="row" style={STICKY}>
                  <Group gap={6} wrap="nowrap">
                    {pick && <PickAll label={`Pick every checkpoint at ${iteration}`} keys={keysIn(grid.columns, [iteration])} {...pick} />}
                    <Text size="sm">{iteration}</Text>
                  </Group>
                </Table.Th>
                {grid.columns.map((column) => {
                  const key = pickKey(column.experiment, iteration);
                  const more = cell?.(key);
                  const listedHere = column.at.has(iteration);
                  const lit = highlighted?.has(key) ?? false;
                  return (
                    <Table.Td key={column.experiment} data-highlighted={lit || undefined}
                      bg={lit ? "var(--mantine-primary-color-light)" : undefined}>
                      <Group gap={6} wrap="nowrap">
                        {listedHere && pick && (
                          <Checkbox
                            size="xs"
                            aria-label={`Pick ${column.experiment} at ${iteration}`}
                            title={cellTitle(column, iteration)}
                            checked={pick.picked.has(key)}
                            onChange={() => pick.onPicked(toggled(pick.picked, [key]))}
                          />
                        )}
                        {listedHere && !pick && !more && (
                          <Text size="xs" title={cellTitle(column, iteration)} aria-label={`${column.experiment} at ${iteration}`}>✓</Text>
                        )}
                        {more}
                        {!listedHere && !more && <Text size="xs" c="dimmed">-</Text>}
                      </Group>
                    </Table.Td>
                  );
                })}
              </Table.Tr>
            ))}
            {grid.columns.some((column) => column.unknown > 0) && (
              <Table.Tr>
                <Table.Th scope="row" style={STICKY}>
                  <Text size="sm" c="dimmed">unknown</Text>
                </Table.Th>
                {grid.columns.map((column) => (
                  <Table.Td key={column.experiment}>
                    {column.unknown > 0 && (
                      <Text size="xs" c="dimmed">
                        {column.unknown} without an iteration{pick ? ", not pickable" : ""}
                      </Text>
                    )}
                  </Table.Td>
                ))}
              </Table.Tr>
            )}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
    </Stack>
  );
}

/** The results marked for comparison, and the way to compare them. */
function MarkedBar({ marked, onMarked }: { marked: ExperimentRef[]; onMarked: (next: ExperimentRef[]) => void }) {
  const [a, b] = marked;
  return (
    <Group gap="sm" role="group" aria-label="Marked to compare">
      {marked.map((ref, index) => (
        <Text key={`${ref.mission}/${ref.experiment}`} size="xs" ff="monospace">
          <b>{"AB"[index]}</b> {ref.mission} · {ref.experiment}
        </Text>
      ))}
      {a && b ? (
        <ButtonLink to="/data-comparison" search={{ a, b }} size="compact-xs" variant="light">
          Compare their recorded data
        </ButtonLink>
      ) : (
        <Text size="xs" c="dimmed">mark another result to compare with</Text>
      )}
      <Button size="compact-xs" variant="subtle" onClick={() => onMarked([])}>Clear</Button>
    </Group>
  );
}

function Listing({ listed, host, analyseExperiment }: { listed: Listed; host: string | null; analyseExperiment?: string }) {
  const [picked, setPicked] = useState<Set<string>>(() => (analyseExperiment ? latestOf(listed, analyseExperiment) : new Set()));
  const [marked, setMarked] = useState<ExperimentRef[]>([]);
  const [ruleShown, setRuleShown] = useState(false);
  const [rule, setRule] = useState<CheckpointRule>({});
  const [ruleExperiments, setRuleExperiments] = useState<string[]>([]);
  const picks = useMemo(() => picksOf(picked), [picked]);
  const matched = useRuleMatches(listed, rule, ruleExperiments);
  const total = listed.experiments.reduce((count, item) => count + item.checkpoints.length, 0);
  return (
    <Stack gap="xs">
      <Text size="xs" c="dimmed">
        {total} checkpoint{total === 1 ? "" : "s"}, read {listed.where}
      </Text>
      {analyseExperiment && latestOf(listed, analyseExperiment).size === 0 && (
        <Text size="xs" c="yellow.8">{analyseExperiment} has no complete checkpoint listed here.</Text>
      )}
      <AnalysisResults mission={listed.mission}>
        {(results) => (
          <Stack gap="xs">
            {marked.length > 0 && <MarkedBar marked={marked} onMarked={setMarked} />}
            <CheckpointGrid listed={listed} pick={{ picked, onPicked: setPicked }} rows={results?.iterations}
              cell={(key) => {
                const result = results?.cells.get(key);
                return result && (
                  <ResultValue cell={result} mark={markOf(marked, result.result)}
                    onMark={() => setMarked(toggledMark(marked, { mission: result.result.mission, experiment: result.result.experiment }))} />
                );
              }} />
          </Stack>
        )}
      </AnalysisResults>
      {ruleShown && (
        <PickByRule listed={listed} rule={rule} experiments={ruleExperiments} matched={matched} onRule={setRule}
          onExperiments={setRuleExperiments} onPick={setPicked} />
      )}
      <Group align="end">
        <Button size="xs" variant="light" onClick={() => setPicked(latestOfEach(listed))}>
          Pick the latest of each
        </Button>
        <Button size="xs" variant="light" aria-expanded={ruleShown} onClick={() => setRuleShown((shown) => !shown)}>
          Pick by rule
        </Button>
        <Button size="xs" variant="subtle" onClick={() => setPicked(new Set())} disabled={picked.size === 0}>
          Clear picks
        </Button>
        <AnalyseCheckpoints mission={listed.mission} picks={picks} host={host} offerWhenItEnds
          matching={ruleShown && matched.problem === null
            ? { rule, experiments: ruleExperiments, count: matched.matches.size } : undefined} />
      </Group>
    </Stack>
  );
}

/** A launch's checkpoints, read where it ran (or from its fetched copy
 * here), then `children` given them. `shown`: whether they are in view.
 * Listing them reads the host, so it waits until they first are, and keeps
 * what it read after they are hidden; read again only on Refresh. */
export function CheckpointsRead({ mission, shown = true, children }: {
  mission: string; shown?: boolean; children: (listed: Listed) => ReactNode;
}) {
  const [asked, setAsked] = useState(shown);
  useEffect(() => {
    if (shown) setAsked(true);
  }, [shown]);
  const [fetchedCopy, setFetchedCopy] = useState(false);
  const listed = useDomain(
    "/api/v1/missions/{mission}/checkpoints",
    { params: { path: { mission }, query: { fetched_copy: fetchedCopy } } },
    // Read again only on Refresh: not as the section is opened again, nor as the window is focused.
    { enabled: asked, refetchOnMount: false, refetchOnWindowFocus: false },
  );
  return (
    <Stack gap="xs">
      <Group>
        <Button size="xs" variant="light" onClick={() => void listed.refetch()} loading={listed.isFetching} disabled={!asked}>
          Refresh
        </Button>
        <Switch
          size="xs"
          label="from its fetched copy here"
          checked={fetchedCopy}
          onChange={(event) => setFetchedCopy(event.currentTarget.checked)}
        />
      </Group>
      {asked && <Loading query={listed}>{(data) => children(data)}</Loading>}
    </Stack>
  );
}

/** `host`: the hosts file's host the mission was launched with, for the
 * analysis to run on first. `shown`: whether they are in view
 * (`CheckpointsRead`). `analyseExperiment`: that experiment's newest
 * checkpoint picked. */
export function LaunchCheckpoints({ mission, host, shown, analyseExperiment }: {
  mission: string; host: string | null; shown: boolean; analyseExperiment?: string;
}) {
  return (
    <CheckpointsRead mission={mission} shown={shown}>
      {(data) => <Listing listed={data} host={host} analyseExperiment={analyseExperiment} />}
    </CheckpointsRead>
  );
}
