/** A line chart over steps (uPlot; the only file that knows it): lines,
 * filled bands between two of them, a crosshair whose legend reads every
 * line's value at the step hovered. One y axis. */

import { Text } from "@mantine/core";
import { useEffect, useRef } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";

export interface ChartLine {
  label: string;
  color: string;
  /** Line width in px; 0 draws none (a band's edge). */
  width: number;
  /** One value per step; null where it has none. */
  values: (number | null)[];
  /** Left out of the legend (a band's edge). */
  unlisted?: boolean;
}

export interface ChartBand {
  /** The lines (by index) it fills between. */
  upper: number;
  lower: number;
  fill: string;
}

export interface ChartData {
  steps: number[];
  lines: ChartLine[];
  bands: ChartBand[];
}

const HEIGHT = 280;

function canDraw(): boolean {
  return document.createElement("canvas").getContext("2d") !== null;
}

function options(data: ChartData, width: number, axisColor: string): uPlot.Options {
  const axis = { stroke: axisColor, grid: { stroke: "rgba(128, 128, 128, 0.15)", width: 1 }, ticks: { show: false } };
  return {
    width,
    height: HEIGHT,
    scales: { x: { time: false } },
    axes: [{ ...axis, label: "step" }, axis],
    series: [
      { label: "step" },
      ...data.lines.map((line) => ({ label: line.label, stroke: line.color, width: line.width, spanGaps: true, points: { show: false } })),
    ],
    bands: data.bands.map((band) => ({ series: [band.upper + 1, band.lower + 1] as [number, number], fill: band.fill })),
    hooks: {
      init: [
        (chart: uPlot) => {
          const rows = chart.root.querySelectorAll<HTMLElement>(".u-legend .u-series");
          data.lines.forEach((line, index) => {
            const row = rows[index + 1];
            if (line.unlisted && row) row.style.display = "none";
          });
        },
      ],
    },
  };
}

export function Chart({ data, label, axisColor }: { data: ChartData; label: string; axisColor: string }) {
  const box = useRef<HTMLDivElement>(null);
  const drawable = canDraw();
  useEffect(() => {
    const element = box.current;
    if (!element || !drawable) return;
    const chart = new uPlot(options(data, element.clientWidth || 600, axisColor), [data.steps, ...data.lines.map((line) => line.values)], element);
    const resized = new ResizeObserver(() => chart.setSize({ width: element.clientWidth, height: HEIGHT }));
    resized.observe(element);
    return () => {
      resized.disconnect();
      chart.destroy();
    };
  }, [data, axisColor, drawable]);
  return (
    <figure aria-label={label} style={{ margin: 0 }}>
      {drawable ? (
        <div ref={box} />
      ) : (
        <Text size="sm" c="dimmed">
          this browser cannot draw charts
        </Text>
      )}
    </figure>
  );
}
