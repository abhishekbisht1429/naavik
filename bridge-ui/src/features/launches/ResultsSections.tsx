/** What a chart of the results page draws: the chart its picks make (`/presentation/analysis/chart`, of the
 * form the core named, `ChartCheck`), with what it holds at one value or averages over chosen on it; a
 * quantity through training also as its numbers (a row per run, a column per checkpoint), and a point
 * clicked opens its number's side panel. It asks only for itself (`useAnalysis`), only once it is to be
 * drawn, and says when it is still reading. */

import { Badge, Box, Button, Drawer, Group, Select, SegmentedControl, Stack, Table, Text, UnstyledButton } from "@mantine/core";
import { IconArrowsLeftRight } from "@tabler/icons-react";
import { type ReactNode, useMemo, useRef, useState } from "react";

import { type AnalysedCheckpoint, type AnalysisQuantity, type AnalysisSetting, type AnalysisValues, useAnalysis } from "../../api/analysis";
import type { ApiError } from "../../api/client";
import type { ChartCheck } from "../../api/presentation";
import { ChartFigure } from "../../ui/figures";
import { settingText, valueText } from "../../ui/format";
import { AnchorLink } from "../../ui/links";
import { inView, type Sizes, useScrolled } from "../../ui/windowed";
import { markOf, toggledMark, type ExperimentRef } from "../sessionData/compare";
import { type ChartPicks, figureSlots, valuesOf } from "./chartPicks";
import { MarkedBar } from "./Checkpoints";
import type { AxisKind } from "./experimentTree";
import { analysisOfLine, placeText, type ResultsTable, resultsTable, type TableRow, type RunAnalysis, type Shown } from "./resultsTable";

/** What every chart is asked and arranged with: the page's choices and the checkpoints it shows. */
export interface Asking {
  /** The selection and analysis file, as every analysis route takes them; `along`: where an analysis is placed
   * along training (its checkpoint's iteration, or its share of training). */
  base: { mission: string[]; seed_groups: boolean; analysis?: string; along: AxisKind };
  /** Every training run analysed with each combination of the analysis's own settings, and those shown (with a
   * checkpoint picked). */
  analyses: RunAnalysis[];
  shown: Shown;
  /** The checkpoints picked: only their analyses are asked for. */
  checkpoints: AnalysedCheckpoint[];
  settings: AnalysisSetting[];
  /** The settings rows are ordered by. */
  order: string[];
  running: boolean;
}

type Better = "higher" | "lower" | null;

/** A region's answer, or what it is doing instead: reading (said after a second), or why it failed. */
function Answered<Data>({ query, what, children }: {
  query: { data?: Data; error: ApiError | null; slow: boolean; waiting: boolean };
  what: string;
  children: (data: Data) => ReactNode;
}) {
  if (query.error && !query.waiting) return <Text size="sm" c="red">{what} could not be read: {query.error.message}</Text>;
  if (query.data === undefined) return <Text size="sm" c="dimmed">{query.slow ? `Reading ${what}…` : " "}</Text>;
  return (
    <Stack gap={4}>
      {query.slow && <Text size="xs" c="dimmed">Reading the new choice…</Text>}
      {children(query.data)}
    </Stack>
  );
}

/** What the value of each analysis `field` is called, of `quantity`. */
export function fieldText(field: string, quantity: AnalysisQuantity): string {
  return field === "mean" ? (quantity.role === "progress" ? "the last" : "mean over the data")
    : field === "min" ? "lowest" : field === "max" ? "highest" : field;
}

/** How a quantity through training is drawn: lines, a grid (lines down, checkpoints across), or its numbers. */
export type ThroughView = "lines" | "grid" | "numbers";

/** The side panel of the number `opened` (a point clicked on a line): its run analysis's numbers. */
function PointDetails({ values, asking, entry, opened, onOpened }: {
  values: AnalysisValues; asking: Asking; entry?: string; opened: Opened | null; onOpened: (next: Opened | null) => void;
}) {
  const [marked, setMarked] = useState<ExperimentRef[]>([]);
  const table = useMemo(() => resultsTable(values, {
    analyses: asking.analyses, shown: asking.shown, settings: asking.settings, order: { settings: asking.order }, better: null, entry,
  }), [values, asking, entry]);
  return <CellPanel table={table} opened={opened} quantity={values.quantity} field={values.field} marked={marked} onMarked={setMarked} onOpened={onOpened} />;
}

function BetterIs({ better, onBetter }: { better: Better; onBetter: (next: Better) => void }) {
  return (
    <Group gap={6}>
      <Text size="xs">Better is</Text>
      <SegmentedControl size="xs" aria-label="Better is" value={better ?? "neither"} onChange={(value) => onBetter(value === "neither" ? null : value as Better)}
        data={[{ value: "higher", label: "higher" }, { value: "lower", label: "lower" }, { value: "neither", label: "neither" }]} />
    </Group>
  );
}

/** The numbers: a row per run, a column per checkpoint; sorted by settings or by a column's values. */
function Numbers({ values, asking, better, entry }: { values: AnalysisValues; asking: Asking; better: Better; entry?: string }) {
  const [byColumn, setByColumn] = useState<{ checkpoint: number; ascending: boolean } | null>(null);
  const [marked, setMarked] = useState<ExperimentRef[]>([]);
  // The cell open in the side panel: its run analysis and place along training (kept as the rows are sorted).
  const [opened, setOpened] = useState<Opened | null>(null);
  const table = useMemo(() => {
    const first = resultsTable(values, { analyses: asking.analyses, shown: asking.shown, settings: asking.settings, order: { settings: asking.order }, better, entry });
    const column = byColumn === null ? -1 : first.columns.indexOf(byColumn.checkpoint);
    return column < 0 ? first : resultsTable(values, {
      analyses: asking.analyses, shown: asking.shown, settings: asking.settings, order: { column, ascending: byColumn!.ascending }, better, entry,
    });
  }, [values, asking, better, entry, byColumn]);
  if (table.rows.length === 0) return <Text size="sm" c="dimmed">no run shown was analysed</Text>;
  const sortBy = (checkpoint: number) => setByColumn(byColumn?.checkpoint === checkpoint
    ? (byColumn.ascending ? null : { checkpoint, ascending: true }) : { checkpoint, ascending: false });
  return (
    <Stack gap={4}>
      {marked.length > 0 && <MarkedBar marked={marked} onMarked={setMarked} />}
      <NumbersTable table={table} quantity={values.quantity} byColumn={byColumn} onSort={sortBy}
        cellOf={(cell, best, row, column) => (
          <NumberCell cell={cell} best={best} mark={cell.analysis_launch ? markOf(marked, ref(cell)) : null}
            onOpen={() => setOpened({ key: row.analysis.key, at: table.columns[column]! })} />
        )} />
      <Text size="xs" c="dimmed">
        {table.along === "share" ? "the share of training of each checkpoint across" : "the iteration of each checkpoint across"} · "—" not
        analysed there · (2) analysed twice, the newest shown
        {better ? ` · ★ the ${better === "higher" ? "highest" : "lowest"} in its column` : ""} · click a column to sort by it, a number for more of it
      </Text>
      <CellPanel table={table} opened={opened} quantity={values.quantity} field={values.field} marked={marked} onMarked={setMarked}
        onOpened={setOpened} />
    </Stack>
  );
}

type Cell = AnalysisValues["cells"][number];

/** The numbers' rows and columns (px), fixed: only those in view are drawn (230 runs x 80 checkpoints and more). */
const NUMBERS: Sizes = { row: 30, column: 120, leading: 220, firstRows: 40, firstColumns: 10 };
const STICKY = { position: "sticky", left: 0, zIndex: 1, background: "var(--mantine-color-body)" } as const;

/** The table of numbers, drawing only the rows and columns in view; the run column and the header stay. */
function NumbersTable({ table, quantity, byColumn, onSort, cellOf }: {
  table: ResultsTable;
  quantity: string;
  byColumn: { checkpoint: number; ascending: boolean } | null;
  onSort: (checkpoint: number) => void;
  cellOf: (cell: Cell, best: boolean, row: TableRow, column: number) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const at = useScrolled(box);
  const view = inView(at, table.rows.length, table.columns.length, NUMBERS);
  const [firstRow, lastRow] = view.rows;
  const [firstColumn, lastColumn] = view.columns;
  const columns = table.columns.slice(firstColumn, lastColumn);
  const before = firstColumn * NUMBERS.column;
  const after = (table.columns.length - lastColumn) * NUMBERS.column;
  const width = NUMBERS.leading + NUMBERS.column * table.columns.length;
  const span = columns.length + 1 + (before > 0 ? 1 : 0) + (after > 0 ? 1 : 0);
  const gap = (key: string, px: number, head = false) => px > 0 && (head
    ? <Table.Th key={key} p={0} style={{ width: px }} /> : <Table.Td key={key} p={0} style={{ width: px }} />);
  return (
    <Box ref={box} mah={520} style={{ overflow: "auto" }}>
      <Table striped withTableBorder stickyHeader aria-label={`${quantity}: the numbers`} fz="xs" style={{ tableLayout: "fixed", width, minWidth: width }}>
        <colgroup>
          <col style={{ width: NUMBERS.leading }} />
          {before > 0 && <col style={{ width: before }} />}
          {columns.map((checkpoint) => <col key={checkpoint} style={{ width: NUMBERS.column }} />)}
          {after > 0 && <col style={{ width: after }} />}
        </colgroup>
        <Table.Thead>
          <Table.Tr>
            <Table.Th style={STICKY}>run</Table.Th>
            {gap("before", before, true)}
            {columns.map((checkpoint) => (
              <Table.Th key={checkpoint} ta="right">
                <UnstyledButton fz="xs" fw={700} onClick={() => onSort(checkpoint)} title="Sort the runs by their values here"
                  aria-label={`Sort by the values at ${placeText(table.along, checkpoint)}`}>
                  {placeText(table.along, checkpoint)}{byColumn?.checkpoint === checkpoint ? (byColumn.ascending ? " ↑" : " ↓") : ""}
                </UnstyledButton>
              </Table.Th>
            ))}
            {gap("after", after, true)}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {firstRow > 0 && <Table.Tr style={{ height: firstRow * NUMBERS.row }}><Table.Td p={0} colSpan={span} /></Table.Tr>}
          {table.rows.slice(firstRow, lastRow).map((row, offset) => {
            const index = firstRow + offset;
            return (
              <Table.Tr key={row.analysis.key} style={{ height: NUMBERS.row }}>
                <Table.Td ff="monospace" style={{ ...STICKY, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
                  title={`${row.name}\n${row.analysis.run.launch} · ${row.analysis.run.experiment}`}>{row.name}</Table.Td>
                {gap("before", before)}
                {row.cells.slice(firstColumn, lastColumn).map((cell, offsetColumn) => (
                  <Table.Td key={offsetColumn} ta="right" style={{ whiteSpace: "nowrap" }}>
                    {cell === null ? <Text span size="xs" c="dimmed" title="not analysed here">—</Text>
                      : cellOf(cell, table.best[firstColumn + offsetColumn]!.has(index), row, firstColumn + offsetColumn)}
                  </Table.Td>
                ))}
                {gap("after", after)}
              </Table.Tr>
            );
          })}
          {lastRow < table.rows.length && (
            <Table.Tr style={{ height: (table.rows.length - lastRow) * NUMBERS.row }}><Table.Td p={0} colSpan={span} /></Table.Tr>
          )}
        </Table.Tbody>
      </Table>
    </Box>
  );
}

const ref = (cell: Cell): ExperimentRef => ({ mission: cell.analysis_launch!, experiment: cell.analysis_experiment! });

/** A number of the table: a button opening the side panel on it; (n) when analysed more than once; its letter when
 * marked to compare. */
function NumberCell({ cell, best, mark, onOpen }: { cell: Cell; best: boolean; mark: "A" | "B" | null; onOpen: () => void }) {
  const text = `${cell.value === null ? "no value" : valueText(cell.value)}${best ? " ★" : ""}`;
  return (
    <Group gap={4} wrap="nowrap" justify="flex-end">
      <UnstyledButton fz="xs" fw={best ? 700 : undefined} c="var(--mantine-color-anchor)" onClick={onOpen} title="More of this number">
        {text}
      </UnstyledButton>
      {cell.repeats > 1 && <Text span size="xs" c="dimmed" title={`analysed ${cell.repeats} times; the newest is shown`}>({cell.repeats})</Text>}
      {mark && <Badge size="xs" variant="filled" title={`marked as ${mark} to compare its recorded data`}>{mark}</Badge>}
    </Group>
  );
}

/** Which number the side panel is open on: its run analysis (row key) and place along training (column). */
interface Opened {
  key: string;
  at: number;
}

/** The side panel of a number: what it says over its samples, the same run at its other points, its analysis, and
 * marking it to compare its recorded data with another's (A, then B). */
function CellPanel({ table, opened, quantity, field, marked, onMarked, onOpened }: {
  table: ResultsTable; opened: Opened | null; quantity: string; field: string;
  marked: ExperimentRef[]; onMarked: (next: ExperimentRef[]) => void; onOpened: (next: Opened | null) => void;
}) {
  const row = opened && table.rows.find((each) => each.analysis.key === opened.key);
  const column = row && opened ? table.columns.indexOf(opened.at) : -1;
  const cell = row && column >= 0 ? row.cells[column] ?? null : null;
  const place = (at: number) => placeText(table.along, at);
  const said: [string, string][] = cell ? [
    [`${quantity} (${field})`, cell.value === null ? "no value" : valueText(cell.value)],
    ["samples counted", String(cell.samples)],
    ["left out: not finite", String(cell.nonfinite)],
    ["left out: no weight", String(cell.missing_weight)],
    ["mean over its samples", cell.mean === null ? "—" : valueText(cell.mean)],
    ["their sample deviation", cell.deviation === null ? "—" : valueText(cell.deviation)],
    ["lowest, highest", `${cell.low === null ? "—" : valueText(cell.low)}, ${cell.high === null ? "—" : valueText(cell.high)}`],
    ["analysed", cell.repeats > 1 ? `${cell.repeats} times; the newest is shown` : "once"],
  ] : [];
  const mark = cell?.analysis_launch ? markOf(marked, ref(cell)) : null;
  return (
    <Drawer opened={cell !== null} onClose={() => onOpened(null)} position="right" size="md"
      title={row && cell ? `${row.name} at ${place(table.columns[column]!)}` : ""}>
      {row && cell && (
        <Stack gap="md">
          <Table aria-label="Its numbers" fz="sm">
            <Table.Tbody>
              {said.map(([what, value]) => (
                <Table.Tr key={what}><Table.Td c="dimmed">{what}</Table.Td><Table.Td ta="right" ff="monospace">{value}</Table.Td></Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          <Stack gap={4}>
            <Text size="sm" fw={500}>The same run at its other points</Text>
            <Group gap={6} role="group" aria-label="The same run at its other points">
              {row.cells.flatMap((other, index) => (other === null || index === column ? [] : [
                <Button key={index} size="compact-xs" variant="light" onClick={() => onOpened({ key: row.analysis.key, at: table.columns[index]! })}>
                  {place(table.columns[index]!)}: {other.value === null ? "no value" : valueText(other.value)}
                </Button>,
              ]))}
            </Group>
          </Stack>
          {cell.analysis_launch && cell.analysis_experiment && (
            <Stack gap={6}>
              <AnchorLink to="/launches/$launch/experiments/$" params={{ launch: cell.analysis_launch, _splat: cell.analysis_experiment }} size="sm"
                title={`${cell.analysis_launch} · ${cell.analysis_experiment}`}>
                Open its analysis: its logs and recorded data
              </AnchorLink>
              <Button size="xs" variant={mark ? "filled" : "light"} w="fit-content" aria-pressed={mark !== null}
                leftSection={<IconArrowsLeftRight size={14} />} onClick={() => onMarked(toggledMark(marked, ref(cell)))}>
                {mark ? `Marked as ${mark}: unmark` : `Mark as ${marked.length === 0 ? "A" : "B"} to compare its recorded data`}
              </Button>
              {cell.others.length > 0 && (
                <Text size="xs" c="dimmed" title={cell.others.join(", ")}>
                  {cell.others.length} older {cell.others.length === 1 ? "analysis" : "analyses"} of this checkpoint, not shown
                </Text>
              )}
            </Stack>
          )}
        </Stack>
      )}
    </Drawer>
  );
}


/** A spread counted in this many bins. */
export const SPREAD_BINS = 20;

/** What a chart holds at one value, averages over, and counts in bins, chosen on it. */
export interface ChartChoices {
  /** Coordinates held at one value each (left out: as the core holds them, at the last place along training). */
  held: Record<string, unknown>;
  /** Settings averaged over, each analysis counting once (left out: a series each). */
  averaged: string[];
  /** A spread counted in bins (null: a dot per analysis). */
  bins: number | null;
}

/** `choices` with the coordinate `name` a series each (`series`), averaged over (`averaged`) or held at its
 * `at:<index>` value of `values`. */
function treatedAs(choices: ChartChoices, name: string, treatment: string, values: unknown[]): ChartChoices {
  const { [name]: _held, ...held } = choices.held;
  const averaged = choices.averaged.filter((each) => each !== name);
  if (treatment === "averaged") return { ...choices, held, averaged: [...averaged, name] };
  if (treatment.startsWith("at:")) return { ...choices, held: { ...held, [name]: values[Number(treatment.slice(3))] }, averaged };
  return { ...choices, held, averaged };
}

/** The chart `check` says the picks make, drawn: asked only while `enabled`. `view`: a quantity through
 * training as lines, a grid or its numbers. `colourBy`: lines coloured by this setting where their colour is
 * not picked. */
export function PickedChart({ asking, check, picks, choices, onChoices, view, colourBy, label, enabled }: {
  asking: Asking; check: ChartCheck; picks: ChartPicks; choices: ChartChoices; onChoices: (next: Partial<ChartChoices>) => void;
  view: ThroughView; colourBy: string | null; label: string; enabled: boolean;
}) {
  const [better, setBetter] = useState<Better>(null);
  // A point clicked on a line: its run analysis and place, its numbers in the side panel.
  const [opened, setOpened] = useState<Opened | null>(null);
  const values = valuesOf(check);
  const spread = check.form === "spread";
  const body = { measures: check.measures.map(({ name: _name, ...measure }) => measure), keep: check.keep, held: choices.held, averaged: choices.averaged,
    bins: spread ? choices.bins : null };
  const chart = useAnalysis("/api/v1/presentation/analysis/chart", { params: { query: asking.base } },
    { running: asking.running, checkpoints: asking.checkpoints, body, enabled: enabled && view !== "numbers" });
  const numbers = useAnalysis("/api/v1/presentation/analysis/values",
    { params: { query: { ...asking.base, quantity: values?.quantity ?? "", field: values?.field ?? undefined, entry: values?.entry ?? undefined } } },
    { running: asking.running, checkpoints: asking.checkpoints, enabled: enabled && values !== null && (view === "numbers" || opened !== null) });
  const entry = values?.entry ?? undefined;
  if (view === "numbers" && values) {
    return (
      <Stack gap="xs">
        <Group justify="flex-end"><BetterIs better={better} onBetter={setBetter} /></Group>
        <Answered query={numbers} what="its values">
          {(data) => <Numbers values={data} asking={asking} better={better} entry={entry} />}
        </Answered>
      </Stack>
    );
  }
  // A coordinate on no axis is a series each, averaged over (a setting) or held at one value, as chosen here.
  const treated = (chart.data?.coordinates ?? []).filter((each) => each.values.length > 1 && ["series", "averaged", "held"].includes(each.treatment)
    && !(each.of === "place" && each.treatment === "series"));
  const slots = figureSlots(picks);
  const lines = check.form === "lines" || check.form === "categories";
  const shownSlots = lines && !slots.colour && colourBy ? { ...slots, colour: { coordinate: colourBy } } : slots;
  const said = (of: string, value: unknown) => (of === "place" && typeof value === "number" ? placeText(asking.base.along, value) : settingText(value));
  const openPoint = (series: { settings: Record<string, unknown> }, at: number) => {
    const analysis = analysisOfLine(asking.analyses, asking.shown, series.settings);
    if (analysis) setOpened({ key: analysis.key, at });
  };
  return (
    <Stack gap="xs">
      {(treated.length > 0 || spread) && (
        <Group gap="sm" align="flex-end">
          {spread && (
            <SegmentedControl size="xs" aria-label={`${label}: spread shown as`} value={choices.bins === null ? "strip" : "histogram"}
              onChange={(next) => onChoices({ bins: next === "strip" ? null : SPREAD_BINS })}
              data={[{ value: "strip", label: "A dot each" }, { value: "histogram", label: "Histogram" }]} />
          )}
          {treated.map((each) => (
            <Select key={each.name} size="xs" w={200} aria-label={`${each.name} in this chart`} allowDeselect={false}
              leftSection={<Text size="xs" c="dimmed" pl={6} truncate>{each.of === "place" ? "training" : each.name}</Text>} leftSectionWidth={70}
              value={each.treatment === "held" ? `at:${each.values.findIndex((value) => settingText(value) === settingText(each.held))}` : each.treatment}
              data={[
                ...(each.of !== "place" ? [{ value: "series", label: "each its own" }] : []),
                ...(each.of === "setting" ? [{ value: "averaged", label: "averaged over" }] : []),
                ...each.values.map((value, index) => ({ value: `at:${index}`, label: `at ${said(each.of, value)}` })),
              ]}
              onChange={(next) => next !== null && onChoices(treatedAs(choices, each.name, next, each.values))} />
          ))}
        </Group>
      )}
      <Answered query={chart} what="its values">
        {(data) => <ChartFigure chart={data} form={check.form!} slots={shownSlots} label={label}
          drawnAs={values ? (view === "grid" ? "grid" : "lines") : undefined} onPoint={values ? openPoint : undefined} />}
      </Answered>
      {numbers.data && opened && <PointDetails values={numbers.data} asking={asking} entry={entry} opened={opened} onOpened={setOpened} />}
    </Stack>
  );
}
