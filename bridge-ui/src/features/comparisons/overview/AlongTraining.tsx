/** Values along training: a line per series over the checkpoints analysed (their training iterations), drawn by
 * the figure every page draws such lines with (`AcrossFigure`: its read-out, zoom and legend, a band where seeds
 * merge). From two checkpoints on: one value is no line, and is said where the series is listed. */

import type { Across } from "../../../api/presentation";
import { AcrossFigure, FigureHeight } from "../../../ui/figures";
import { stepText } from "./analyses";
import type { Overview } from "./overview";

type Point = Overview["analysed"][number]["points"][number];

export interface AlongLine {
  /** What the series is called: no two alike. */
  name: string;
  points: readonly Point[];
}

/** How tall it is drawn. */
export const ALONG_HEIGHT = 210;

/** Whether `lines` make a chart: some value at two checkpoints or more. */
export function drawnAlong(lines: readonly AlongLine[]): boolean {
  return new Set(lines.flatMap((line) => line.points.map((point) => point.iteration))).size > 1;
}

export function AlongTraining({ lines, quantity, label, heading, detail }: {
  lines: readonly AlongLine[];
  /** What the values are of. */
  quantity: string;
  /** What the figure is called. */
  label: string;
  /** Said above it (and what it is known by), with `detail` in brackets after it. */
  heading?: string;
  detail?: string;
}) {
  if (!drawnAlong(lines)) return null;
  const across: Across = {
    quantity, field: "", x: "iteration", notes: [],
    lines: lines.filter((line) => line.points.length > 0).map((line) => ({
      name: line.name, settings: {},
      points: line.points.map(({ iteration, value }) => ({
        x: iteration, sessions: value.n, mean: value.mean, deviation: value.std ?? null,
        low: value.mean - (value.std ?? 0), high: value.mean + (value.std ?? 0),
      })),
    })),
  };
  return (
    <div aria-label={heading}>
      {heading && <div className="mo-dim" style={{ fontSize: 11.5, marginBottom: 2 }}>{heading}{detail ? ` (${detail})` : ""}</div>}
      <FigureHeight height={ALONG_HEIGHT}><AcrossFigure across={across} label={label} valueName={quantity} drawnAs="lines" /></FigureHeight>
    </div>
  );
}

/** Values along training where they are what the page is scored by: the chart when there is one to draw
 * (`AlongTraining`), else the same in words, so that no other quantity passes for them: one checkpoint is no line
 * (each series' value at it is said), and nothing analysed says so. */
export function AlongOrSaid({ format, ...chart }: Parameters<typeof AlongTraining>[0] & {
  /** A value, as the page writes its scores. */
  format: (value: number) => string;
}) {
  if (drawnAlong(chart.lines)) return <AlongTraining {...chart} />;
  const { lines, quantity } = chart;
  const valued = lines.filter((line) => line.points.length > 0);
  return (
    <div className="mo-dim" role="note" aria-label={chart.heading ?? chart.label} style={{ fontSize: 12 }}>
      {valued.length === 0
        ? `No ${quantity} to draw: not analysed, or its analyses are not fetched here.`
        : `${quantity} at the one checkpoint analysed (${stepText(valued[0]!.points[0]!.iteration)}): ${valued
          .map((line) => `${lines.length > 1 ? `${line.name} ` : ""}${format(line.points[0]!.value.mean)}`).join(", ")} · one checkpoint is no curve.`}
    </div>
  );
}
