/** A chart drawn by ECharts from its option (for what uPlot does not draw:
 * heatmaps, histograms). Only the parts used are registered. */

import { Text } from "@mantine/core";
import { BarChart, HeatmapChart, LineChart } from "echarts/charts";
import { DataZoomComponent, GridComponent, LegendComponent, TooltipComponent, VisualMapComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { useEffect, useRef, useState } from "react";

import { canvasDrawn } from "./canvas";

echarts.use([BarChart, HeatmapChart, LineChart, DataZoomComponent, GridComponent, LegendComponent, TooltipComponent,
  VisualMapComponent, CanvasRenderer]);

export function EChart({ option, label, height = 360 }: { option: echarts.EChartsCoreOption; label: string; height?: number }) {
  const element = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts | null>(null);
  const [drawn] = useState(canvasDrawn);

  useEffect(() => {
    if (!drawn || !element.current) return;
    const created = echarts.init(element.current, null, { renderer: "canvas" });
    chart.current = created;
    const resized = new ResizeObserver(() => created.resize());
    resized.observe(element.current);
    return () => {
      resized.disconnect();
      created.dispose();
      chart.current = null;
    };
  }, [drawn]);

  useEffect(() => {
    chart.current?.setOption(option, { notMerge: true });
  }, [option]);

  if (!drawn) return <Text size="sm" c="dimmed" role="img" aria-label={label}>this browser cannot draw charts</Text>;
  return <div ref={element} role="img" aria-label={label} style={{ width: "100%", height }} />;
}
