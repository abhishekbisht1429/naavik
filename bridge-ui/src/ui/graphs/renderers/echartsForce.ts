/** The graph renderer, wrapping ECharts' force layout: a scene as a graph
 * series whose dots settle under forces, are dragged (pulling their
 * neighbours), zoomed and panned; a hovered dot lit with its lines and
 * neighbours, the rest dimmed; what the reader does reported by dot id.
 * The only file that knows ECharts' graphs. A dot keeps its place across
 * scenes: ECharts lays out again from where each dot with the same id was. */

import { GraphChart } from "echarts/charts";
import { TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";

import { canvasDrawn } from "../../canvas";
import type { DotShape, Forces, GraphScene, SceneDot } from "../scene";
import type { GraphDrawing, GraphRenderer } from "./renderer";

echarts.use([GraphChart, TooltipComponent, CanvasRenderer]);

const SYMBOLS: Record<DotShape, string> = { circle: "circle", square: "rect", diamond: "diamond", triangle: "triangle" };
/** How much of a dimmed dot or line is seen. */
const DIMMED = 0.15;

function forceOf(forces: Forces) {
  return { repulsion: forces.repel, edgeLength: forces.lineLength, gravity: forces.centre, layoutAnimation: true, friction: 0.2 };
}

function dotOf(dot: SceneDot) {
  const border = dot.ring ?? (dot.hollow ? dot.colour : dot.lit ? "#ffffff" : undefined);
  return {
    id: dot.id, name: dot.id, symbol: SYMBOLS[dot.shape], symbolSize: dot.size,
    itemStyle: {
      color: dot.hollow ? "transparent" : dot.colour, opacity: dot.dimmed ? DIMMED : 1,
      borderColor: border, borderWidth: border === undefined ? 0 : dot.ring || dot.lit ? 3 : 2,
    },
    label: { formatter: dot.label, opacity: dot.dimmed ? DIMMED : 1 },
  };
}

function optionOf(scene: GraphScene, series: string) {
  const says = new Map(scene.dots.map((dot) => [dot.id, dot.says]));
  const lineSays = new Map(scene.lines.map((line) => [`${line.source}\u0000${line.target}`, line.says]));
  return {
    tooltip: {
      confine: true,
      formatter: (params: { dataType?: string; data: { id?: string; source?: string; target?: string } }) => {
        const lines = params.dataType === "node"
          ? says.get(params.data.id ?? "") ?? []
          : [lineSays.get(`${params.data.source}\u0000${params.data.target}`) ?? ""];
        return lines.map((line) => echarts.format.encodeHTML(line)).join("<br/>");
      },
    },
    series: [{
      id: series, type: "graph", layout: "force", roam: true, draggable: true, force: forceOf(scene.forces),
      emphasis: { focus: "adjacency", lineStyle: { width: 2, opacity: 1 } },
      blur: { itemStyle: { opacity: DIMMED }, lineStyle: { opacity: 0.05 }, label: { opacity: DIMMED } },
      label: { show: true, position: "right", color: scene.look.text, fontSize: 11 },
      labelLayout: { hideOverlap: true },
      edgeSymbol: ["none", "arrow"], edgeSymbolSize: 5,
      lineStyle: { color: scene.look.text, opacity: 0.35, width: 1 },
      data: scene.dots.map(dotOf),
      links: scene.lines.map((line) => ({
        source: line.source, target: line.target,
        lineStyle: { type: line.dashed ? "dashed" : "solid", opacity: line.dimmed ? 0.05 : 0.35 },
      })),
    }],
  };
}

interface GraphSeriesView { getData: () => { indexOfName: (name: string) => number; getItemLayout: (index: number) => number[] | undefined } }

function mount(element: HTMLElement): GraphDrawing {
  const chart = echarts.init(element, null, { renderer: "canvas" });
  const listeners = { hover: new Set<(id: string | null) => void>(), select: new Set<(id: string | null) => void>(),
    open: new Set<(id: string) => void>() };
  // A new series id lays every dot out from the start: ECharts keeps the places of the series it has.
  let layouts = 0;
  let series = "graph-0";
  let last: GraphScene | null = null;
  const tell = <T>(set: Set<(value: T) => void>, value: T) => { for (const listener of set) listener(value); };
  const nodeId = (params: { dataType?: string; data?: { id?: string } }) => (params.dataType === "node" ? params.data?.id ?? null : null);
  chart.on("mouseover", (params) => { const id = nodeId(params as never); if (id) tell(listeners.hover, id); });
  chart.on("mouseout", (params) => { if (nodeId(params as never)) tell(listeners.hover, null); });
  chart.on("click", (params) => { const id = nodeId(params as never); if (id) tell(listeners.select, id); });
  chart.on("dblclick", (params) => { const id = nodeId(params as never); if (id) tell(listeners.open, id); });
  chart.getZr().on("click", (event: { target?: unknown }) => { if (!event.target) tell(listeners.select, null); });
  const zoom = () => ((chart.getOption() as { series?: { zoom?: number }[] }).series?.[0]?.zoom ?? 1);

  return {
    draw: (scene) => {
      last = scene;
      chart.setOption(optionOf(scene, series), { replaceMerge: ["series"] });
    },
    view: {
      zoomBy: (factor) => chart.setOption({ series: [{ id: series, zoom: zoom() * factor }] }),
      reset: () => chart.setOption({ series: [{ id: series, zoom: 1, center: null }] }),
      setForces: (forces) => {
        if (last) last = { ...last, forces };
        chart.setOption({ series: [{ id: series, force: forceOf(forces) }] });
      },
      relayout: () => {
        layouts += 1;
        series = `graph-${layouts}`;
        if (last) chart.setOption(optionOf(last, series), { replaceMerge: ["series"] });
      },
    },
    whereIs: (id) => {
      // ECharts says where a laid-out node is only through its model (typed private): the conformance suite
      // (`e2e/graphs-conformance.spec.ts`) checks this still answers after an upgrade.
      const model = (chart as unknown as { getModel: () => { getSeriesByIndex: (index: number) => GraphSeriesView | undefined } })
        .getModel().getSeriesByIndex(0);
      const data = model?.getData();
      const index = data?.indexOfName(id) ?? -1;
      const layout = index < 0 ? undefined : data?.getItemLayout(index);
      if (!layout) return null;
      const [left, top] = chart.convertToPixel({ seriesIndex: 0 }, layout as number[]) as number[];
      return left === undefined || top === undefined ? null : { left, top };
    },
    onHover: (listener) => { listeners.hover.add(listener); return () => { listeners.hover.delete(listener); }; },
    onSelect: (listener) => { listeners.select.add(listener); return () => { listeners.select.delete(listener); }; },
    onOpen: (listener) => { listeners.open.add(listener); return () => { listeners.open.delete(listener); }; },
    resize: () => chart.resize(),
    dispose: () => {
      for (const set of Object.values(listeners)) set.clear();
      chart.dispose();
    },
  };
}

export const echartsForce: GraphRenderer = { name: "echarts", available: canvasDrawn, mount };
