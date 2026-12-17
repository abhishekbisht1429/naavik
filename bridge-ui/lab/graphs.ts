/** The graph renderer conformance page: fixed graph scenes drawn by any
 * adapter, and a handle (`window.lab`) the conformance spec drives each
 * adapter through (`e2e/graphs-conformance.spec.ts`). */

import type { DotAt, GraphDrawing } from "../src/ui/graphs/renderers/renderer";
import { GRAPH_ADAPTERS } from "../src/ui/graphs/renderers/registry";
import { DEFAULT_FORCES, type GraphScene, type SceneDot } from "../src/ui/graphs/scene";

const LOOK = { text: "#5f5e5a", line: "rgba(0, 0, 0, 0.08)", surface: "#ffffff" };

function dot(id: string, colour: string, more: Partial<SceneDot> = {}): SceneDot {
  return { id, label: id, shape: "circle", size: 14, colour, hollow: false, ring: null, lit: false, dimmed: false, says: [id], ...more };
}

/** A mission running two sessions that include one shared file, and a launch made from the mission. */
function files(): GraphScene {
  return {
    dots: [dot("mission", "#2a78d6", { shape: "diamond" }), dot("small", "#eb6834"), dot("large", "#eb6834"),
      dot("optimizer", "#1baf7a", { shape: "square" }), dot("launch", "#eda100", { size: 8 })],
    lines: [
      { source: "mission", target: "small", says: "runs", dashed: false, dimmed: false },
      { source: "mission", target: "large", says: "runs", dashed: false, dimmed: false },
      { source: "small", target: "optimizer", says: "includes", dashed: false, dimmed: false },
      { source: "large", target: "optimizer", says: "includes", dashed: false, dimmed: false },
      { source: "launch", target: "mission", says: "launched from", dashed: true, dimmed: false },
    ],
    look: LOOK, forces: DEFAULT_FORCES,
  };
}

/** The same, the search lighting `small` and a missing file added, joined to it. */
function searched(): GraphScene {
  const scene = files();
  return {
    ...scene,
    dots: [...scene.dots.map((each) => ({ ...each, lit: each.id === "small", dimmed: each.id !== "small" })),
      dot("gone", "#e34948", { hollow: true, ring: "#e34948" })],
    lines: [...scene.lines, { source: "small", target: "gone", says: "includes", dashed: false, dimmed: false }],
  };
}

const SCENES: Record<string, () => GraphScene> = { files, searched };
const lab = document.getElementById("lab") as HTMLElement;

/** What the spec drives. */
const handle = {
  adapters: Object.keys(GRAPH_ADAPTERS),
  scenes: Object.keys(SCENES),
  available: false,
  drawing: null as GraphDrawing | null,
  element: null as HTMLElement | null,
  hovered: [] as (string | null)[],
  selected: [] as (string | null)[],
  opened: [] as string[],
  async mount(adapter: string) {
    const renderer = await GRAPH_ADAPTERS[adapter]!();
    handle.available = renderer.available();
    const element = document.createElement("div");
    element.style.cssText = "width: 600px; height: 400px";
    lab.replaceChildren(element);
    handle.element = element;
    handle.hovered = [];
    handle.selected = [];
    handle.opened = [];
    const drawing = renderer.mount(element);
    drawing.onHover((id) => handle.hovered.push(id));
    drawing.onSelect((id) => handle.selected.push(id));
    drawing.onOpen((id) => handle.opened.push(id));
    handle.drawing = drawing;
  },
  draw(name: string) {
    handle.drawing!.draw(SCENES[name]!());
  },
  whereIs(id: string): DotAt | null {
    return handle.drawing!.whereIs(id);
  },
  dispose() {
    handle.drawing!.dispose();
    return handle.element!.childElementCount;
  },
};
(window as unknown as { lab: typeof handle }).lab = handle;
