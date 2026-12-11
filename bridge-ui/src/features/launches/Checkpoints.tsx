/** A launch's checkpoints, read where it ran once they are first shown
 * (`naavik checkpoints`), as a grid (`CheckpointGrid`): a row per training
 * iteration, a column per experiment (with what it varied), grouped by one
 * varied setting when the sweep varies several; picked one by one, or a
 * whole row, column or group at once, where the caller picks. The launch
 * page shows them (`LaunchCheckpoints`); its analysis page picks them. */

import { LONG_LIST_HEIGHT } from "../../ui/DataTable";
import { Box, Button, Checkbox, Code, Group, Loader, Select, Stack, Switch, Table, Text } from "@mantine/core";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { useDomain } from "../../api/hooks";
import { ago } from "../../ui/format";
import type { ExperimentRef } from "../sessionData/compare";
import { ButtonLink } from "../../ui/links";
import { inView, type Sizes, useScrolled } from "../../ui/windowed";
import { plural } from "../missions/describe";
import { Loading } from "../../ui/Loading";
import {
  checkpointGrid,
  type GridColumn,
  groupableSettings,
  keysIn,
  type Listed,
  pickedState,
  pickKey,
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

/** Each row's height and each experiment column's width (px), fixed: only the rows and columns in view are
 * drawn, so a launch of tens of thousands of checkpoints draws as fast as a small one. */
const ROW_HEIGHT = 34;
const COLUMN_WIDTH = 150;
const ITERATION_WIDTH = 170;
const SIZES: Sizes = { row: ROW_HEIGHT, column: COLUMN_WIDTH, leading: ITERATION_WIDTH, firstRows: 40, firstColumns: 12 };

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
  const box = useRef<HTMLDivElement>(null);
  const at = useScrolled(box);
  const view = inView(at, grid.iterations.length, grid.columns.length, SIZES);
  const [firstColumn, lastColumn] = view.columns;
  const [firstRow, lastRow] = view.rows;
  const columns = grid.columns.slice(firstColumn, lastColumn);
  const iterations = grid.iterations.slice(firstRow, lastRow);
  const before = firstColumn * COLUMN_WIDTH;
  const after = (grid.columns.length - lastColumn) * COLUMN_WIDTH;
  const width = ITERATION_WIDTH + COLUMN_WIDTH * grid.columns.length;
  const shownColumns = columns.length + (before > 0 ? 1 : 0) + (after > 0 ? 1 : 0) + 1;
  // The groups over the columns drawn: each its part in view.
  const groupsShown: { group: string; members: GridColumn[] }[] = [];
  let start = 0;
  for (const group of grid.groups) {
    const from = Math.max(firstColumn, start);
    const to = Math.min(lastColumn, (start += group.span));
    if (to > from) groupsShown.push({ group: group.group, members: grid.columns.slice(from, to) });
  }
  const spacer = (key: string, px: number) => px > 0 && <Table.Td key={key} p={0} style={{ width: px }} />;
  const headSpacer = (key: string, px: number) => px > 0 && <Table.Th key={key} p={0} style={{ width: px }} />;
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
      <Text size="xs" c="dimmed">
        {grid.iterations.length} iterations by {grid.columns.length} experiments; scroll to see them all.
      </Text>
      <Box ref={box} mah={LONG_LIST_HEIGHT} h={LONG_LIST_HEIGHT} style={{ overflow: "auto" }}>
        <Table withTableBorder withColumnBorders stickyHeader aria-label="Checkpoints"
          style={{ tableLayout: "fixed", width, minWidth: width }}>
          <colgroup>
            <col style={{ width: ITERATION_WIDTH }} />
            {before > 0 && <col style={{ width: before }} />}
            {columns.map((column) => <col key={column.experiment} style={{ width: COLUMN_WIDTH }} />)}
            {after > 0 && <col style={{ width: after }} />}
          </colgroup>
          <Table.Thead>
            {grid.groups.length > 0 && (
              <Table.Tr>
                <Table.Th style={STICKY} />
                {headSpacer("before", before)}
                {groupsShown.map(({ group, members }) => (
                  <Table.Th key={group} colSpan={members.length}>
                    <Group gap={6} wrap="nowrap">
                      {pick && <PickAll label={`Pick every checkpoint of ${group}`} keys={keysIn(grid.columns.filter((column) => column.group === group), grid.iterations)} {...pick} />}
                      <Text size="xs" fw={600} truncate>{group}</Text>
                    </Group>
                  </Table.Th>
                ))}
                {headSpacer("after", after)}
              </Table.Tr>
            )}
            <Table.Tr>
              <Table.Th style={STICKY}>Iteration</Table.Th>
              {headSpacer("before", before)}
              {columns.map((column) => (
                <Table.Th key={column.experiment}>
                  <Group gap={6} wrap="nowrap" align="flex-start">
                    {pick && <PickAll label={`Pick every checkpoint of ${column.experiment}`} keys={keysIn([column], grid.iterations)} {...pick} />}
                    <Stack gap={0} style={{ minWidth: 0 }}>
                      <Code style={{ overflowWrap: "anywhere" }}>{column.experiment}</Code>
                      {column.settings && <Text size="xs">{column.settings}</Text>}
                      {column.at.size === 0 && column.unknown === 0 && (
                        <Text size="xs" c="dimmed">no complete checkpoint yet</Text>
                      )}
                    </Stack>
                  </Group>
                </Table.Th>
              ))}
              {headSpacer("after", after)}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {firstRow > 0 && <Table.Tr style={{ height: firstRow * ROW_HEIGHT }}><Table.Td p={0} colSpan={shownColumns} /></Table.Tr>}
            {iterations.map((iteration) => (
              <Table.Tr key={iteration} style={{ height: ROW_HEIGHT }}>
                <Table.Th scope="row" style={STICKY}>
                  <Group gap={6} wrap="nowrap">
                    {pick && <PickAll label={`Pick every checkpoint at ${iteration}`} keys={keysIn(grid.columns, [iteration])} {...pick} />}
                    <Text size="sm">{iteration}</Text>
                  </Group>
                </Table.Th>
                {spacer("before", before)}
                {columns.map((column) => {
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
                {spacer("after", after)}
              </Table.Tr>
            ))}
            {lastRow < grid.iterations.length && (
              <Table.Tr style={{ height: (grid.iterations.length - lastRow) * ROW_HEIGHT }}><Table.Td p={0} colSpan={shownColumns} /></Table.Tr>
            )}
            {grid.columns.some((column) => column.unknown > 0) && (
              <Table.Tr>
                <Table.Th scope="row" style={STICKY}>
                  <Text size="sm" c="dimmed">unknown</Text>
                </Table.Th>
                {spacer("before", before)}
                {columns.map((column) => (
                  <Table.Td key={column.experiment}>
                    {column.unknown > 0 && (
                      <Text size="xs" c="dimmed">
                        {column.unknown} without an iteration{pick ? ", not pickable" : ""}
                      </Text>
                    )}
                  </Table.Td>
                ))}
                {spacer("after", after)}
              </Table.Tr>
            )}
          </Table.Tbody>
        </Table>
      </Box>
    </Stack>
  );
}

/** The results marked for comparison, and the way to compare them. */
export function MarkedBar({ marked, onMarked }: { marked: ExperimentRef[]; onMarked: (next: ExperimentRef[]) => void }) {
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

/** The checkpoints, shown; picked and analysed on the launch's analysis page. */
function Listing({ listed }: { listed: Listed }) {
  const total = listed.experiments.reduce((count, item) => count + item.checkpoints.length, 0);
  return (
    <Stack gap="xs">
      <Text size="xs" c="dimmed">
        {total} checkpoint{total === 1 ? "" : "s"}, read {listed.where}
      </Text>
      <CheckpointGrid listed={listed} />
      <Group gap="sm">
        <ButtonLink to="/launches/$launch/analysis" params={{ launch: listed.mission }} size="xs" variant="light">
          Analyse these checkpoints
        </ButtonLink>
        <Text size="xs" c="dimmed">Pick them, see what analysed them and their results on the launch's analysis page.</Text>
      </Group>
    </Stack>
  );
}

/** A launch's checkpoints, read where it ran (or from its fetched copy
 * here), then `children` given them. `shown`: whether they are in view.
 * Listing them reads the host, so it waits until they first are, and keeps
 * what it read after they are hidden; read again only on Refresh. */
export function CheckpointsRead({ mission, shown = true, experiments = null, host = null, children }: {
  mission: string; shown?: boolean;
  /** How many experiments it has and the host it ran on, when known: said while they are listed. */
  experiments?: number | null; host?: string | null;
  children: (listed: Listed) => ReactNode;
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
      {asked && listed.data === undefined && !listed.error && (
        <Group gap="xs" role="status">
          <Loader size="xs" />
          <Text size="sm" c="dimmed">
            Listing the checkpoints{experiments !== null ? ` of ${plural(experiments, "experiment")}` : ""}
            {fetchedCopy ? " from its fetched copy here" : host ? ` on ${host}` : " where it ran"}…
          </Text>
        </Group>
      )}
      {asked && (listed.data !== undefined || listed.error) && <Loading query={listed}>{(data) => children(data)}</Loading>}
    </Stack>
  );
}

/** `shown`: whether they are in view (`CheckpointsRead`). */
export function LaunchCheckpoints({ mission, shown }: { mission: string; shown: boolean }) {
  return (
    <CheckpointsRead mission={mission} shown={shown}>
      {(data) => <Listing listed={data} />}
    </CheckpointsRead>
  );
}
