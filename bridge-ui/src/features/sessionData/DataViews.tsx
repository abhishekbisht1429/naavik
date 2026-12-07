/** One data file, read and drawn: a tensor as a line, heatmap, image,
 * histogram or table; a table as itself, a line or a histogram. */

import { Group, MultiSelect, NumberInput, SegmentedControl, Select, Slider, Stack, Table, Text } from "@mantine/core";
import { useEffect, useMemo, useRef, useState } from "react";

import { useDomainBytes } from "../../api/hooks";
import { useShownScheme } from "../../ui/appearance";
import { canvasDrawn } from "../../ui/canvas";
import { EChart } from "../../ui/EChart";
import { valueText } from "../../ui/format";
import { axisColor, seriesColor } from "../../ui/palette";
import { heatmapOption, histogramOption, lineOption, type ChartColors } from "./charts";
import { readNpy, type NdArray } from "./npy";
import { numericColumn, readCsv, type DataTable } from "./table";
import {
  drawnAxes, histogram, imagePixels, sliceOf, suggestedView, VIEW_LABELS, viewsFor, type DataSaved, type View,
} from "./views";

/** The most rows a table view lists. */
export const SHOWN_ROWS = 1000;
const DEFAULT_BINS = 30;

export type DataValue = { kind: "tensor"; tensor: NdArray } | { kind: "table"; table: DataTable };

/** `file`'s value, read through the bridge (`.../file?path`). */
export function useDataFile(mission: string, experiment: string, file: DataSaved) {
  const bytes = useDomainBytes("/api/v1/missions/{mission}/experiments/{experiment}/file", {
    params: { path: { mission, experiment }, query: { path: file.path } },
  }, { staleTime: Infinity });
  const value = useMemo((): { value: DataValue | null; problem: string | null } => {
    if (!bytes.data) return { value: null, problem: null };
    try {
      return file.kind === "tensor"
        ? { value: { kind: "tensor", tensor: readNpy(bytes.data) }, problem: null }
        : { value: { kind: "table", table: readCsv(new TextDecoder().decode(bytes.data)) }, problem: null };
    } catch (error) {
      return { value: null, problem: `${file.path} cannot be read: ${(error as Error).message}` };
    }
  }, [bytes.data, file.kind, file.path]);
  return { ...value, loading: bytes.isPending, error: bytes.error };
}

function useColors(): ChartColors {
  const scheme = useShownScheme();
  return useMemo(() => ({ axis: axisColor(scheme), series: Array.from({ length: 8 }, (_, slot) => seriesColor(slot, scheme)) }), [scheme]);
}

/** One data file of the experiment, read and drawn as `view` (its
 * suggested one until another is chosen). */
export function DataFileView({ mission, experiment, file }: { mission: string; experiment: string; file: DataSaved }) {
  const read = useDataFile(mission, experiment, file);
  const [chosen, setChosen] = useState<View | null>(null);
  const views = viewsFor(file);
  const view = chosen && views.includes(chosen) ? chosen : suggestedView(file);
  if (read.error) return <Text size="sm" c="red">{read.error.message}</Text>;
  if (read.problem) return <Text size="sm" c="red">{read.problem}</Text>;
  if (!read.value) return <Text size="sm" c="dimmed">reading {file.path}…</Text>;
  return (
    <Stack gap="xs">
      <Group gap="sm">
        <SegmentedControl size="xs" aria-label="Drawn as" value={view} onChange={(value) => setChosen(value as View)}
          data={views.map((option) => ({ value: option, label: VIEW_LABELS[option] }))} />
        <Text size="xs" c="dimmed" ff="monospace">
          {file.path} · {file.kind === "tensor" ? `${file.dtype} [${file.shape.join(" × ")}]` : `${file.shape[0]} rows`}
        </Text>
      </Group>
      {read.value.kind === "tensor"
        ? <TensorView array={read.value.tensor} view={view} label={file.name} />
        : <TableView table={read.value.table} view={view} label={file.name} />}
    </Stack>
  );
}

/** A slider per leading axis the view does not draw: which index of it is shown. */
function AxisSliders({ shape, at, onChange }: { shape: number[]; at: number[]; onChange: (at: number[]) => void }) {
  if (at.length === 0) return null;
  return (
    <Stack gap={4}>
      {at.map((index, axis) => (
        <Group key={axis} gap="sm" wrap="nowrap">
          <Text size="xs" w={110}>axis {axis}: {index} of {shape[axis]}</Text>
          <Slider thumbLabel={`Index of axis ${axis}`} flex={1} min={0} max={(shape[axis] ?? 1) - 1} value={index} label={null}
            onChange={(value) => onChange(at.map((old, other) => (other === axis ? value : old)))} />
        </Group>
      ))}
    </Stack>
  );
}

function Bins({ bins, onChange }: { bins: number; onChange: (bins: number) => void }) {
  return (
    <NumberInput size="xs" w={140} label="Bins" min={1} max={1000} value={bins}
      onChange={(value) => onChange(typeof value === "number" && value >= 1 ? Math.floor(value) : DEFAULT_BINS)} />
  );
}

/** How a tensor is drawn beyond its view: the index of each leading
 * axis the view does not draw, and a histogram's bins. */
export interface TensorControls {
  at: number[];
  bins: number;
}

export const NO_CONTROLS: TensorControls = { at: [], bins: DEFAULT_BINS };

/** The leading-axis indices of `controls` held to `shape` for `view`. */
function fixedAt(controls: TensorControls, view: View, shape: number[]): number[] {
  const leading = shape.length - drawnAxes(view, shape);
  return Array.from({ length: leading }, (_, axis) => Math.min(controls.at[axis] ?? 0, (shape[axis] ?? 1) - 1));
}

/** The sliders and bins input for drawing a tensor of `shape` as `view`. */
export function TensorControlsInput({ shape, view, controls, onChange, left }: {
  shape: number[]; view: View; controls: TensorControls; onChange: (controls: TensorControls) => void;
  /** Said beside the bins: values a histogram left out. */
  left?: number;
}) {
  return (
    <Stack gap="xs">
      <AxisSliders shape={shape} at={fixedAt(controls, view, shape)} onChange={(at) => onChange({ ...controls, at })} />
      {view === "histogram" && (
        <Group align="flex-end">
          <Bins bins={controls.bins} onChange={(bins) => onChange({ ...controls, bins })} />
          {left !== undefined && left > 0 && <Text size="xs" c="dimmed">{left} NaN or infinite values left out</Text>}
        </Group>
      )}
    </Stack>
  );
}

/** `array` drawn as `view` with `controls`; `over` is the range its colours,
 * grey levels or bins span (by default its own). */
export function TensorChart({ array, view, label, controls, over = null }: {
  array: NdArray; view: View; label: string; controls: TensorControls; over?: [number, number] | null;
}) {
  const colors = useColors();
  const slice = sliceOf(array, fixedAt(controls, view, array.shape));
  switch (view) {
    case "line":
      return (
        <EChart label={`${label} as a line`} option={lineOption(
          [{ name: label, x: Array.from({ length: slice.values.length }, (_, index) => index), y: slice.values }], "index", colors)} />
      );
    case "heatmap":
      return (
        <EChart label={`${label} as a heatmap`} height={480}
          option={heatmapOption(slice.values, slice.shape[0] ?? 1, slice.shape[1] ?? 1, colors, over)} />
      );
    case "image":
      return <ImageCanvas array={array} label={label} over={over} />;
    case "histogram":
      return <EChart label={`${label} as a histogram`} option={histogramOption(histogram(array.values, controls.bins, over), colors)} />;
    case "table":
      return <TensorTable array={array} label={label} />;
  }
}

export function TensorView({ array, view, label }: { array: NdArray; view: View; label: string }) {
  const [controls, setControls] = useState(NO_CONTROLS);
  return (
    <Stack gap="xs">
      <TensorControlsInput shape={array.shape} view={view} controls={controls} onChange={setControls}
        left={view === "histogram" ? histogram(array.values, controls.bins).nonfinite : undefined} />
      <TensorChart array={array} view={view} label={label} controls={controls} />
    </Stack>
  );
}

/** A tensor of rank 0, 1 or 2 as rows of numbers. */
function TensorTable({ array, label }: { array: NdArray; label: string }) {
  const [first = 1, second = 1] = array.shape;
  const rows = array.shape.length === 0 ? 1 : first;
  const columns = array.shape.length === 2 ? second : 1;
  return (
    <Stack gap={4}>
      <Table.ScrollContainer minWidth={0} maxHeight={480}>
        <Table striped withTableBorder aria-label={`${label} as a table`} ff="monospace" fz="xs">
          <Table.Thead><Table.Tr><Table.Th>row</Table.Th>
            {Array.from({ length: columns }, (_, column) => <Table.Th key={column}>{array.shape.length === 2 ? column : "value"}</Table.Th>)}
          </Table.Tr></Table.Thead>
          <Table.Tbody>
            {Array.from({ length: Math.min(rows, SHOWN_ROWS) }, (_, row) => (
              <Table.Tr key={row}><Table.Td>{row}</Table.Td>
                {Array.from({ length: columns }, (_, column) => <Table.Td key={column}>{valueText(array.values[row * columns + column] ?? null)}</Table.Td>)}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {rows > SHOWN_ROWS && <Text size="xs" c="dimmed">the first {SHOWN_ROWS} of {rows} rows</Text>}
    </Stack>
  );
}

/** A CHW or HW tensor drawn as pixels (scaled up, not smoothed). */
function ImageCanvas({ array, label, over }: { array: NdArray; label: string; over: [number, number] | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const pixels = useMemo(() => imagePixels(array, over), [array, over]);
  const [drawn] = useState(canvasDrawn);
  useEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!pixels || !context) return;
    context.putImageData(new ImageData(new Uint8ClampedArray(pixels.rgba), pixels.width, pixels.height), 0, 0);
  }, [pixels]);
  if (!pixels) return <Text size="sm" c="dimmed">not an image: CHW with 1, 3 or 4 channels, or HW</Text>;
  return (
    <Stack gap={4} align="flex-start">
      {drawn
        ? <canvas ref={canvas} width={pixels.width} height={pixels.height} role="img" aria-label={`${label} as an image`}
            style={{ imageRendering: "pixelated", width: Math.max(pixels.width, Math.min(512, pixels.width * 8)), maxWidth: "100%" }} />
        : <Text size="sm" c="dimmed" role="img" aria-label={`${label} as an image`}>this browser cannot draw images</Text>}
      <Text size="xs" c="dimmed">
        {pixels.width} × {pixels.height}; {array.dtype === "uint8" && over === null ? "values 0–255" : `scaled from ${valueText(pixels.scale[0])} (black) to ${valueText(pixels.scale[1])} (white)`}
      </Text>
    </Stack>
  );
}

const ROW = "row";

export function TableView({ table, view, label }: { table: DataTable; view: View; label: string }) {
  const colors = useColors();
  const numeric = useMemo(() => table.columns.map((name, index) => ({ name, values: numericColumn(table, index) }))
    .filter((column): column is { name: string; values: number[] } => column.values !== null), [table]);
  const [x, setX] = useState(ROW);
  const [ys, setYs] = useState<string[] | null>(null);
  const [bins, setBins] = useState(DEFAULT_BINS);
  const [counted, setCounted] = useState<string | null>(null);
  const valuesOf = (name: string) => numeric.find((column) => column.name === name)?.values ?? null;
  if (view === "table") {
    return (
      <Stack gap={4}>
        <Table.ScrollContainer minWidth={0} maxHeight={480}>
          <Table striped withTableBorder aria-label={`${label} as a table`} fz="xs">
            <Table.Thead><Table.Tr>{table.columns.map((name) => <Table.Th key={name}>{name}</Table.Th>)}</Table.Tr></Table.Thead>
            <Table.Tbody>
              {table.rows.slice(0, SHOWN_ROWS).map((row, index) => (
                <Table.Tr key={index}>{row.map((cell, column) => <Table.Td key={column}>{cell}</Table.Td>)}</Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
        {table.rows.length > SHOWN_ROWS && <Text size="xs" c="dimmed">the first {SHOWN_ROWS} of {table.rows.length} rows</Text>}
      </Stack>
    );
  }
  const [firstNumeric] = numeric;
  if (firstNumeric === undefined) return <Text size="sm" c="dimmed">no column of numbers to draw</Text>;
  if (view === "histogram") {
    const column = numeric.find((option) => option.name === counted) ?? firstNumeric;
    const shown = histogram(column.values, bins);
    return (
      <Stack gap="xs">
        <Group align="flex-end">
          <Select size="xs" label="Column" value={column.name} allowDeselect={false} onChange={(value) => value && setCounted(value)}
            data={numeric.map((option) => option.name)} />
          <Bins bins={bins} onChange={setBins} />
        </Group>
        <EChart label={`${label} ${column.name} as a histogram`} option={histogramOption(shown, colors)} />
      </Stack>
    );
  }
  const drawn = (ys ?? [numeric.find((column) => column.name !== x)?.name ?? firstNumeric.name]).filter((name) => valuesOf(name));
  const xs = x === ROW ? table.rows.map((_, index) => index) : valuesOf(x) ?? table.rows.map((_, index) => index);
  return (
    <Stack gap="xs">
      <Group align="flex-end">
        <Select size="xs" label="Across" value={x} allowDeselect={false} onChange={(value) => value && setX(value)}
          data={[{ value: ROW, label: "row number" }, ...numeric.map((column) => ({ value: column.name, label: column.name }))]} />
        <MultiSelect size="xs" label="Columns drawn" value={drawn} onChange={setYs} miw={220}
          data={numeric.map((column) => column.name)} />
      </Group>
      <EChart label={`${label} as lines`} option={lineOption(
        drawn.map((name) => ({ name, x: xs, y: valuesOf(name) ?? [] })), x === ROW ? "row" : x, colors)} />
    </Stack>
  );
}
