/** An experiment's recorded metrics drawn over iterations: one chart per
 * metric (its own y axis, so a loss and a learning rate do not flatten each
 * other). An iteration recorded again (a resumed run) is drawn from its
 * latest record. */

import { SimpleGrid, Stack, Text, Title } from "@mantine/core";
import { useMemo } from "react";
import { useShownScheme } from "../../ui/appearance";
import { Chart, type ChartData } from "../../ui/Chart";
import { axisColor, seriesColor } from "../../ui/palette";
import { type Metrics, valueNames } from "./live";

/** Few points: each is marked, so a short run still shows. */
const MARKED_UNDER = 20;

interface MetricChart {
  title: string;
  /** Each line's name and its value at a record (null: none). */
  lines: { label: string; value: (row: Metrics) => number | null }[];
}

function numeric(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** The latest record of each iteration, in iteration order. */
export function latestPerIteration(metrics: Metrics[]): Metrics[] {
  const byIteration = new Map<number, Metrics>();
  for (const row of metrics) byIteration.set(row.iteration, row);
  return [...byIteration.values()].sort((a, b) => a.iteration - b.iteration);
}

function metricCharts(rows: Metrics[]): MetricChart[] {
  const groups = Math.max(0, ...rows.map((row) => row.learningRates?.length ?? 0));
  const charts: MetricChart[] = [
    { title: "Loss", lines: [{ label: "loss", value: (row) => numeric(row.loss) }] },
    { title: "Grad norm", lines: [{ label: "grad norm", value: (row) => numeric(row.gradNorm) }] },
    {
      title: "Learning rate",
      lines: Array.from({ length: groups }, (_, group) => ({
        label: groups > 1 ? `group ${group}` : "learning rate",
        value: (row: Metrics) => numeric(row.learningRates?.[group]),
      })),
    },
    ...valueNames(rows).map((name) => ({ title: name, lines: [{ label: name, value: (row: Metrics) => numeric(row.values[name]) }] })),
  ];
  // A chart with no number to draw (never recorded, or not a number) is left out.
  return charts.filter((chart) => chart.lines.some((line) => rows.some((row) => line.value(row) !== null)));
}

export default function MetricCharts({ metrics }: { metrics: Metrics[] }) {
  const scheme = useShownScheme();
  const drawn = useMemo(() => {
    const rows = latestPerIteration(metrics);
    const steps = rows.map((row) => row.iteration);
    return metricCharts(rows).map((chart) => ({
      title: chart.title,
      data: {
        steps,
        lines: chart.lines.map((line, slot) => ({
          label: line.label,
          color: seriesColor(slot, scheme),
          width: 2,
          values: rows.map(line.value),
        })),
        bands: [],
      } satisfies ChartData,
      markers: rows.length < MARKED_UNDER,
    }));
  }, [metrics, scheme]);
  if (drawn.length === 0) {
    return (
      <Text size="sm" c="dimmed">
        no metrics recorded yet
      </Text>
    );
  }
  return (
    <SimpleGrid cols={{ base: 1, lg: 2 }}>
      {drawn.map((chart) => (
        <Stack key={chart.title} gap={4} data-metric-chart={chart.title}>
          <Title order={6}>{chart.title}</Title>
          <Chart data={chart.data} label={`${chart.title} over iterations`} axisColor={axisColor(scheme)} xLabel="iteration" markers={chart.markers} />
        </Stack>
      ))}
    </SimpleGrid>
  );
}
