/** The renderer conformance page: fixed scenes drawn by any adapter, and a
 * handle (`window.lab`) the conformance spec drives each adapter through
 * (`e2e/figures-conformance.spec.ts`). With `?gallery=<scheme>` it draws
 * every scene with every adapter in that scheme instead, to be looked at. */

import type { Curves } from "../src/api/presentation";
import type { Camera3D, Drawing, PointerAt, Shown2D, View } from "../src/ui/figures/renderers/renderer";
import { ADAPTERS_2D, ADAPTERS_3D } from "../src/ui/figures/renderers/registry";
import type { Scene } from "../src/ui/figures/scene";
import { curvesScene, gridScene, histogramScene, linesScene } from "../src/ui/figures/scenes";
import { figureTheme, type Scheme } from "../src/ui/figures/theme";

function curves(last: number): Curves {
  const bucket = (start: number) => {
    const value = 2 / start + 0.05 * Math.sin(start);
    return { start, count: 1, nonfinite: 0, mean: value, low: value, low_iteration: start, high: value, high_iteration: start,
      first_value: value, first_value_iteration: start, last_value: value, last_value_iteration: start };
  };
  const buckets = Array.from({ length: last }, (_, index) => bucket(index + 1));
  const band = buckets.map((each) => ({ start: each.start, seeds: 2, missing: 0, mean: each.mean, deviation: 0.05, lowest_mean: each.mean - 0.05,
    highest_mean: each.mean + 0.05, low: each.mean - 0.1, high: each.mean + 0.1 }));
  return {
    quantity: "loss", bucket_width: 1, first_iteration: null, last_iteration: null, notes: [], cursor: "",
    lines: [{ session_id: "seed 1", group: "lr=0.1", values: last, nonfinite: 0, buckets, removed: [] },
      { session_id: "alone", group: null, values: last, nonfinite: 0, removed: [],
        buckets: buckets.map((each) => ({ ...each, mean: each.mean! * 1.3, low: each.low! * 1.3, high: each.high! * 1.3, first_value: each.first_value! * 1.3, last_value: each.last_value! * 1.3 })) }],
    bands: [{ group: "lr=0.1", members: 2, buckets: band, removed: [] }],
  };
}

function scenes(scheme: Scheme): Record<string, Scene> {
  const look = { theme: figureTheme(scheme) };
  const rows = 12, columns = 16;
  const values = Array.from({ length: rows * columns }, (_, index) => Math.sin((index % columns) / 3) * Math.cos(Math.floor(index / columns) / 4));
  return {
    curves: curvesScene(curves(100), look),
    "more curves": curvesScene(curves(120), look),
    lines: linesScene([{ name: "y", x: [0, 1, 2, 3, 4, 5], y: [0, 1, 4, 9, null, 25] }], "index", look),
    grid: gridScene({ rows, columns, values, low: -1, high: 1, row_axis: "row", column_axis: "column", row_labels: null, column_labels: null }, look, true),
    bars: histogramScene({ edges: [0, 1, 2, 3, 4, 5], counts: [2, 7, 11, 6, 1], nonfinite: 0 }, look),
  };
}

const lab = document.getElementById("lab") as HTMLElement;
const gallery = new URLSearchParams(location.search).get("gallery") as Scheme | null;

if (gallery) {
  const theme = figureTheme(gallery);
  document.body.style.background = theme.readout.surface;
  document.body.style.color = theme.readout.ink;
  void (async () => {
    for (const [name, load] of Object.entries(ADAPTERS_2D)) {
      const renderer = await load();
      for (const [title, scene] of Object.entries(scenes(gallery))) {
        const heading = document.createElement("div");
        heading.textContent = `${name}: ${title}`;
        const element = document.createElement("div");
        element.style.cssText = "width: 640px; height: 300px";
        lab.append(heading, element);
        renderer.mount(element).draw(scene);
      }
    }
    for (const [name, load] of Object.entries(ADAPTERS_3D)) {
      const renderer = await load();
      const heading = document.createElement("div");
      heading.textContent = `${name}: grid as a surface`;
      const element = document.createElement("div");
      element.style.cssText = "width: 640px; height: 420px";
      lab.append(heading, element);
      renderer.mount(element).draw(scenes(gallery).grid!);
    }
    document.body.dataset.drawn = "true";
  })();
}

/** What the spec drives. */
const handle = {
  adapters: Object.keys(ADAPTERS_2D),
  adapters3D: Object.keys(ADAPTERS_3D),
  scenes: Object.keys(scenes("light")),
  available: false,
  drawing: null as Drawing<View, unknown> | null,
  element: null as HTMLElement | null,
  views: [] as [Shown2D | Camera3D, boolean][],
  pointers: [] as (PointerAt | null)[],
  /** Mounts `adapter`'s drawing: a 2-D one, or with `three` a 3-D one. */
  async mount(adapter: string, three = false) {
    const renderer = three ? await ADAPTERS_3D[adapter]!() : await ADAPTERS_2D[adapter]!();
    handle.available = renderer.available();
    const element = document.createElement("div");
    element.style.cssText = "width: 600px; height: 400px";
    lab.replaceChildren(element);
    handle.element = element;
    handle.views = [];
    handle.pointers = [];
    const drawing = renderer.mount(element) as Drawing<View, Shown2D | Camera3D>;
    drawing.onViewChange((shown, byReader) => handle.views.push([shown, byReader]));
    drawing.onPointer((at) => handle.pointers.push(at));
    handle.drawing = drawing as Drawing<View, unknown>;
  },
  draw(name: string) {
    handle.drawing!.draw(scenes("light")[name]!);
  },
  dispose() {
    handle.drawing!.dispose();
    return handle.element!.childElementCount;
  },
};
(window as unknown as { lab: typeof handle }).lab = handle;
