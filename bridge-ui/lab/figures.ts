/** The renderer conformance page: fixed scenes drawn by any adapter, and a
 * handle (`window.lab`) the conformance spec drives each adapter through
 * (`e2e/figures-conformance.spec.ts`). With `?gallery=<scheme>` it draws
 * every scene with every adapter in that scheme instead, to be looked at. */

import type { Curves } from "../src/api/presentation";
import type { Camera3D, Drawing, PointerAt, Shown2D, View } from "../src/ui/figures/renderers/renderer";
import { ADAPTERS_2D, ADAPTERS_3D } from "../src/ui/figures/renderers/registry";
import type { Scene } from "../src/ui/figures/scene";
import { curvesScene, gridScene, histogramScene, linesScene, scatterScene } from "../src/ui/figures/scenes";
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

const ROWS = 12, COLUMNS = 16;

/** The grid every adapter draws, 2-D flat and 3-D as a surface. */
function grid(scheme: Scheme): Scene {
  const values = Array.from({ length: ROWS * COLUMNS }, (_, index) => Math.sin((index % COLUMNS) / 3) * Math.cos(Math.floor(index / COLUMNS) / 4));
  return gridScene({ rows: ROWS, columns: COLUMNS, values, low: -1, high: 1, row_axis: "row", column_axis: "column", row_labels: null, column_labels: null },
    { theme: figureTheme(scheme) }, true);
}

/** Points of three classes along a spiral, joined in order. */
function spiral(scheme: Scheme): Scene {
  const at = Array.from({ length: 120 }, (_, index) => index / 8);
  const labels = at.map((_, index) => ["cat", "dog", "bird"][index % 3]!);
  return scatterScene({ x_axis: "pc1", y_axis: "pc2", z_axis: null, x: at.map((t) => t * Math.cos(t)), y: at.map((t) => t * Math.sin(t)), z: null,
    colour_by: "class", labels, label_order: ["cat", "dog", "bird"], shades: null, recorded: at.length, paths: null }, { theme: figureTheme(scheme) }, true);
}

/** A sheet of 41 × 41 points rising and falling, coloured by height: one sits at the middle of its floor. */
const SIDE = 41;
function sheet(scheme: Scheme): Scene {
  const x = Array.from({ length: SIDE * SIDE }, (_, index) => index % SIDE);
  const y = x.map((_, index) => Math.floor(index / SIDE));
  const z = x.map((each, index) => Math.sin(each / 6) * Math.cos(y[index]! / 6));
  return scatterScene({ x_axis: "a", y_axis: "b", z_axis: "height", x, y, z, colour_by: "height", labels: null, label_order: [], shades: z, recorded: x.length, paths: null },
    { theme: figureTheme(scheme) });
}

/** What every 3-D adapter draws. */
function solids(scheme: Scheme): Record<string, Scene> {
  return { grid: grid(scheme), "points in 3-D": sheet(scheme) };
}

function scenes(scheme: Scheme): Record<string, Scene> {
  const look = { theme: figureTheme(scheme) };
  return {
    curves: curvesScene(curves(100), look),
    "more curves": curvesScene(curves(120), look),
    lines: linesScene([{ name: "y", x: [0, 1, 2, 3, 4, 5], y: [0, 1, 4, 9, null, 25] }], "index", look),
    grid: grid(scheme),
    dots: spiral(scheme),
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
      for (const [title, scene] of Object.entries(solids(gallery))) {
        const heading = document.createElement("div");
        heading.textContent = `${name}: ${title}`;
        const element = document.createElement("div");
        element.style.cssText = "width: 640px; height: 420px";
        lab.append(heading, element);
        renderer.mount(element).draw(scene);
      }
    }
    document.body.dataset.drawn = "true";
  })();
}

/** What the spec drives. */
const handle = {
  adapters: Object.keys(ADAPTERS_2D),
  adapters3D: Object.keys(ADAPTERS_3D),
  scenes: Object.keys(scenes("light")),
  solids: Object.keys(solids("light")),
  /** How many points the 3-D sheet has. */
  sheet: SIDE * SIDE,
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
    handle.drawing!.draw({ ...scenes("light"), ...solids("light") }[name]!);
  },
  dispose() {
    handle.drawing!.dispose();
    return handle.element!.childElementCount;
  },
};
(window as unknown as { lab: typeof handle }).lab = handle;
