/** A recorded tensor, table or picture of an experiment, drawn: read and shaped by
 * the bridge (`naavik.presentation`) as the view asked for draws it, and
 * drawn by the figure module. Here are only the choices: the view, the
 * index of each leading axis a view does not draw, a histogram's bins, a
 * table's columns, a scatter's coordinates and what colours its points. A
 * picture has none. */

import { Box, Group, MultiSelect, NumberInput, SegmentedControl, Select, Slider, Stack, Text } from "@mantine/core";
import { keepPreviousData } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { useDomain, useReadAhead } from "../../api/hooks";
import type { RecordedValue } from "../../api/presentation";
import { useDebounced } from "../../ui/debounce";
import { IterationStrip, ValueFigure } from "../../ui/figures";
import { Loading } from "../../ui/Loading";
import type { DataSaved } from "./views";

const DEFAULT_BINS = 30;
const ROW = "row";

export const VIEW_LABELS: Record<string, string> = {
  line: "Line", heatmap: "Heatmap", image: "Image", histogram: "Histogram", scatter: "Scatter", table: "Table",
};

/** How a recorded value is drawn beyond its view. */
export interface Drawn {
  /** The view chosen (null: the one suggested). */
  view: string | null;
  /** The index of each leading axis the view does not draw. */
  at: number[];
  bins: number;
  /** A table as lines: the column on x (`ROW`: the row number), and the columns drawn (none: the first of numbers). */
  across: string;
  columns: string[];
  /** A scatter: the column, or the other recorded value, its points are coloured by (null: one colour). */
  colourBy: string | null;
}

export const AS_SUGGESTED: Drawn = { view: null, at: [], bins: DEFAULT_BINS, across: ROW, columns: [], colourBy: null };

/** Another value recorded at the same iteration as a tensor of one dimension: `length` values. */
export interface RecordedAlongside {
  name: string;
  length: number;
}

/** `drawn` as the query of a recorded value. */
export function drawnQuery(drawn: Drawn) {
  return {
    ...(drawn.view ? { view: drawn.view } : {}), at: drawn.at, bins: drawn.bins,
    ...(drawn.across !== ROW ? { across: drawn.across } : {}), column: drawn.columns,
    ...(drawn.colourBy ? { colour_by: drawn.colourBy } : {}),
  };
}

/** The choices of how `value` is drawn: its views, a slider per leading
 * axis its view does not draw, a histogram's bins, a table's columns, a
 * scatter's coordinates and colour (by a column, or by a value of
 * `alongside` with one value per point). */
export function DrawnAs({ value, drawn, onChange, alongside = [] }: {
  value: RecordedValue; drawn: Drawn; onChange: (drawn: Drawn) => void; alongside?: RecordedAlongside[];
}) {
  const columns = value.columns ?? [];
  const scatter = value.scatter;
  if (value.kind === "picture") return null;        // shown as it was recorded
  return (
    <Stack gap="xs">
      <Group gap="sm">
        <SegmentedControl size="xs" aria-label="Drawn as" value={value.view}
          onChange={(view) => onChange({ ...drawn, view, at: [], columns: [], colourBy: null })}
          data={value.views.map((view) => ({ value: view, label: VIEW_LABELS[view] ?? view }))} />
        <Text size="xs" c="dimmed" ff="monospace">
          {value.kind === "tensor" ? `${value.dtype} [${value.shape.join(" × ")}]` : `${value.shape[0]} rows`}
        </Text>
      </Group>
      {value.at.map((index, axis) => (
        <Group key={axis} gap="sm" wrap="nowrap">
          <Text size="xs" w={110}>axis {axis}: {index} of {value.shape[axis]}</Text>
          <Slider thumbLabel={`Index of axis ${axis}`} flex={1} min={0} max={(value.shape[axis] ?? 1) - 1} value={index} label={null}
            onChange={(chosen) => onChange({ ...drawn, at: value.at.map((old, other) => (other === axis ? chosen : old)) })} />
        </Group>
      ))}
      {(value.view === "histogram" || (value.kind === "table" && value.view === "line")) && (
        <Group align="flex-end">
          {value.kind === "table" && value.view === "line" && (
            <>
              <Select size="xs" label="Across" value={drawn.across} allowDeselect={false}
                onChange={(across) => across && onChange({ ...drawn, across })}
                data={[{ value: ROW, label: "row number" }, ...columns.map((name) => ({ value: name, label: name }))]} />
              <MultiSelect size="xs" label="Columns drawn" value={drawn.columns.length ? drawn.columns : value.lines.map((line) => line.name)}
                onChange={(chosen) => onChange({ ...drawn, columns: chosen })} miw={220} data={columns} />
            </>
          )}
          {value.kind === "table" && value.view === "histogram" && (
            <Select size="xs" label="Column" placeholder="the first of numbers" value={drawn.columns[0] ?? null} data={columns}
              onChange={(column) => onChange({ ...drawn, columns: column ? [column] : [] })} />
          )}
          {value.view === "histogram" && (
            <NumberInput size="xs" w={140} label="Bins" min={1} max={1000} value={drawn.bins}
              onChange={(bins) => onChange({ ...drawn, bins: typeof bins === "number" && bins >= 1 ? Math.floor(bins) : DEFAULT_BINS })} />
          )}
        </Group>
      )}
      {scatter && <ScatterChoices value={value} scatter={scatter} drawn={drawn} onChange={onChange} alongside={alongside} />}
    </Stack>
  );
}

/** A scatter's choices: a table's columns as its coordinates (a third: drawn in 3-D), and what colours its points. */
function ScatterChoices({ value, scatter, drawn, onChange, alongside }: {
  value: RecordedValue; scatter: NonNullable<RecordedValue["scatter"]>; drawn: Drawn; onChange: (drawn: Drawn) => void;
  alongside: RecordedAlongside[];
}) {
  const columns = value.columns ?? [];
  const shown = [scatter.x_axis, scatter.y_axis, ...(scatter.z_axis ? [scatter.z_axis] : [])];
  const choose = (at: number, column: string | null) => {
    const chosen = [...shown];
    if (column === null) chosen.splice(at); else chosen[at] = column;
    onChange({ ...drawn, columns: chosen });
  };
  const colours = value.kind === "table" ? columns
    : alongside.filter((other) => other.length === value.shape[0]).map((other) => other.name);
  return (
    <Group align="flex-end">
      {value.kind === "table" && (["x", "y", "z"] as const).map((axis, at) => (
        <Select key={axis} size="xs" w={150} label={axis === "z" ? "z (drawn in 3-D)" : axis} data={columns}
          value={shown[at] ?? null} allowDeselect={axis === "z"} clearable={axis === "z"} placeholder={axis === "z" ? "none" : undefined}
          onChange={(column) => (column !== null || axis === "z") && choose(at, column)} />
      ))}
      {colours.length > 0 && (
        <Select size="xs" w={180} label="Colour by" placeholder="one colour" clearable data={colours} value={drawn.colourBy}
          onChange={(colourBy) => onChange({ ...drawn, colourBy })} />
      )}
    </Group>
  );
}

const VALUE = "/api/v1/presentation/experiment/value";

/** What an experiment recorded as `name` at `iteration`, drawn as chosen
 * (as suggested until another view is). `beside`: the iterations a reader
 * may step to next, whose pictures are read ahead. */
function RecordedValueView({ mission, experiment, name, iteration, beside, alongside }: {
  mission: string; experiment: string; name: string; iteration: number; beside: number[];
  alongside: RecordedAlongside[];
}) {
  const [drawn, setDrawn] = useState(AS_SUGGESTED);
  const of = (at: number) => ({ params: { query: { mission, experiment, quantity: name, iteration: at, ...drawnQuery(drawn) } } });
  // The figure stays while another iteration, view or slice is read.
  const value = useDomain(VALUE, of(iteration), { placeholderData: keepPreviousData });
  const ahead = !value.isPlaceholderData && value.data?.kind === "picture";
  useReadAhead(VALUE, ahead ? beside.map(of) : []);
  return (
    <Loading query={value}>
      {(shown) => (
        <Stack gap="xs">
          <DrawnAs value={shown} drawn={drawn} onChange={setDrawn} alongside={alongside} />
          {/* Faded while it is not yet the iteration chosen, once that takes long enough to notice. */}
          <Box aria-busy={value.isPlaceholderData} style={value.isPlaceholderData ? { opacity: 0.5, transition: "opacity 150ms 200ms" } : undefined}>
            <ValueFigure value={shown} label={name} />
          </Box>
        </Stack>
      )}
    </Loading>
  );
}

/** Sliding fast past many iterations reads the ones stopped at. */
const SETTLED_MS = 60;

/** What an experiment recorded as `name`, at the iteration slid to along the axis under it: the newest, as
 * files arrive, until another is chosen. `saved`: all the experiment recorded; `live`: more may come. */
export function ValueAlongIterations({ mission, experiment, name, files, saved, live }: {
  mission: string; experiment: string; name: string; files: DataSaved[]; saved: DataSaved[]; live: boolean;
}) {
  const [chosen, setChosen] = useState<number | null>(null);
  const iterations = useMemo(() => files.map((file) => file.iteration), [files]);
  const iteration = useDebounced(chosen ?? iterations.at(-1), SETTLED_MS);
  if (iteration === undefined) return null;              // (a name is listed for a file it has)
  const index = iterations.indexOf(iteration);
  return (
    <Stack gap="xs">
      <RecordedValueView mission={mission} experiment={experiment} name={name} iteration={iteration}
        beside={iterations.slice(Math.max(0, index - 1), index + 2).filter((other) => other !== iteration)}
        alongside={saved.filter((other) => other.iteration === iteration && other.name !== name && other.kind === "tensor"
          && other.shape.length === 1).map((other) => ({ name: other.name, length: other.shape[0]! }))} />
      <IterationStrip label={name} iterations={iterations} chosen={chosen} live={live} onChange={setChosen} />
    </Stack>
  );
}
