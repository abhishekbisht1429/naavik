/** The figures of presentations: each takes a presentation as the bridge
 * gives it and draws it. A page gives the presentation and a label, and
 * knows nothing of how it is drawn. */

import { Stack, Table, Text } from "@mantine/core";
import { useCallback } from "react";

import { valueText } from "../format";
import type { Across, Curves, RecordedValue } from "../../api/presentation";
import { withDetail } from "./data";
import { ChartFigure, ImageFigure, useFigureTheme } from "./Figure";
import { acrossOption, cellsOption, curvesOption, drawnAsPoints, histogramOption, linesOption } from "./options";

/** Curves: a line per session and a band per seed group over iterations.
 * `detail`: the same curves of the range zoomed into, drawn in place of
 * the reduced ones there; `onShown` says the range the reader looks at. */
export function CurvesFigure({ curves, detail = null, label, onShown }: {
  curves: Curves;
  detail?: Curves | null;
  label: string;
  onShown?: (first: number, last: number) => void;
}) {
  const theme = useFigureTheme();
  const option = useCallback((logY: boolean) => curvesOption(withDetail(curves, detail), { theme, logY }), [curves, detail, theme]);
  return <ChartFigure label={label} option={option} notes={curves.notes} logScale onShown={onShown} />;
}

/** One value per session against a setting the sessions differ in. */
export function AcrossFigure({ across, label }: { across: Across; label: string }) {
  const theme = useFigureTheme();
  const option = useCallback((logY: boolean) => acrossOption(across, { theme, logY }), [across, theme]);
  return <ChartFigure label={label} option={option} notes={across.notes} logScale />;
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

/** A recorded tensor or table as its view draws it. `diverging`: its
 * values are a difference, coloured by sign either side of zero. */
export function ValueFigure({ value, label, diverging = false }: { value: RecordedValue; label: string; diverging?: boolean }) {
  const theme = useFigureTheme();
  const { lines, cells, histogram } = value;
  const option = useCallback((logY: boolean) => {
    if (cells) return cellsOption(cells, { theme }, diverging);
    if (histogram) return histogramOption(histogram, { theme });
    return linesOption(lines, value.kind === "table" ? "" : "index", { theme, logY });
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
  return <ChartFigure key={value.view} label={named} option={option} notes={notes} height={cells ? 420 : 300} logScale={lines.length > 0} />;
}
