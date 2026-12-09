/** A recorded tensor or table of an experiment, drawn: read and shaped by
 * the bridge (`naavik.presentation`) as the view asked for draws it, and
 * drawn by the figure module. Here are only the choices: the view, the
 * index of each leading axis a view does not draw, a histogram's bins, a
 * table's columns. */

import { Group, MultiSelect, NumberInput, SegmentedControl, Select, Slider, Stack, Text } from "@mantine/core";
import { keepPreviousData } from "@tanstack/react-query";
import { useState } from "react";

import { useDomain } from "../../api/hooks";
import type { RecordedValue } from "../../api/presentation";
import { ValueFigure } from "../../ui/figures";
import { Loading } from "../../ui/Loading";

const DEFAULT_BINS = 30;
const ROW = "row";

export const VIEW_LABELS: Record<string, string> = {
  line: "Line", heatmap: "Heatmap", image: "Image", histogram: "Histogram", table: "Table",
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
}

export const AS_SUGGESTED: Drawn = { view: null, at: [], bins: DEFAULT_BINS, across: ROW, columns: [] };

/** `drawn` as the query of a recorded value. */
export function drawnQuery(drawn: Drawn) {
  return {
    ...(drawn.view ? { view: drawn.view } : {}), at: drawn.at, bins: drawn.bins,
    ...(drawn.across !== ROW ? { across: drawn.across } : {}), column: drawn.columns,
  };
}

/** The choices of how `value` is drawn: its views, a slider per leading
 * axis its view does not draw, a histogram's bins, a table's columns. */
export function DrawnAs({ value, drawn, onChange }: { value: RecordedValue; drawn: Drawn; onChange: (drawn: Drawn) => void }) {
  const columns = value.columns ?? [];
  return (
    <Stack gap="xs">
      <Group gap="sm">
        <SegmentedControl size="xs" aria-label="Drawn as" value={value.view}
          onChange={(view) => onChange({ ...drawn, view, at: [], columns: [] })}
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
    </Stack>
  );
}

/** What an experiment recorded as `name` at `iteration`, drawn as chosen
 * (as suggested until another view is). */
export function RecordedValueView({ mission, experiment, name, iteration }: {
  mission: string; experiment: string; name: string; iteration: number;
}) {
  const [drawn, setDrawn] = useState(AS_SUGGESTED);
  const value = useDomain("/api/v1/presentation/experiment/value", {
    params: { query: { mission, experiment, quantity: name, iteration, ...drawnQuery(drawn) } },
  }, { placeholderData: keepPreviousData });      // the figure stays while another view or slice is read
  return (
    <Loading query={value}>
      {(shown) => (
        <Stack gap="xs">
          <DrawnAs value={shown} drawn={drawn} onChange={setDrawn} />
          <ValueFigure value={shown} label={name} />
        </Stack>
      )}
    </Loading>
  );
}
