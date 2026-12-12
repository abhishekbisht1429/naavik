/** What a chart of the results page draws (`ResultsCharts`): a quantity
 * through training (a single value, or one entry of a quantity with an
 * axis) as lines, a grid or its numbers; a quantity with an axis per run
 * (entries against training); every run at one point; how far a quantity
 * moved between checkpoints; one value over two settings. Each asks only for
 * itself (`useAnalysis`), only once it is to be drawn, and says when it is
 * still reading. */

import { Badge, Box, Button, Drawer, Group, Select, SegmentedControl, SimpleGrid, Stack, Table, Text, UnstyledButton } from "@mantine/core";
import { IconArrowsLeftRight } from "@tabler/icons-react";
import { type ReactNode, useMemo, useRef, useState } from "react";

import { type AnalysedCheckpoint, type AnalysisQuantity, type AnalysisSetting, type AnalysisValues, useAnalysis } from "../../api/analysis";
import type { ApiError } from "../../api/client";
import type { Across, ValueOverTraining } from "../../api/presentation";
import { AcrossFigure, CellsFigure, HistogramFigure, OverSettingFigure, OverTrainingFigure, ScatterFigure, StripFigure } from "../../ui/figures";
import { settingText, valueText } from "../../ui/format";
import { AnchorLink } from "../../ui/links";
import { inView, type Sizes, useScrolled } from "../../ui/windowed";
import { markOf, toggledMark, type ExperimentRef } from "../sessionData/compare";
import { MarkedBar } from "./Checkpoints";
import type { AxisKind } from "./experimentTree";
import { analysisOfLine, arrangedLines, arrangedRuns, layableSettings, placeText, type ResultsTable, resultsTable, type TableRow, type RunAnalysis, type Shown, stripOf, tableLines } from "./resultsTable";

/** Up to this many runs, each is drawn on its own (a small grid each); past it, one at a time. */
export const EACH_RUN_UP_TO = 12;

/** What every region of the quantity is asked and arranged with: the page's choices. */
export interface Asking {
  /** The selection and analysis file, as every analysis route takes them; `along`: where an analysis is placed
   * along training (its checkpoint's iteration, or its share of training). */
  base: { mission: string[]; seed_groups: boolean; analysis?: string; along: AxisKind };
  /** Everything the analyses measured, and the quantity this chart shows. */
  quantities: AnalysisQuantity[];
  quantity: AnalysisQuantity;
  /** One entry of a quantity with an axis, drawn as a single value (null: the quantity as it is). */
  entry: string | null;
  field: string;
  /** Every training run analysed with each combination of the analysis's own settings, those shown (with a
   * checkpoint picked), and whether a line's settings are of one shown. */
  analyses: RunAnalysis[];
  shown: Shown;
  isShown: (values: Record<string, unknown>) => boolean;
  /** The checkpoints picked: only their analyses are asked for. */
  checkpoints: AnalysedCheckpoint[];
  settings: AnalysisSetting[];
  /** The settings rows and lines are ordered by. */
  order: string[];
  colourBy: string | null;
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

/** The lines of `across` as the page shows them: the runs kept, named and ordered as everywhere on it. */
function useArranged(across: Across | undefined, asking: Asking): Across | undefined {
  const { settings, isShown, order } = asking;
  const x = asking.base.along === "share" ? "share of training" : "training iteration";
  return useMemo(() => across && { ...arrangedLines(across, settings, isShown, order), x }, [across, settings, isShown, order, x]);
}

/** What the value of each analysis `field` is called, of `quantity`. */
export function fieldText(field: string, quantity: AnalysisQuantity): string {
  return field === "mean" ? (quantity.role === "progress" ? "the last" : "mean over the data")
    : field === "min" ? "lowest" : field === "max" ? "highest" : field;
}

/** How a quantity through training is drawn: lines, a grid (lines down, checkpoints across), or its numbers. */
export type ThroughView = "lines" | "grid" | "numbers";

/** A single value, or one entry of a quantity with an axis, through training: as lines or a grid of the
 * runs shown (one colour each, or by `colourBy`), or their numbers (a row per run, a column per
 * checkpoint). Asked only while `enabled`. */
export function ThroughTraining({ asking, view, enabled }: { asking: Asking; view: ThroughView; enabled: boolean }) {
  const { base, quantity, field, entry, running } = asking;
  const [better, setBetter] = useState<Better>(null);
  // A point clicked on the lines: its run analysis and place, its numbers in the side panel.
  const [opened, setOpened] = useState<Opened | null>(null);
  const openPoint = (line: { settings: Record<string, unknown> }, at: number) => {
    const analysis = analysisOfLine(asking.analyses, asking.shown, line.settings);
    if (analysis) setOpened({ key: analysis.key, at });
  };
  const asked = { ...base, quantity: quantity.name, field };
  // A single value is asked through training as such; one entry (and any numbers) as its values.
  const byValues = entry !== null || view === "numbers";
  const through = useAnalysis("/api/v1/presentation/analysis/across-checkpoints", { params: { query: asked } }, { running, checkpoints: asking.checkpoints, enabled: enabled && !byValues });
  const values = useAnalysis("/api/v1/presentation/analysis/values", { params: { query: { ...asked, entry: entry ?? undefined } } },
    { running, checkpoints: asking.checkpoints, enabled: enabled && (byValues || opened !== null) });
  const lines = useArranged(through.data, asking);
  const label = `${quantity.name}${entry !== null ? ` of ${entry}` : ""} through training`;
  const valueName = `${quantity.name}${entry !== null ? ` of ${entry}` : ""} (${fieldText(field, quantity)})`;
  if (view === "numbers") {
    return (
      <Stack gap="xs">
        <Group justify="flex-end"><BetterIs better={better} onBetter={setBetter} /></Group>
        <Answered query={values} what="its values">
          {(data) => <Numbers values={data} asking={asking} better={better} entry={entry ?? undefined} />}
        </Answered>
      </Stack>
    );
  }
  const drawnAs = view;
  const details = values.data && <PointDetails values={values.data} asking={asking} entry={entry ?? undefined} opened={opened} onOpened={setOpened} />;
  if (entry !== null) {
    return (
      <Answered query={values} what={`its values of ${entry}`}>
        {(data) => <>
          <EntryLines values={data} asking={asking} label={label} drawnAs={drawnAs} valueName={valueName} onPoint={openPoint} />
          {details}
        </>}
      </Answered>
    );
  }
  return (
    <Answered query={{ ...through, data: lines }} what="its values through training">
      {(shown) => <>
        <AcrossFigure across={shown} label={label} colourBy={asking.colourBy} drawnAs={drawnAs} valueName={valueName} onPoint={openPoint} />
        {details}
      </>}
    </Answered>
  );
}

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

function EntryLines({ values, asking, label, drawnAs, valueName, onPoint }: {
  values: AnalysisValues; asking: Asking; label: string; drawnAs: "lines" | "grid"; valueName: string;
  onPoint: (line: { settings: Record<string, unknown> }, at: number) => void;
}) {
  const across = useMemo(() => {
    const table = resultsTable(values, { analyses: asking.analyses, shown: asking.shown, settings: asking.settings, order: { settings: asking.order }, better: null, entry: asking.entry });
    return tableLines(table, values);
  }, [values, asking]);
  return <AcrossFigure across={across} label={label} colourBy={asking.colourBy} drawnAs={drawnAs} valueName={valueName} onPoint={onPoint} />;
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

/** How far a quantity moved as the model trained (every entry of it together): each run shown's distance
 * at each checkpoint from the one before, or from its last. Asked only while `enabled`. */
export function HowFarItMoved({ asking, enabled }: { asking: Asking; enabled: boolean }) {
  const { base, quantity, field, running } = asking;
  const [against, setAgainst] = useState<"previous" | "final">("previous");
  const moved = useAnalysis("/api/v1/presentation/analysis/change", { params: { query: { ...base, quantity: quantity.name, field, against } } },
    { running, checkpoints: asking.checkpoints, enabled });
  const lines = useArranged(moved.data, asking);
  return (
    <Stack gap="xs">
      <SegmentedControl size="xs" w="fit-content" aria-label={`How far ${quantity.name} moved: measured`} value={against}
        onChange={(value) => setAgainst(value as "previous" | "final")}
        data={[{ value: "previous", label: "since the checkpoint before" }, { value: "final", label: "from the last checkpoint" }]} />
      <Answered query={{ ...moved, data: lines }} what="how far it moved">
        {(shown) => <AcrossFigure across={shown} label={`how far ${quantity.name} moved`} colourBy={asking.colourBy}
          valueName={`how far ${quantity.name} moved (${fieldText(field, quantity)})`} />}
      </Answered>
    </Stack>
  );
}

/** Where a grid over two settings is laid out: which setting down, which across, the others held at a value
 * (left out: averaged over). */
export interface LaidOut {
  rows: string;
  /** null: over the rows' setting alone. */
  columns: string | null;
  fixed: Record<string, unknown>;
}

/** One value (or one entry) at one place along training over two settings (a cell per pair of their values),
 * or over one (a point per value), of the runs picked; the other settings each held at a value or averaged over. */
export function OverSettings({ asking, enabled, laidOut, onLaidOut }: {
  asking: Asking; enabled: boolean; laidOut: LaidOut; onLaidOut: (next: LaidOut) => void;
}) {
  const { base, quantity, field, entry, running } = asking;
  const layable = useMemo(() => layableSettings(asking.settings), [asking.settings]);
  const [at, setAt] = useState<number | null>(null);
  const { rows, columns, fixed } = laidOut;
  const grid = useAnalysis("/api/v1/presentation/analysis/over-settings", { params: { query: {
    ...base, quantity: quantity.name, field, entry: entry ?? undefined, rows, columns, at: at ?? undefined,
    fixed: Object.keys(fixed).length ? JSON.stringify(fixed) : undefined,
  } } }, { running, checkpoints: asking.checkpoints, enabled });
  const labelOf = (name: string) => layable.find((each) => each.name === name)?.label ?? name;
  const choose = (which: "rows" | "columns", name: string) => {
    const other = which === "rows" ? columns : rows;
    const { [name]: _, ...rest } = fixed;
    onLaidOut(name === other && columns !== null ? { ...laidOut, rows: columns, columns: rows } : { ...laidOut, [which]: name, fixed: rest });
  };
  const valueName = `${quantity.name}${entry !== null ? ` of ${entry}` : ""} (${fieldText(field, quantity)})`;
  const data = layable.map((each) => ({ value: each.name, label: each.label }));
  const others = layable.filter((each) => each.name !== rows && each.name !== columns);
  const along = base.along === "share" ? "share of training" : "iteration";
  return (
    <Stack gap="xs">
      <Group gap="sm" align="end">
        {columns === null
          ? <Select size="xs" label="Over" aria-label="Over" w={170} allowDeselect={false} data={data} value={rows} onChange={(value) => value && choose("rows", value)} />
          : <>
            <Select size="xs" label="Down" aria-label="Down" w={170} allowDeselect={false} data={data} value={rows} onChange={(value) => value && choose("rows", value)} />
            <Select size="xs" label="Across" aria-label="Across" w={170} allowDeselect={false} data={data} value={columns} onChange={(value) => value && choose("columns", value)} />
          </>}
        {grid.data && (
          <Select size="xs" label={`At ${along}`} aria-label={`At ${along}`} w={150} allowDeselect={false}
            data={grid.data.points.map((point) => ({ value: String(point), label: placeText(base.along, point) }))}
            value={String(grid.data.at)} onChange={(value) => value !== null && setAt(Number(value))} />
        )}
        {others.map((each) => {
          const held = each.name in fixed ? each.values.findIndex((value) => settingText(value) === settingText(fixed[each.name])) : -1;
          return (
            <Select key={each.name} size="xs" label={each.label} aria-label={`${each.label}: held at`} w={150} allowDeselect={false}
              data={[{ value: "averaged", label: "averaged over" }, ...each.values.map((value, index) => ({ value: String(index), label: settingText(value) }))]}
              value={held < 0 ? "averaged" : String(held)}
              onChange={(value) => {
                const { [each.name]: _, ...rest } = fixed;
                onLaidOut({ ...laidOut, fixed: value === null || value === "averaged" ? rest : { ...rest, [each.name]: each.values[Number(value)] } });
              }} />
          );
        })}
      </Group>
      <Text size="xs" c="dimmed">each {columns === null ? "point" : "cell"} the mean of the analyses picked there, each counting once</Text>
      <Answered query={grid} what={`its values over the ${columns === null ? "setting" : "two settings"}`}>
        {(shown) => (shown.columns === null
          ? <OverSettingFigure cells={shown.cells} notes={shown.notes} valueName={valueName}
            label={`${quantity.name}${entry !== null ? ` of ${entry}` : ""} over ${labelOf(shown.rows)} at ${placeText(shown.along, shown.at)}`} />
          : <CellsFigure cells={shown.cells} notes={shown.notes}
            label={`${quantity.name}${entry !== null ? ` of ${entry}` : ""} over ${labelOf(shown.rows)} and ${labelOf(shown.columns)} at ${placeText(shown.along, shown.at)}`} />
        )}
      </Answered>
    </Stack>
  );
}

/** What a chart of one value against another lays out: across, up, a third (null: 2-D), what colours the points
 * (a setting's name as the core names it, `PLACE_ALONG_TRAINING`, or null: one colour). */
export interface AgainstAxes {
  x: string;
  y: string;
  z: string | null;
  colourBy: string | null;
}

/** What colours points by their place along training (the core's name for it). */
export const PLACE_ALONG_TRAINING = "place along training";

/** Every single value the analyses measured: a quantity of one value by its name, each entry of one with an axis
 * as `name/entry`. */
export function singleValues(quantities: AnalysisQuantity[]): string[] {
  return quantities.flatMap((each) => (each.axis ? each.entries.map((entry) => `${each.name}/${entry}`) : [each.name]));
}

/** How a value alone is shown: a dot per analysis picked, in its run's row, or counted in bins. */
export type SpreadView = "strip" | "histogram";

/** How many bins a value's histogram has. */
const SPREAD_BINS = 20;

/** A single value (or one entry) of the analyses picked, alone: how its values spread. As a strip (a dot per
 * analysis, a row per run, named and ordered as the page's numbers) or a histogram. Asked only while `enabled`. */
export function Spread({ asking, enabled, view, onView }: {
  asking: Asking; enabled: boolean; view: SpreadView; onView: (next: SpreadView) => void;
}) {
  const { base, quantity, field, entry, running } = asking;
  const asked = { ...base, quantity: quantity.name, field, entry: entry ?? undefined };
  const values = useAnalysis("/api/v1/presentation/analysis/values", { params: { query: asked } },
    { running, checkpoints: asking.checkpoints, enabled: enabled && view === "strip" });
  const counted = useAnalysis("/api/v1/presentation/analysis/histogram", { params: { query: { ...asked, bins: SPREAD_BINS } } },
    { running, checkpoints: asking.checkpoints, enabled: enabled && view === "histogram" });
  const strip = useMemo(() => values.data && stripOf(values.data, {
    analyses: asking.analyses, shown: asking.shown, settings: asking.settings, order: { settings: asking.order }, better: null, entry: entry ?? undefined,
  }), [values.data, asking.analyses, asking.shown, asking.settings, asking.order, entry]);
  const valueName = `${quantity.name}${entry !== null ? ` of ${entry}` : ""} (${fieldText(field, quantity)})`;
  return (
    <Stack gap="xs">
      <SegmentedControl size="xs" w="fit-content" aria-label={`${quantity.name}${entry !== null ? ` · ${entry}` : ""}: spread shown as`} value={view}
        onChange={(next) => onView(next as SpreadView)} data={[{ value: "strip", label: "Strip" }, { value: "histogram", label: "Histogram" }]} />
      {view === "strip"
        ? (
          <Answered query={{ ...values, data: strip }} what="its values">
            {(shown) => (shown.dots.length === 0 ? <Text size="sm" c="dimmed">no run shown was analysed</Text>
              : <StripFigure strip={shown} valueName={valueName} label={`${valueName} of each analysis picked`} />)}
          </Answered>
        )
        : (
          <Answered query={counted} what="its values counted">
            {(shown) => <HistogramFigure histogram={shown.histogram} notes={shown.notes} valueName={valueName}
              label={`${valueName} of the ${shown.analyses} analyses picked, counted`} />}
          </Answered>
        )}
    </Stack>
  );
}

/** One value against another (and a third): a point per run analysed and place along training, a run's points
 * joined in order. */
export function Against({ asking, enabled, axes, onAxes }: {
  asking: Asking; enabled: boolean; axes: AgainstAxes; onAxes: (next: AgainstAxes) => void;
}) {
  const { base, running } = asking;
  const values = useMemo(() => singleValues(asking.quantities), [asking.quantities]);
  const layable = useMemo(() => layableSettings(asking.settings), [asking.settings]);
  const points = useAnalysis("/api/v1/presentation/analysis/against", { params: { query: {
    ...base, x: axes.x, y: axes.y, z: axes.z ?? undefined, colour_by: axes.colourBy ?? undefined,
  } } }, { running, checkpoints: asking.checkpoints, enabled });
  const others = (but: (string | null)[]) => values.filter((each) => !but.includes(each));
  return (
    <Stack gap="xs">
      <Group gap="sm" align="end">
        <Select size="xs" label="Across" aria-label="Across" w={200} searchable allowDeselect={false} data={others([axes.y, axes.z])}
          value={axes.x} onChange={(value) => value && onAxes({ ...axes, x: value })} />
        <Select size="xs" label="Up" aria-label="Up" w={200} searchable allowDeselect={false} data={others([axes.x, axes.z])}
          value={axes.y} onChange={(value) => value && onAxes({ ...axes, y: value })} />
        <Select size="xs" label="A third (3-D)" aria-label="A third" w={200} searchable clearable placeholder="none" data={others([axes.x, axes.y])}
          value={axes.z} onChange={(value) => onAxes({ ...axes, z: value })} />
        <Select size="xs" label="Colour by" aria-label="Colour points by" w={200} allowDeselect={false}
          data={[{ value: "", label: "one colour" }, { value: PLACE_ALONG_TRAINING, label: PLACE_ALONG_TRAINING },
            ...layable.map((each) => ({ value: each.name, label: each.label }))]}
          value={axes.colourBy ?? ""} onChange={(value) => onAxes({ ...axes, colourBy: value ? value : null })} />
      </Group>
      <Text size="xs" c="dimmed">a point per run and place along training picked, a run's points joined in order</Text>
      <Answered query={points} what="the values against each other">
        {(shown) => <ScatterFigure scatter={shown.scatter} notes={shown.notes}
          label={`${shown.y} against ${shown.x}${shown.z ? ` and ${shown.z}` : ""}`} />}
      </Answered>
    </Stack>
  );
}

/** A quantity with an axis as each run shown has it (its entries against training), asked only while `enabled`. */
function useOverTraining(asking: Asking, enabled: boolean) {
  const { base, quantity, field, running, settings, isShown, order } = asking;
  const grids = useAnalysis("/api/v1/presentation/analysis/over-training", { params: { query: { ...base, quantity: quantity.name, field } } }, { running, checkpoints: asking.checkpoints, enabled });
  const arranged = useMemo((): ValueOverTraining | undefined => grids.data && {
    ...grids.data, lines: arrangedRuns(grids.data.lines, settings, isShown, order),
  }, [grids.data, settings, isShown, order]);
  return { ...grids, data: arranged };
}

/** A quantity with an axis per run: each run shown its own grid (its entries down, the checkpoints across) up to
 * `EACH_RUN_UP_TO` runs, past it one run at a time; one colour scale for every run. */
export function EachRun({ asking, enabled }: { asking: Asking; enabled: boolean }) {
  const grids = useOverTraining(asking, enabled);
  const per = asking.quantity.axis ?? "entry";
  return (
    <Answered query={grids} what={`its values per ${per}`}>
      {(shown) => <EachRunGrids overTraining={shown} quantity={asking.quantity.name} per={per} />}
    </Answered>
  );
}

function EachRunGrids({ overTraining, quantity, per }: { overTraining: ValueOverTraining; quantity: string; per: string }) {
  const [run, setRun] = useState<string | null>(null);
  if (overTraining.lines.length === 0) return <Text size="sm" c="dimmed">no run shown was analysed</Text>;
  const index = Math.max(0, overTraining.lines.findIndex((line) => line.name === run));
  const each = overTraining.lines.length <= EACH_RUN_UP_TO;
  return (
    <Stack gap="xs">
      <Group justify="space-between" align="end">
        <Text size="xs" c="dimmed">each {per} down, the iteration of each checkpoint across; one colour scale for every run</Text>
        {!each && (
          <Select size="xs" label="One run" aria-label="One run" searchable w={360} allowDeselect={false}
            data={overTraining.lines.map((line) => line.name)} value={overTraining.lines[index]!.name} onChange={setRun} />
        )}
      </Group>
      {each ? (
        <SimpleGrid cols={{ base: 1, md: Math.min(3, overTraining.lines.length) }}>
          {overTraining.lines.map((line, slot) => (
            <OverTrainingFigure key={line.name} overTraining={overTraining} line={slot} label={`${quantity} of ${line.name}`} />
          ))}
        </SimpleGrid>
      ) : <OverTrainingFigure overTraining={overTraining} line={index} label={`${quantity} of ${overTraining.lines[index]!.name}`} />}
    </Stack>
  );
}

/** A quantity with an axis at one checkpoint: every run shown down, its entries across. */
export function AtOnePoint({ asking, enabled }: { asking: Asking; enabled: boolean }) {
  const grids = useOverTraining(asking, enabled);
  const per = asking.quantity.axis ?? "entry";
  return (
    <Answered query={grids} what={`its values per ${per}`}>
      {(shown) => <AtOnePointGrid overTraining={shown} quantity={asking.quantity.name} per={per} />}
    </Answered>
  );
}

function AtOnePointGrid({ overTraining, quantity, per }: { overTraining: ValueOverTraining; quantity: string; per: string }) {
  const points = useMemo(() => [...new Set(overTraining.lines.flatMap((line) => line.checkpoints))].sort((a, b) => a - b), [overTraining]);
  const [at, setAt] = useState<number | null>(null);
  if (overTraining.lines.length === 0) return <Text size="sm" c="dimmed">no run shown was analysed</Text>;
  const shownAt = at !== null && points.includes(at) ? at : points.at(-1)!;
  const atLabel = overTraining.along === "share" ? "At share of training" : "At iteration";
  return (
    <Stack gap="xs">
      <Group justify="space-between" align="end">
        <Text size="xs" c="dimmed">each run down, each {per} across</Text>
        <Select size="xs" label={atLabel} aria-label={atLabel} w={180} allowDeselect={false}
          data={points.map((point) => ({ value: String(point), label: placeText(overTraining.along, point) }))} value={String(shownAt)}
          onChange={(value) => value !== null && setAt(Number(value))} />
      </Group>
      <OverTrainingFigure overTraining={overTraining} at={shownAt} label={`${quantity} at ${placeText(overTraining.along, shownAt)}`} />
    </Stack>
  );
}
