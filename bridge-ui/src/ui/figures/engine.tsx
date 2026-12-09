/** The chart engine (ECharts): the only file that knows it. It draws an
 * option on a canvas, keeps the reader's view (zoom, pan, hidden series)
 * when the data changes, and takes the view's commands. */

import { BarChart, CustomChart, HeatmapChart, LineChart } from "echarts/charts";
import { DataZoomComponent, GridComponent, LegendComponent, ToolboxComponent, TooltipComponent, VisualMapComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { type Ref, useEffect, useImperativeHandle, useRef } from "react";

echarts.use([BarChart, CustomChart, HeatmapChart, LineChart, DataZoomComponent, GridComponent, LegendComponent,
  ToolboxComponent, TooltipComponent, VisualMapComponent, CanvasRenderer]);

/** What a figure's controls ask of its engine. */
export interface View {
  /** Shows `factor` times as much along each zoomed axis, about the middle (0.5: zoom in). */
  zoomBy: (factor: number) => void;
  /** Everything again. */
  reset: () => void;
  /** Dragging selects the part to zoom to (true), or pans (false). */
  selectToZoom: (active: boolean) => void;
}

interface Zoomed { id?: string; start?: number; end?: number; startValue?: number; endValue?: number }

function zooms(chart: echarts.ECharts): Zoomed[] {
  return ((chart.getOption() as { dataZoom?: Zoomed[] }).dataZoom ?? []).filter((each) => each.id !== "overview");
}

export function Engine({ option, height, view, onShown }: {
  option: echarts.EChartsCoreOption;
  height: number;
  view: Ref<View>;
  /** Told the x range shown whenever the reader changes it. */
  onShown?: (first: number, last: number) => void;
}) {
  const element = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts | null>(null);
  const told = useRef(onShown);
  told.current = onShown;

  useEffect(() => {
    if (!element.current) return;
    const created = echarts.init(element.current, null, { renderer: "canvas" });
    chart.current = created;
    created.on("datazoom", () => {
      const along = zooms(created).find((each) => each.id === "x");
      if (along?.startValue !== undefined && along.endValue !== undefined) told.current?.(along.startValue, along.endValue);
    });
    const resized = new ResizeObserver(() => created.resize());
    resized.observe(element.current);
    return () => {
      resized.disconnect();
      created.dispose();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    // The series are replaced; the zoom, the pan and the legend's choices stay as the reader left them.
    chart.current?.setOption(option, { replaceMerge: ["series"] });
  }, [option]);

  useImperativeHandle(view, () => ({
    zoomBy: (factor) => {
      const drawn = chart.current;
      if (!drawn) return;
      for (const each of zooms(drawn)) {
        if (each.id === "y" && !(each as { zoomOnMouseWheel?: unknown }).zoomOnMouseWheel) continue;
        const [start, end] = [each.start ?? 0, each.end ?? 100];
        const half = Math.min(50, Math.max(0.05, ((end - start) / 2) * factor));
        const middle = Math.min(100 - half, Math.max(half, (start + end) / 2));
        drawn.dispatchAction({ type: "dataZoom", dataZoomId: each.id, start: middle - half, end: middle + half });
      }
    },
    reset: () => {
      for (const each of chart.current ? zooms(chart.current) : []) {
        chart.current?.dispatchAction({ type: "dataZoom", dataZoomId: each.id, start: 0, end: 100 });
      }
    },
    selectToZoom: (active) => {
      chart.current?.dispatchAction({ type: "takeGlobalCursor", key: "dataZoomSelect", dataZoomSelectActive: active });
    },
  }), []);

  return <div ref={element} style={{ width: "100%", height }} />;
}
