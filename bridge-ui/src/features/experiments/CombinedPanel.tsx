/** What an analysis recorded, combined over its batches: a row per quantity with how it is combined
 * (`CombineControl`: from the session file, or chosen here) and, where it has a strategy, the result: a number
 * with how many values it is of and their extremes, or the array, table or distribution as its figure. A
 * quantity with no strategy has no result here; its values batch by batch are below it on the page. */

import { Box, Group, SegmentedControl, Stack, Text } from "@mantine/core";
import { useState } from "react";

import { type AnalysisQuantity, RUNNING_REFRESH_MS, useAnalysis } from "../../api/analysis";
import { useDomain } from "../../api/hooks";
import { ValueFigure } from "../../ui/figures";
import { valueText } from "../../ui/format";
import { CombineControl, REDUCING } from "../launches/CombineControl";

type Asked = { mission: string[]; include: string[]; seed_groups: boolean };

/** What one batch's record of a quantity of `kind` is called, counted. */
function counted(quantity: AnalysisQuantity): string {
  const one = quantity.kind === "table" ? "table" : quantity.kind === "tensor" || quantity.kind === "summary" ? "array" : "value";
  return `${quantity.batches} ${one}${quantity.batches === 1 ? "" : "s"}`;
}

export function CombinedPanel({ mission, experiment, active }: { mission: string; experiment: string; active: boolean }) {
  const query: Asked = { mission: [mission], include: [experiment], seed_groups: false };
  const measured = useAnalysis("/api/v1/presentation/analysis/quantities", { params: { query } }, { running: active });
  if (measured.error) return <Text size="sm" c="dimmed">{measured.error.message}</Text>;
  if (!measured.data) return <Text size="sm" c="dimmed">reading what it recorded…</Text>;
  const quantities = measured.data.quantities;
  if (quantities.length === 0) return <Text size="sm" c="dimmed">nothing recorded yet</Text>;
  const weights = quantities.filter((each) => each.kind === "scalar").map((each) => each.name);
  return (
    <Stack gap="sm" role="group" aria-label="Combined over batches">
      {quantities.map((quantity) => (
        <Box key={quantity.name} role="group" aria-label={`${quantity.name} over batches`} pb="xs"
          style={{ borderBottom: "1px solid var(--mantine-color-default-border)" }}>
          <Group justify="space-between" align="center" gap="sm">
            <Group gap="sm" align="baseline">
              <Text size="sm" ff="monospace" fw={600} style={{ overflowWrap: "anywhere" }}>{quantity.name}</Text>
              <Text size="xs" c="dimmed">{counted(quantity)}{active ? " so far" : ""}</Text>
            </Group>
            <CombineControl quantity={quantity} weights={weights} />
          </Group>
          {quantity.combine !== null && (quantity.kind === "scalar" && REDUCING.includes(quantity.combine)
            ? <CombinedNumber quantity={quantity} query={query} active={active} />
            : <CombinedFigure quantity={quantity} query={query} active={active} />)}
        </Box>
      ))}
    </Stack>
  );
}

/** A number per batch combined into one: the value, and what it is of. */
function CombinedNumber({ quantity, query, active }: { quantity: AnalysisQuantity; query: Asked; active: boolean }) {
  const values = useAnalysis("/api/v1/presentation/analysis/values", { params: { query: { ...query, quantity: quantity.name } } }, { running: active });
  if (values.error) return <Text size="xs" c="dimmed">{values.error.message}</Text>;
  const cell = values.data?.cells[0];
  if (!cell) return <Text size="xs" c="dimmed">{values.data ? "no value" : "reading…"}</Text>;
  return (
    <Group gap="md" align="baseline" aria-label={`${quantity.name}: ${quantity.combine}`}>
      <Text size="lg" ff="monospace" fw={700}>{cell.value === null ? "no value" : valueText(cell.value)}</Text>
      <Text size="xs" c="dimmed" ff="monospace">
        n {cell.samples} · min {valueText(cell.low) || "–"} · max {valueText(cell.high) || "–"}
        {cell.nonfinite > 0 ? ` · ${cell.nonfinite} not finite, left out` : ""}
        {cell.missing_weight > 0 ? ` · ${cell.missing_weight} without a weight, left out` : ""}
      </Text>
    </Group>
  );
}

/** An array, a table or every value kept: drawn as its figure, as any recorded value is. */
function CombinedFigure({ quantity, query, active }: { quantity: AnalysisQuantity; query: Asked; active: boolean }) {
  const [view, setView] = useState<string | null>(null);
  const combined = useDomain("/api/v1/presentation/analysis/combined",
    { params: { query: { ...query, quantity: quantity.name, ...(view !== null && { view }) } } },
    { refetchInterval: active ? RUNNING_REFRESH_MS : false, refetchOnWindowFocus: false, retry: false });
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
