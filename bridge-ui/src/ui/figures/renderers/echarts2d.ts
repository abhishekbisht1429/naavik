/** The 2-D renderer, wrapping ECharts: a scene as ECharts' option, the
 * reader's zoom and pan kept across scenes, and what the reader does
 * reported in the scene's terms. The only file that knows ECharts. */

import { BarChart, CustomChart, HeatmapChart, LineChart, ScatterChart } from "echarts/charts";
import { DataZoomComponent, GridComponent, ToolboxComponent, TooltipComponent, VisualMapComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";

import { valueText } from "../../format";
import { pathsOf, type Scene, type SceneAxis, type SceneLook, type ScenePart, xExtent } from "../scene";
import { canvasDrawn } from "../../canvas";
import type { Drawing2D, PointerAt, Renderer2D, Shown2D } from "./renderer";

echarts.use([BarChart, CustomChart, HeatmapChart, LineChart, ScatterChart, DataZoomComponent, GridComponent, ToolboxComponent,
  TooltipComponent, VisualMapComponent, CanvasRenderer]);

function axis(given: SceneAxis, look: SceneLook) {
  const text = { axisLine: { lineStyle: { color: look.text } }, nameTextStyle: { color: look.text }, nameLocation: "middle" };
  if (given.scale === "category") {
    return {
      ...text, type: "category", name: given.name, nameGap: 28, data: given.labels ?? [], inverse: given.reversed ?? false,
      axisLabel: { color: look.text }, splitArea: { show: false },
    };
  }
  return {
    ...text, type: given.scale === "log" ? "log" : "value", name: given.name, nameGap: 30, scale: given.min === undefined,
    min: given.min, max: given.max, inverse: given.reversed ?? false, ...(given.whole ? { minInterval: 1 } : {}),
    axisLabel: { color: look.text, formatter: (value: number) => valueText(value) },
    splitLine: { lineStyle: { color: look.grid, type: "solid" } },
  };
}

/** `#rrggbb` at `alpha`, as rgba(). */
function faded(colour: string, alpha: number): string {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function series(part: ScenePart, look: SceneLook): object[] {
  switch (part.kind) {
    case "line":
      return [{
        id: part.id, name: part.name, type: "line", data: part.points, connectNulls: false, z: part.readOut ? 3 : 2,
        showSymbol: part.marked || !part.joined, symbolSize: part.joined ? 6 : 8,
        lineStyle: { width: part.joined ? part.width : 0, color: part.colour }, itemStyle: { color: part.colour },
        emphasis: { disabled: true },
      }];
    case "band": {
      // The lower edge, and stacked on it the distance to the upper one, filled: only the second is seen.
      const hidden = { type: "line", stack: part.id, showSymbol: false, silent: true, lineStyle: { opacity: 0 }, emphasis: { disabled: true } };
      return [
        { ...hidden, id: `${part.id}:lower`, name: part.name, data: part.x.map((at, index) => [at, part.lower[index]]) },
        { ...hidden, id: `${part.id}:upper`, name: part.name, areaStyle: { color: faded(part.colour, part.opacity) },
          data: part.x.map((at, index) => [at, (part.upper[index] as number) - (part.lower[index] as number)]) },
      ];
    }
    case "grid": {
      const data: [number, number, number][] = [];
      part.values.forEach((value, index) => {
        if (value !== null) data.push([index % part.columns, Math.floor(index / part.columns), value]);
      });
      return [{
        id: part.id, name: part.name, type: "heatmap", data, progressive: 20000,
        emphasis: { itemStyle: { borderColor: look.text, borderWidth: 1 } },
        itemStyle: { borderColor: look.surface, borderWidth: part.gaps ? 1 : 0 },
      }];
    }
    case "bars": {
      const bars = part.counts.map((count, bin) => [part.edges[bin] as number, part.edges[bin + 1] as number, count]);
      return [{
        id: part.id, name: part.name, type: "custom", data: bars, encode: { x: [0, 1], y: 2 }, clip: true,
        renderItem: (_: unknown, api: { value: (index: number) => number; coord: (point: [number, number]) => [number, number] }) => {
          const [left, top] = api.coord([api.value(0), api.value(2)]);
          const [right, bottom] = api.coord([api.value(1), 0]);
          const gap = Math.min(1, (right - left) / 4);
          return {
            type: "rect", shape: { x: left + gap, y: top, width: Math.max(right - left - 2 * gap, 1), height: bottom - top, r: [2, 2, 0, 0] },
            style: { fill: part.colour }, emphasis: { style: { fill: faded(part.colour, 0.75) } },
          };
        },
      }];
    }
    case "spans": {
      // Marks along the bottom edge (in pixels: the y axis's values say nothing of them), a stretch of no
      // finite value shaded the figure's height too. Only x is encoded: they do not move the y axis.
      type Area = { x: number; y: number; width: number; height: number };
      return [{
        id: part.id, name: part.name, type: "custom", silent: true, clip: true, z: 1,
        data: part.spans.map((span) => [span.first, span.last + 1]), encode: { x: [0, 1] },
        renderItem: (params: { coordSys: Area; dataIndex: number }, api: { value: (index: number) => number; coord: (point: [number, number]) => [number, number] }) => {
          const area = params.coordSys;
          const [left] = api.coord([api.value(0), 1]);
          const [right] = api.coord([api.value(1), 1]);
          const width = Math.max(right - left, 2);
          const mark = { type: "rect", shape: { x: left, y: area.y + area.height - 6, width, height: 6 }, style: { fill: part.colour } };
          return part.spans[params.dataIndex]?.none ? { type: "group", children: [
            { type: "rect", shape: { x: left, y: area.y, width, height: area.height }, style: { fill: faded(part.colour, 0.12) } }, mark,
          ] } : mark;
        },
      }];
    }
    case "dots": {
      const path = part.joined ? pathsOf(part).filter((indices) => indices.length > 1).map((indices, slot) => ({
        id: `${part.id}:path:${slot}`, name: part.name, type: "line", data: indices.map((index) => part.points[index]), showSymbol: false, silent: true, z: 1,
        lineStyle: { width: 1, color: part.colour, opacity: 0.5 }, emphasis: { disabled: true },
      })) : [];
      const data = part.colours ? part.points.map((point, index) => ({ value: point, itemStyle: { color: part.colours![index] } })) : part.points;
      return [...path, {
        id: part.id, name: part.name, type: "scatter", data, symbolSize: 6, z: 2, itemStyle: { color: part.colour, opacity: 0.85 },
        large: !part.colours && part.points.length > 5000, emphasis: { scale: 1.6 },
      }];
    }
  }
}

/** Wheel zooms and dragging pans along x (with shift, along y), or along both. */
function zooms(scene: Scene) {
  const both = scene.zoom === "both";
  return [
    // Kept by value: a range zoomed into stays on the same x as the scene grows.
    { id: "x", type: "inside", xAxisIndex: 0, filterMode: both ? "none" : "filter", rangeMode: ["value", "value"] },
    { id: "y", type: "inside", yAxisIndex: 0, filterMode: "none", zoomOnMouseWheel: both ? true : "shift", moveOnMouseMove: both ? true : "shift" },
    ...(scene.overview ? [{ id: "overview", type: "slider", xAxisIndex: 0, height: 18, bottom: 6, showDetail: false, brushSelect: false,
      rangeMode: ["value", "value"] }] : []),
  ];
}

/** The scene as ECharts' option. The read-out is the figure's: ECharts only draws the pointer's line or the
 * cell under it. */
export function optionOf(scene: Scene): echarts.EChartsCoreOption {
  const grid = scene.parts.find((part) => part.kind === "grid");
  return {
    animation: false,
    grid: { left: 60, right: 20, top: 14, bottom: scene.overview ? 72 : 44 },
    tooltip: scene.readOut === "along x"
      ? { trigger: "axis", showContent: false, axisPointer: { type: "line", lineStyle: { color: scene.look.text, width: 1, type: "solid" } } }
      : { trigger: "item", showContent: false },
    toolbox: { show: true, left: -200, feature: { dataZoom: { yAxisIndex: scene.zoom === "both" ? undefined : "none" } } },
    dataZoom: zooms(scene),
    xAxis: axis(scene.axes.x, scene.look),
    yAxis: axis(scene.axes.y, scene.look),
    ...(grid && grid.kind === "grid"
      ? { visualMap: { show: false, min: grid.low, max: grid.high, inRange: { color: grid.colours } } }
      : {}),
    series: scene.parts.flatMap((part) => series(part, scene.look)),
  };
}

interface Zoomed { id?: string; start?: number; end?: number; startValue?: number; endValue?: number }

function zoomsOf(chart: echarts.ECharts): Zoomed[] {
  return ((chart.getOption() as { dataZoom?: Zoomed[] }).dataZoom ?? []).filter((each) => each.id !== "overview");
}

function mount(element: HTMLElement): Drawing2D {
  const chart = echarts.init(element, null, { renderer: "canvas" });
  const viewListeners = new Set<(shown: Shown2D, byReader: boolean) => void>();
  const pointerListeners = new Set<(at: PointerAt | null) => void>();
  let commanding = false;
  let range: Shown2D | null = null;
  let following: number | null = null;
  let extent: [number, number] | null = null;
  const show = (first: number, last: number) => command(() => {
    chart.dispatchAction({ type: "dataZoom", dataZoomId: "x", startValue: first, endValue: last });
  });
  const followed = () => {
    if (following !== null && extent !== null) show(Math.max(extent[0], extent[1] - following), extent[1]);
  };
  const command = (act: () => void) => {
    commanding = true;
    try { act(); } finally { commanding = false; }
  };

  chart.on("datazoom", () => {
    const along = zoomsOf(chart).find((each) => each.id === "x");
    if (along?.startValue === undefined || along.endValue === undefined) return;
    range = (along.start ?? 0) <= 0 && (along.end ?? 100) >= 100 ? null : { first: along.startValue, last: along.endValue };
    if (!commanding) following = null;
    for (const listener of viewListeners) listener({ first: along.startValue, last: along.endValue }, !commanding);
  });
  const zr = chart.getZr();
  zr.on("mousemove", (event: { offsetX: number; offsetY: number }) => {
    const pixel = [event.offsetX, event.offsetY];
    const at: PointerAt = { left: event.offsetX, top: event.offsetY };
    if (chart.containPixel("grid", pixel)) {
      const [x, y] = chart.convertFromPixel("grid", pixel) as [number, number];
      at.x = x;
      at.y = y;
    }
    for (const listener of pointerListeners) listener(at);
  });
  zr.on("globalout", () => { for (const listener of pointerListeners) listener(null); });

  return {
    draw: (scene) => {
      // The series and axes are replaced; the zoom and the pan stay as the reader left them.
      chart.setOption(optionOf(scene), { replaceMerge: ["series", "visualMap"] });
      extent = xExtent(scene);
      followed();
    },
    view: {
      zoomBy: (factor) => command(() => {
        following = null;
        for (const each of zoomsOf(chart)) {
          if (each.id === "y" && !(each as { zoomOnMouseWheel?: unknown }).zoomOnMouseWheel) continue;
          const [start, end] = [each.start ?? 0, each.end ?? 100];
          const half = Math.min(50, Math.max(0.05, ((end - start) / 2) * factor));
          const middle = Math.min(100 - half, Math.max(half, (start + end) / 2));
          chart.dispatchAction({ type: "dataZoom", dataZoomId: each.id, start: middle - half, end: middle + half });
        }
      }),
      reset: () => command(() => {
        following = null;
        for (const each of zoomsOf(chart)) chart.dispatchAction({ type: "dataZoom", dataZoomId: each.id, start: 0, end: 100 });
      }),
      selectToZoom: (active) => {
        chart.dispatchAction({ type: "takeGlobalCursor", key: "dataZoomSelect", dataZoomSelectActive: active });
      },
      show: (first, last) => {
        following = null;
        show(first, last);
      },
      follow: (width) => {
        following = width;
        followed();
      },
    },
    shown: () => range,
    onViewChange: (listener) => { viewListeners.add(listener); return () => viewListeners.delete(listener); },
    onPointer: (listener) => { pointerListeners.add(listener); return () => pointerListeners.delete(listener); },
    resize: () => chart.resize(),
    dispose: () => {
      viewListeners.clear();
      pointerListeners.clear();
      chart.dispose();
    },
  };
}

export const echarts2d: Renderer2D = { name: "echarts", dimensions: 2, available: canvasDrawn, mount };
