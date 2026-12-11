/** The results page's view of one quantity: for a single value, it through
 * training, how far it moved, and the numbers (a row per run, a column per
 * checkpoint); for a quantity with an axis (a layer, a head), its entries
 * against training per run, every run at one point, and one entry as lines
 * and numbers. Each region asks only for itself (`useAnalysis`) and says
 * when it is still reading. */

import { ActionIcon, Box, Group, Select, SegmentedControl, SimpleGrid, Stack, Table, Text, Title, UnstyledButton } from "@mantine/core";
import { IconArrowsLeftRight } from "@tabler/icons-react";
import { type ReactNode, useMemo, useRef, useState } from "react";

import { type AnalysedRun, type AnalysisQuantity, type AnalysisSetting, type AnalysisValues, useAnalysis } from "../../api/analysis";
import type { ApiError } from "../../api/client";
import type { Across, ValueOverTraining } from "../../api/presentation";
import { AcrossFigure, OverTrainingFigure, SharedRange } from "../../ui/figures";
import { valueText } from "../../ui/format";
import { AnchorLink } from "../../ui/links";
import { inView, type Sizes, useScrolled } from "../../ui/windowed";
import { markOf, toggledMark, type ExperimentRef } from "../sessionData/compare";
import { MarkedBar } from "./Checkpoints";
import { arrangedLines, arrangedRuns, type ResultsTable, resultsTable, tableLines, type Where } from "./resultsTable";

/** Up to this many runs, each is drawn on its own (a small grid each); past it, one at a time. */
export const EACH_RUN_UP_TO = 12;

/** What every region of the quantity is asked and arranged with: the page's choices. */
export interface Asking {
  /** The selection and analysis file, as every analysis route takes them. */
  base: { mission: string[]; seed_groups: boolean; analysis?: string };
  quantity: AnalysisQuantity;
  field: string;
  runs: AnalysedRun[];
  settings: AnalysisSetting[];
  /** The runs shown, and the analysis's own settings picked. */
  where: Where;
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

function Region({ title, controls, children }: { title: string; controls?: ReactNode; children: ReactNode }) {
  return (
    <Stack gap="xs" aria-label={title} role="region">
      <Group justify="space-between" align="end">
        <Title order={5}>{title}</Title>
        {controls}
      </Group>
      {children}
    </Stack>
  );
}

/** The lines of `across` as the page shows them: the runs kept, named and ordered as everywhere on it. */
function useArranged(across: Across | undefined, asking: Asking): Across | undefined {
  const { settings, where, order } = asking;
  return useMemo(() => across && { ...arrangedLines(across, settings, where, order), x: "training iteration" }, [across, settings, where, order]);
}

/** A single value: through training, how far it moved, the numbers. */
export function SingleValueSections({ asking }: { asking: Asking }) {
  const { base, quantity, field, running } = asking;
  const [against, setAgainst] = useState<"previous" | "final">("previous");
  const [better, setBetter] = useState<Better>(null);
  const asked = { ...base, quantity: quantity.name, field };
  const through = useAnalysis("/api/v1/presentation/analysis/across-checkpoints", { params: { query: asked } }, { running });
  const change = useAnalysis("/api/v1/presentation/analysis/change", { params: { query: { ...asked, against } } }, { running });
  const values = useAnalysis("/api/v1/presentation/analysis/values", { params: { query: asked } }, { running });
  const lines = useArranged(through.data, asking);
  const moved = useArranged(change.data, asking);
  return (
    <Stack gap="lg">
      <SharedRange>
        <Region title="Through training">
          <Answered query={{ ...through, data: lines }} what="its values through training">
            {(shown) => <AcrossFigure across={shown} label={`${quantity.name} through training`} colourBy={asking.colourBy} />}
          </Answered>
        </Region>
        <Region title="How far it moved" controls={(
          <SegmentedControl size="xs" aria-label="Moved since" value={against} onChange={(value) => setAgainst(value as "previous" | "final")}
            data={[{ value: "previous", label: "since the point before" }, { value: "final", label: "from the end of training" }]} />
        )}>
          <Answered query={{ ...change, data: moved }} what="how far it moved">
            {(shown) => <AcrossFigure across={shown} label={`${quantity.name}: how far it moved`} colourBy={asking.colourBy} diverging />}
          </Answered>
        </Region>
      </SharedRange>
      <Region title="The numbers" controls={<BetterIs better={better} onBetter={setBetter} />}>
        <Answered query={values} what="its values">
          {(data) => <Numbers values={data} asking={asking} better={better} />}
        </Answered>
      </Region>
    </Stack>
  );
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
  const table = useMemo(() => {
    const first = resultsTable(values, { runs: asking.runs, settings: asking.settings, where: asking.where, order: { settings: asking.order }, better, entry });
    const column = byColumn === null ? -1 : first.columns.indexOf(byColumn.checkpoint);
    return column < 0 ? first : resultsTable(values, {
      runs: asking.runs, settings: asking.settings, where: asking.where, order: { column, ascending: byColumn!.ascending }, better, entry,
    });
  }, [values, asking, better, entry, byColumn]);
  if (table.rows.length === 0) return <Text size="sm" c="dimmed">no run shown was analysed</Text>;
  const sortBy = (checkpoint: number) => setByColumn(byColumn?.checkpoint === checkpoint
    ? (byColumn.ascending ? null : { checkpoint, ascending: true }) : { checkpoint, ascending: false });
  return (
    <Stack gap={4}>
      {marked.length > 0 && <MarkedBar marked={marked} onMarked={setMarked} />}
      <NumbersTable table={table} quantity={values.quantity} byColumn={byColumn} onSort={sortBy}
        cellOf={(cell, best) => (
          <NumberCell cell={cell} best={best} mark={cell.analysis_launch ? markOf(marked, ref(cell)) : null}
            onMark={cell.analysis_launch ? () => setMarked(toggledMark(marked, ref(cell))) : undefined} />
        )} />
      <Text size="xs" c="dimmed">
        the iteration of each checkpoint across · "—" not analysed there · (2) analysed twice, the newest shown
        {better ? ` · ★ the ${better === "higher" ? "highest" : "lowest"} in its column` : ""} · click a column to sort by it
      </Text>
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
  cellOf: (cell: Cell, best: boolean) => ReactNode;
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
                  aria-label={`Sort by the values at ${valueText(checkpoint)}`}>
                  {valueText(checkpoint)}{byColumn?.checkpoint === checkpoint ? (byColumn.ascending ? " ↑" : " ↓") : ""}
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
              <Table.Tr key={`${row.run.launch} ${row.run.experiment}`} style={{ height: NUMBERS.row }}>
                <Table.Td ff="monospace" style={{ ...STICKY, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
                  title={`${row.name}\n${row.run.launch} · ${row.run.experiment}`}>{row.name}</Table.Td>
                {gap("before", before)}
                {row.cells.slice(firstColumn, lastColumn).map((cell, offsetColumn) => (
                  <Table.Td key={offsetColumn} ta="right" style={{ whiteSpace: "nowrap" }}>
                    {cell === null ? <Text span size="xs" c="dimmed" title="not analysed here">—</Text>
                      : cellOf(cell, table.best[firstColumn + offsetColumn]!.has(index))}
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

function NumberCell({ cell, best, mark, onMark }: { cell: Cell; best: boolean; mark: "A" | "B" | null; onMark?: () => void }) {
  const text = `${cell.value === null ? "no value" : valueText(cell.value)}${best ? " ★" : ""}`;
  return (
    <Group gap={4} wrap="nowrap" justify="flex-end">
      {cell.analysis_launch && cell.analysis_experiment ? (
        <AnchorLink to="/launches/$launch/experiments/$" params={{ launch: cell.analysis_launch, _splat: cell.analysis_experiment }} size="xs"
          fw={best ? 700 : undefined} title={`its analysis: ${cell.analysis_launch} · ${cell.analysis_experiment}`}>{text}</AnchorLink>
      ) : <Text span size="xs" fw={best ? 700 : undefined}>{text}</Text>}
      {cell.repeats > 1 && <Text span size="xs" c="dimmed" title={`analysed ${cell.repeats} times; the newest is shown`}>({cell.repeats})</Text>}
      {onMark && (
        <ActionIcon size="xs" variant={mark ? "filled" : "subtle"} aria-pressed={!!mark} onClick={onMark}
          aria-label={`Compare the recorded data of ${ref(cell).mission} · ${ref(cell).experiment}`}
          title={mark ? `Marked as ${mark}: click to unmark` : "Mark to compare its recorded data"}>
          {mark ? <Text size="xs" fw={700} c="inherit">{mark}</Text> : <IconArrowsLeftRight size={12} />}
        </ActionIcon>
      )}
    </Group>
  );
}

/** A quantity with an axis: its entries against training (per run), every run at one point, one entry as
 * lines and numbers. */
export function AxisSections({ asking }: { asking: Asking }) {
  const { base, quantity, field, running } = asking;
  const asked = { ...base, quantity: quantity.name, field };
  const grids = useAnalysis("/api/v1/presentation/analysis/over-training", { params: { query: asked } }, { running });
  const { settings, where, order } = asking;
  const arranged = useMemo((): ValueOverTraining | undefined => grids.data && {
    ...grids.data, lines: arrangedRuns(grids.data.lines, settings, where, order),
  }, [grids.data, settings, where, order]);
  const per = quantity.axis ?? "entry";
  return (
    <Stack gap="lg">
      <Answered query={{ ...grids, data: arranged }} what={`its values per ${per}`}>
        {(shown) => <AxisGrids overTraining={shown} quantity={quantity.name} per={per} />}
      </Answered>
      <OneEntry asking={asking} per={per} />
    </Stack>
  );
}

function AxisGrids({ overTraining, quantity, per }: { overTraining: ValueOverTraining; quantity: string; per: string }) {
  const [run, setRun] = useState<string | null>(null);
  const points = useMemo(() => [...new Set(overTraining.lines.flatMap((line) => line.checkpoints))].sort((a, b) => a - b), [overTraining]);
  const [at, setAt] = useState<number | null>(null);
  if (overTraining.lines.length === 0) return <Text size="sm" c="dimmed">no run shown was analysed</Text>;
  const shownAt = at !== null && points.includes(at) ? at : points.at(-1)!;
  const index = Math.max(0, overTraining.lines.findIndex((line) => line.name === run));
  const each = overTraining.lines.length <= EACH_RUN_UP_TO;
  return (
    <Stack gap="lg">
      <Region title={each ? "Each run through training" : "One run through training"} controls={!each && (
        <Select size="xs" label="One run" aria-label="One run" searchable w={360} allowDeselect={false}
          data={overTraining.lines.map((line) => line.name)} value={overTraining.lines[index]!.name} onChange={setRun} />
      )}>
        <Text size="xs" c="dimmed">each {per} down, the iteration of each checkpoint across; one colour scale for every run</Text>
        {each ? (
          <SimpleGrid cols={{ base: 1, md: Math.min(3, overTraining.lines.length) }}>
            {overTraining.lines.map((line, slot) => (
              <OverTrainingFigure key={line.name} overTraining={overTraining} line={slot} label={`${quantity} of ${line.name}`} />
            ))}
          </SimpleGrid>
        ) : <OverTrainingFigure overTraining={overTraining} line={index} label={`${quantity} of ${overTraining.lines[index]!.name}`} />}
      </Region>
      <Region title="All runs at one point" controls={(
        <Select size="xs" label="At iteration" aria-label="At iteration" w={160} allowDeselect={false}
          data={points.map((point) => ({ value: String(point), label: valueText(point) }))} value={String(shownAt)}
          onChange={(value) => value !== null && setAt(Number(value))} />
      )}>
        <Text size="xs" c="dimmed">each run down, each {per} across</Text>
        <OverTrainingFigure overTraining={overTraining} at={shownAt} label={`${quantity} at ${valueText(shownAt)}`} />
      </Region>
    </Stack>
  );
}

/** One entry of a quantity with an axis as lines through training and as numbers, asked once picked. */
function OneEntry({ asking, per }: { asking: Asking; per: string }) {
  const { base, quantity, field, running } = asking;
  const [entry, setEntry] = useState<string | null>(null);
  const [better, setBetter] = useState<Better>(null);
  const values = useAnalysis("/api/v1/presentation/analysis/values",
    { params: { query: { ...base, quantity: quantity.name, field, entry: entry ?? undefined } } }, { running, enabled: entry !== null });
  const table = useMemo(() => values.data && entry !== null
    ? resultsTable(values.data, { runs: asking.runs, settings: asking.settings, where: asking.where, order: { settings: asking.order }, better: null, entry })
    : null, [values.data, asking, entry]);
  return (
    <Region title={`One ${per} as lines and numbers`} controls={(
      <Select size="xs" label={`Show one ${per}`} aria-label={`Show one ${per}`} placeholder="pick one" searchable w={240}
        data={quantity.entries} value={entry} onChange={setEntry} />
    )}>
      {entry === null ? <Text size="sm" c="dimmed">pick one {per} to see it through training and its numbers</Text> : (
        <Answered query={values} what={`its values of ${entry}`}>
          {(data) => (
            <Stack gap="lg">
              {table && <AcrossFigure across={tableLines(table, data)} label={`${quantity.name} of ${entry} through training`} colourBy={asking.colourBy} />}
              <Group justify="flex-end"><BetterIs better={better} onBetter={setBetter} /></Group>
              <Numbers values={data} asking={asking} better={better} entry={entry} />
            </Stack>
          )}
        </Answered>
      )}
    </Region>
  );
}
