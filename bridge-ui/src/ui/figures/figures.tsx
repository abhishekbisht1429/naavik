/** The figures of presentations: each takes a presentation as the bridge
 * gives it and draws it. A page gives the presentation and a label, and
 * knows nothing of how it is drawn. */

import { SegmentedControl, Select, Stack, Table, Text } from "@mantine/core";
import { Button } from "@mantine/core";
import { useCallback, useMemo, useState } from "react";

import { valueText } from "../format";
import type { Across, AnalysisChart, Curves, RecordedValue, ValueCells, ValueOverTraining } from "../../api/presentation";
import { withDetail } from "./data";
import { Figure3D, GridFigure, ImageFigure, SceneFigure, useFigureTheme } from "./Figure";
import { FigureSettings } from "./FigureSettings";
import { useFigurePreferences } from "./preferences";
import type { ShownRange } from "./range";
import {
  acrossColumns, acrossGridScene, acrossScene, curvesScene, overTrainingAtScene, overTrainingLineScene, THIN_PAST,
} from "./scenes";
import { drawnAsPoints, gridScene, histogramScene, histogramsScene, linesScene, overSettingScene, scatterScene, scattersComparedScene, type Strip,
  stripScene } from "./scenes";
import { acrossOfChart, cellsOfChart, type ChartSlot, type ChartSlots, scatterOfChart, slotLabels, slotName, stripOfChart } from "./chart";

/** Curves: a line per session and a band per seed group over iterations.
 * `detail`: the same curves of the range zoomed into, drawn in place of
 * the reduced ones there; `onShown` says the range the reader looks at.
 * `live`: the sessions still run, so the latest can be followed. A long or
 * live curve has a range row; every curves figure has "Figure settings". */
export function CurvesFigure({ curves, detail = null, label, live = false, onShown }: {
  curves: Curves;
  detail?: Curves | null;
  label: string;
  live?: boolean;
  onShown?: (shown: ShownRange | null) => void;
}) {
  const theme = useFigureTheme();
  const [{ runningOpensOn }] = useFigurePreferences();
  const scene = useCallback((logY: boolean) => curvesScene(withDetail(curves, detail), { theme, logY }), [curves, detail, theme]);
  const ranged = useMemo(() => ({ live, opensOn: runningOpensOn, unit: "iterations" }), [live, runningOpensOn]);
  return <SceneFigure label={label} scene={scene} notes={curves.notes} logScale onShown={onShown}
    ranged={live || curves.bucket_width > 1 ? ranged : undefined} firstControls={<FigureSettings />} />;
}

/** A grid is offered from this many lines and this many x values. */
const GRID_FROM = 3;

/** One value per session against a setting (or a point of training) the sessions differ in: as lines, or
 * (from 3 lines and 3 x values; opened so past 12 lines) as a grid of its lines down and its x values across,
 * flat or as a surface. `colourBy`: lines coloured by their value of that setting. `diverging`: the values
 * are a change, a grid coloured either side of zero. */
/** How `lines` lines open when not chosen: a grid past so many that lines would be a thicket. */
export function opensAsGrid(lines: number): boolean {
  return lines > THIN_PAST;
}

/** `drawnAs`: lines or a grid as its page chooses (its own switch then not shown); left out, the figure
 * offers the switch from a few lines over a few points, and opens by how many lines there are. */
export function AcrossFigure({ across, label, colourBy = null, diverging = false, drawnAs: asked, valueName = "", xLabels = null, onPoint }: {
  across: Across; label: string; colourBy?: string | null; diverging?: boolean; drawnAs?: "lines" | "grid";
  /** Its x values are places among these, each named so (a coordinate only told apart); null: numbers. */
  xLabels?: string[] | null;
  /** What the value axis is named (none by default). */
  valueName?: string;
  /** Called with a point of a line the reader clicks: the line, and where along x it is. */
  onPoint?: (line: Across["lines"][number], x: number) => void;
}) {
  const theme = useFigureTheme();
  const [picked, setPicked] = useState<"lines" | "grid" | null>(null);
  const offered = asked === undefined && across.lines.length >= GRID_FROM && acrossColumns(across).length >= GRID_FROM;
  const drawnAs = asked ?? (offered ? picked ?? (opensAsGrid(across.lines.length) ? "grid" : "lines") : "lines");
  const lines = useCallback((logY: boolean) => acrossScene(across, { theme, logY }, colourBy, valueName, xLabels), [across, theme, colourBy, valueName, xLabels]);
  const grid = useCallback(() => acrossGridScene(across, { theme }, diverging), [across, theme, diverging]);
  const banded = across.lines.some((each) => each.points.some((point) => point.sessions > 1));
  const choice = offered && (
    <SegmentedControl size="xs" aria-label={`${label}: lines or grid`} value={drawnAs} onChange={(value) => setPicked(value as "lines" | "grid")}
      data={[{ value: "lines", label: "Lines" }, { value: "grid", label: "Grid" }]} />
  );
  // Keyed: each drawing starts with its own axes and zoom.
  return drawnAs === "grid"
    ? <GridFigure key="grid" label={label} scene={grid} firstControls={choice}
        notes={[...across.notes, ...(banded ? ["a cell of seeds averaged is their mean (the lines show their spread)"] : [])]} />
    : <SceneFigure key="lines" label={label} scene={lines} notes={across.notes} logScale firstControls={choice}
        onPoint={onPoint && ((part, index) => {
          const line = across.lines.find((each) => `line:${each.name}` === part);
          const point = line?.points[index];
          if (line && point) onPoint(line, point.x);
        })} />;
}

/** A quantity with an axis (`ValueOverTraining`) as a grid on the presentation's one colour range, so
 * grids compare: `line` (its index), its entries down and the checkpoints across; or `at` a checkpoint,
 * every line down and the entries across. Flat or as a surface. */
export function OverTrainingFigure({ overTraining, label, line, at }: {
  overTraining: ValueOverTraining; label: string; line?: number; at?: number;
}) {
  const theme = useFigureTheme();
  const scene = useCallback(() => (at !== undefined ? overTrainingAtScene(overTraining, at, { theme })
    : overTrainingLineScene(overTraining, line ?? 0, { theme })), [overTraining, line, at, theme]);
  if (overTraining.low === null || overTraining.high === null) {
    return <Text size="sm" c="dimmed" role="figure" aria-label={label}>no analysis has a value of it</Text>;
  }
  return <GridFigure label={label} scene={scene} notes={overTraining.notes} height={Math.min(560, 160 + 18 * rowsOf(overTraining, at))} />;
}

/** A grid of values (`ValueCells`: a presentation over two settings), its rows and columns named by its axes. */
export function CellsFigure({ cells, label, notes = [] }: { cells: ValueCells; label: string; notes?: string[] }) {
  const theme = useFigureTheme();
  const scene = useCallback(() => gridScene(cells, { theme }), [cells, theme]);
  return <GridFigure label={label} scene={scene} notes={notes} height={Math.min(560, 160 + 18 * cells.rows)} />;
}

function rowsOf(overTraining: ValueOverTraining, at: number | undefined): number {
  return at !== undefined ? overTraining.lines.length : overTraining.entries.length;
}

function Rows({ label, columns, rows, total }: { label: string; columns: string[]; rows: unknown[][]; total: number }) {
  return (
    <Stack gap={4}>
      <Table.ScrollContainer minWidth={0} maxHeight={480}>
        <Table striped withTableBorder aria-label={label} ff="monospace" fz="xs">
          <Table.Thead><Table.Tr><Table.Th>row</Table.Th>{columns.map((name) => <Table.Th key={name}>{name}</Table.Th>)}</Table.Tr></Table.Thead>
          <Table.Tbody>
            {rows.map((row, index) => (
              <Table.Tr key={index}><Table.Td>{index}</Table.Td>
                {row.map((cell, column) => <Table.Td key={column}>{typeof cell === "string" ? cell : valueText(cell as number | null)}</Table.Td>)}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {total > rows.length && <Text size="xs" c="dimmed">the first {rows.length} of {total} rows</Text>}
    </Stack>
  );
}

/** Values in rows, a dot each (`Strip`), the value across named `valueName`. */
export function StripFigure({ strip, label, valueName, notes = [] }: { strip: Strip; label: string; valueName: string; notes?: string[] }) {
  const theme = useFigureTheme();
  const scene = useCallback(() => stripScene(strip, { theme }, valueName), [strip, theme, valueName]);
  return <SceneFigure label={label} scene={scene} notes={notes} height={Math.min(560, 120 + 22 * strip.rows.length)} />;
}

/** Counts in equal bins of values named `valueName`. */
export function HistogramFigure({ histogram, label, valueName, notes = [] }: {
  histogram: NonNullable<RecordedValue["histogram"]>; label: string; valueName: string; notes?: string[];
}) {
  const theme = useFigureTheme();
  const scene = useCallback(() => histogramScene(histogram, { theme }, valueName), [histogram, theme, valueName]);
  return <SceneFigure label={label} scene={scene} notes={notes} height={300} />;
}

/** One value over a setting: a grid of one column, a row per value of the setting (`cells`), drawn across. */
export function OverSettingFigure({ cells, label, valueName, notes = [] }: { cells: ValueCells; label: string; valueName: string; notes?: string[] }) {
  const theme = useFigureTheme();
  const names = useMemo(() => cells.row_labels ?? cells.values.map((_, index) => String(index)), [cells]);
  const scene = useCallback((logY: boolean) => overSettingScene(names, cells.values, cells.row_axis, valueName, { theme, logY }),
    [names, cells, theme, valueName]);
  return <SceneFigure label={label} scene={scene} notes={notes} height={300} />;
}

type Scatter = NonNullable<RecordedValue["scatter"]>;

/** Recorded points: 2-D drawn flat, 3-D in a box; "Join in order" draws each colour's points as a path.
 * `compared`: B's points, drawn with these (A's) in one figure. */
export function ScatterFigure({ scatter, compared, label, notes = [] }: { scatter: Scatter; compared?: Scatter; label: string; notes?: string[] }) {
  const theme = useFigureTheme();
  // Points on paths (an analysed run's places along training) open joined.
  const [joined, setJoined] = useState(scatter.paths != null);
  const scene = useCallback((logY: boolean) => (compared ? scattersComparedScene(scatter, compared, { theme, logY }, joined)
    : scatterScene(scatter, { theme, logY }, joined)), [scatter, compared, theme, joined]);
  const join = (
    <Button size="compact-xs" variant={joined ? "light" : "subtle"} color="gray" aria-pressed={joined} onClick={() => setJoined(!joined)}>
      {scatter.paths ? "Join each run's points" : "Join in order"}
    </Button>
  );
  const said = [...notes, ...(scatter.colour_by ? [`coloured by ${scatter.colour_by}`] : [])];
  if (scatter.z !== null) return <Figure3D label={label} scene={scene(false)} notes={said} firstControls={join} />;
  return <SceneFigure label={label} scene={scene} notes={said} height={360} firstControls={join} />;
}

/** A recorded tensor or table as its view draws it. `diverging`: its
 * values are a difference, coloured by sign either side of zero. */
export function ValueFigure({ value, label, diverging = false }: { value: RecordedValue; label: string; diverging?: boolean }) {
  const theme = useFigureTheme();
  const { lines, cells, histogram } = value;
  const scene = useCallback((logY: boolean) => {
    if (cells) return gridScene(cells, { theme }, diverging);
    if (histogram) return histogramScene(histogram, { theme });
    return linesScene(lines, value.kind === "table" ? "" : "index", { theme, logY });
  }, [lines, cells, histogram, value.kind, theme, diverging]);
  const named = `${label} as ${value.view === "image" ? "an image" : value.view === "table" ? "a table" : `a ${value.view}`}`;
  if (value.table) return <Rows label={named} columns={value.table.columns} rows={value.table.rows} total={value.table.total_rows} />;
  if (value.image) {
    return <ImageFigure label={named} image={value.image} notes={[...value.notes,
      `${value.image.width} × ${value.image.height}; ${valueText(value.image.low)} is black, ${valueText(value.image.high)} white`]} />;
  }
  if (histogram && histogram.counts.length === 0) return <Text size="sm" c="dimmed" role="figure" aria-label={named}>no finite value to count</Text>;
  const notes = [...value.notes,
    ...(histogram && histogram.nonfinite > 0 ? [`${histogram.nonfinite} values not finite or outside the range left out`] : []),
    ...(lines.length > 0 && drawnAsPoints(lines) ? ["x is not in order: drawn as points"] : [])];
  // One figure per view: another view starts with its own axes, scales and zoom.
  if (cells) return <GridFigure key={value.view} label={named} scene={scene} notes={notes} />;
  if (value.scatter) return <ScatterFigure key={value.view} scatter={value.scatter} label={named} notes={notes} />;
  return <SceneFigure key={value.view} label={named} scene={scene} notes={notes} height={cells ? 420 : 300} logScale={lines.length > 0} />;
}

/** Up to this many series of a grid are drawn each on its own; past it, one at a time. */
export const GRIDS_UP_TO = 12;

/** A chart of the analyses' values (`analysis_chart`) drawn as the core named its form (`check_chart`), with
 * what each slot holds (`slots`): lines (across: a line per series with its spread, offered as a grid too;
 * up: paths), points against each other or a 3-D path, a grid or surface per series, or a spread (a strip of
 * dots, or a histogram when counted in bins). `onPoint`: a point of a line clicked, its series and where
 * along the coordinate across it is. */
export function ChartFigure({ chart, form, slots, label, drawnAs, onPoint }: {
  chart: AnalysisChart; form: string; slots: ChartSlots; label: string;
  /** Lines: as lines or as a grid, the page's choice (left out: the figure's own). */
  drawnAs?: "lines" | "grid";
  onPoint?: (series: { name: string; settings: Record<string, unknown> }, at: number) => void;
}) {
  const theme = useFigureTheme();
  const [shownGrid, setShownGrid] = useState(0);
  const histograms = useCallback(() => histogramsScene(chart.series.flatMap((each) => (each.histogram ? [{ name: each.name, histogram: each.histogram }] : [])),
    { theme }, chart.measures[0]?.name ?? "value"), [chart, theme]);
  const measureIn = (slot: ChartSlot | undefined): number | null => (slot && "measure" in slot ? slot.measure : null);
  const coordinateIn = (slot: ChartSlot | undefined): string | null => (slot && "coordinate" in slot ? slot.coordinate : null);
  const notes = chart.notes;
  if (chart.series.length === 0) return <Text size="sm" c="dimmed" role="figure" aria-label={label}>no analysis has a value of it</Text>;
  if (chart.bins !== null) return <SceneFigure label={label} scene={histograms} notes={notes} height={300} />;
  if (form === "spread") {
    const measure = measureIn(slots.x) ?? measureIn(slots.y) ?? 0;
    return <StripFigure strip={stripOfChart(chart, measure)} label={label} valueName={chart.measures[measure]?.name ?? ""} notes={notes} />;
  }
  if (form === "lines" || form === "categories") {
    const across = coordinateIn(slots.x);
    const measure = measureIn(slots.y);
    const colour = slots.colour;
    if (across !== null && measure !== null && (!colour || "coordinate" in colour)) {
      return <AcrossFigure across={acrossOfChart(chart, across, measure)} label={label} colourBy={coordinateIn(colour)} drawnAs={drawnAs}
        valueName={slotName(chart, { measure })} xLabels={slotLabels(chart, { coordinate: across })}
        onPoint={onPoint && ((line, x) => onPoint(line, x))} />;
    }
  }
  if (form === "grid" || form === "surface") {
    const x = coordinateIn(slots.x)!;
    const y = coordinateIn(slots.y)!;
    const value = measureIn(form === "grid" ? slots.colour : slots.z) ?? 0;
    const many = chart.series.length > GRIDS_UP_TO;
    const shown = many ? [chart.series[Math.min(shownGrid, chart.series.length - 1)]!] : chart.series;
    return (
      <Stack gap="xs">
        {many && <Select size="xs" w={320} aria-label={`${label}: the series shown`} allowDeselect={false} value={String(shownGrid)}
          data={chart.series.map((each, index) => ({ value: String(index), label: each.name }))} onChange={(next) => next !== null && setShownGrid(Number(next))} />}
        {shown.map((each) => {
          const index = chart.series.indexOf(each);
          return <ChartGrid key={each.name} cells={cellsOfChart(chart, { x, y, value }, index)} label={chart.series.length > 1 ? `${label}: ${each.name}` : label}
            notes={notes} opensAs={form === "surface" ? "surface" : "flat"} />;
        })}
      </Stack>
    );
  }
  // Points against each other, a 3-D path, and lines turned (their coordinate up) or coloured by a value: paths of points.
  return <ScatterFigure scatter={scatterOfChart(chart, slots)} label={label} notes={notes} />;
}

function ChartGrid({ cells, label, notes, opensAs }: { cells: ValueCells; label: string; notes: string[]; opensAs: "flat" | "surface" }) {
  const theme = useFigureTheme();
  const scene = useCallback(() => gridScene(cells, { theme }), [cells, theme]);
  return <GridFigure label={label} scene={scene} notes={notes} opensAs={opensAs} height={Math.min(560, 160 + 18 * cells.rows)} />;
}
