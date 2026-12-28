/** What an analysis's quantity is combined over its batches, by its strategy (`CombineControl`): a number (one per
 * entry of a family) with how many values it is of and their extremes, or the array, table or distribution as its
 * figure. Nothing where it has no strategy: nothing is owed one. */

import { Group, SegmentedControl, Stack, Text } from "@mantine/core";
import { useState } from "react";

import { type AnalysisQuantity, RUNNING_REFRESH_MS } from "../../api/analysis";
import { useDomain } from "../../api/hooks";
import { ValueFigure } from "../../ui/figures";
import { valueText } from "../../ui/format";
import { REDUCING } from "../launches/CombineControl";

/** One analysis: its run, by its launch and its name. */
export type OneAnalysis = { mission: string; experiment: string };
const again = (active: boolean) => ({ refetchInterval: active ? RUNNING_REFRESH_MS : (false as const), refetchOnWindowFocus: false, retry: false });

/** `entry`: one entry of a family (left out: every one). */
export function CombinedResult({ quantity, entry = null, query, active }: {
  quantity: AnalysisQuantity; entry?: string | null; query: OneAnalysis; active: boolean;
}) {
  if (quantity.combine === null) return null;
  return (quantity.kind === "scalar" || quantity.kind === "family") && REDUCING.includes(quantity.combine)
    ? <CombinedNumbers quantity={quantity} entry={entry} query={query} active={active} />
    : <CombinedFigure quantity={quantity} query={query} active={active} />;
}

/** Numbers combined into one (per entry): the value, and what it is of. */
function CombinedNumbers({ quantity, entry, query, active }: { quantity: AnalysisQuantity; entry: string | null; query: OneAnalysis; active: boolean }) {
  const values = useDomain("/api/v1/presentation/experiment/values",
    { params: { query: { ...query, quantity: quantity.name, ...(entry !== null && { entry }) } } }, again(active));
  if (values.error) return <Text size="xs" c="dimmed">{values.error.message}</Text>;
  const cells = values.data?.cells ?? [];
  if (cells.length === 0) return <Text size="xs" c="dimmed">{values.data ? "no value" : "reading…"}</Text>;
  const name = entry === null ? quantity.name : `${quantity.name}/${entry}`;
  return (
    <Stack gap={0} aria-label={`${name}: ${quantity.combine}`}>
      {cells.map((cell) => (
        <Group key={cell.entry ?? ""} gap="md" align="baseline">
          <Text size="sm" ff="monospace">
            {entry === null && cell.entry !== null ? `${cell.entry} ` : ""}{quantity.combine} <b>{cell.value === null ? "no value" : valueText(cell.value)}</b>
          </Text>
          <Text size="xs" c="dimmed" ff="monospace">
            n {cell.samples} · min {valueText(cell.low) || "–"} · max {valueText(cell.high) || "–"}
            {cell.nonfinite > 0 ? ` · ${cell.nonfinite} not finite, left out` : ""}
            {cell.missing_weight > 0 ? ` · ${cell.missing_weight} without a weight, left out` : ""}
          </Text>
        </Group>
      ))}
    </Stack>
  );
}

/** An array, a table or every value kept: drawn as its figure, as any recorded value is. */
function CombinedFigure({ quantity, query, active }: { quantity: AnalysisQuantity; query: OneAnalysis; active: boolean }) {
  const [view, setView] = useState<string | null>(null);
  const combined = useDomain("/api/v1/presentation/experiment/combined",
    { params: { query: { ...query, quantity: quantity.name, ...(view !== null && { view }) } } },
    again(active));
  if (combined.error) return <Text size="xs" c="dimmed">{combined.error.message}</Text>;
  const value = combined.data;
  if (!value) return <Text size="xs" c="dimmed">reading…</Text>;
  return (
    <Stack gap={4} aria-label={`${quantity.name}: ${value.combine}`}>
      <Group gap="sm" align="center">
        <Text size="xs" c="dimmed" ff="monospace">
          {value.kind === "table" ? `${value.shape[0]} rows × ${value.shape[1]} columns` : `[${value.shape.join(", ")}]`} · {value.batches} batches
        </Text>
        {value.views.length > 1 && (
          <SegmentedControl size="xs" aria-label={`${quantity.name}: view`} value={value.view} data={value.views} onChange={setView} />
        )}
      </Group>
      <ValueFigure value={value} label={`${quantity.name} (${value.combine})`} />
      {value.notes.map((note) => <Text key={note} size="xs" c="dimmed">{note}</Text>)}
    </Stack>
  );
}
