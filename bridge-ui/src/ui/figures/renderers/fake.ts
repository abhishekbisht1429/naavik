/** A renderer for tests: draws nothing, remembers every scene and view
 * command, and lets a test play the reader (move the view, point at a
 * place). It keeps the renderer contract as the conformance suite checks
 * it of a real one (what is shown, following the latest), zoom aside: a
 * zoom is only remembered. Figures are tested with it, never with a library. */

import { type Scene, xExtent } from "../scene";
import type { Camera3D, Drawing2D, Drawing3D, PointerAt, Renderer2D, Renderer3D, Shown2D } from "./renderer";
import type { Renderers } from "./registry";

export interface FakeDrawing {
  /** Every scene drawn, oldest first. */
  scenes: Scene[];
  /** Every view command, as `zoomBy 0.5`, `reset`, `show 10 20`. */
  commands: string[];
  disposed: boolean;
  /** As if the reader (or a command: `byReader` false) changed what is shown. */
  move: (shown: Shown2D, byReader?: boolean) => void;
  /** As if the pointer were at `at` (null: it left). */
  point: (at: PointerAt | null) => void;
}

/** Renderers that draw nothing (`available` false: as a browser that cannot draw; `available3D` false: one
 * without WebGL), and their drawings, 2-D and 3-D, in the order they were mounted. */
export function fakeRenderers(available = true, available3D = available): { renderers: Renderers; drawings: FakeDrawing[] } {
  const drawings: FakeDrawing[] = [];
  const renderer: Renderer2D = {
    name: "fake",
    dimensions: 2,
    available: () => available,
    mount: (): Drawing2D => {
      const viewListeners = new Set<(shown: Shown2D, byReader: boolean) => void>();
      const pointerListeners = new Set<(at: PointerAt | null) => void>();
      let range: Shown2D | null = null;
      let following: number | null = null;
      let extent: [number, number] | null = null;
      const shows = (shown: Shown2D | null) => {
        range = shown;
        for (const listener of viewListeners) listener(shown ?? { first: extent?.[0] ?? 0, last: extent?.[1] ?? 0 }, false);
      };
      const followed = () => { if (following !== null && extent) shows({ first: Math.max(extent[0], extent[1] - following), last: extent[1] }); };
      const fake: FakeDrawing = {
        scenes: [], commands: [], disposed: false,
        move: (shown, byReader = true) => {
          range = shown;
          if (byReader) following = null;
          for (const listener of viewListeners) listener(shown, byReader);
        },
        point: (at) => { for (const listener of pointerListeners) listener(at); },
      };
      drawings.push(fake);
      return {
        draw: (scene) => {
          fake.scenes.push(scene);
          extent = xExtent(scene);
          followed();
        },
        view: {
          zoomBy: (factor) => { fake.commands.push(`zoomBy ${factor}`); following = null; },
          reset: () => { fake.commands.push("reset"); following = null; shows(null); },
          selectToZoom: (active) => { fake.commands.push(`selectToZoom ${active}`); },
          show: (first, last) => { fake.commands.push(`show ${first} ${last}`); following = null; shows({ first, last }); },
          follow: (width) => { fake.commands.push(`follow ${width}`); following = width; followed(); },
        },
        shown: () => range,
        onViewChange: (listener) => { viewListeners.add(listener); return () => { viewListeners.delete(listener); }; },
        onPointer: (listener) => { pointerListeners.add(listener); return () => { pointerListeners.delete(listener); }; },
        resize: () => {},
        dispose: () => { fake.disposed = true; },
      };
    },
  };
  const renderer3D: Renderer3D = {
    name: "fake 3-D",
    dimensions: 3,
    available: () => available3D,
    mount: (): Drawing3D => {
      const pointerListeners = new Set<(at: PointerAt | null) => void>();
      let camera: Camera3D | null = null;
      const placed = (next: Camera3D | null) => { camera = next; };
      const at = () => camera ?? { azimuth: 40, elevation: 30, distance: 220 };
      const fake: FakeDrawing = {
        scenes: [], commands: [], disposed: false,
        move: () => {},
        point: (where) => { for (const listener of pointerListeners) listener(where); },
      };
      drawings.push(fake);
      return {
        draw: (scene) => { fake.scenes.push(scene); },
        view: {
          zoomBy: (factor) => { fake.commands.push(`zoomBy ${factor}`); placed({ ...at(), distance: at().distance * factor }); },
          reset: () => { fake.commands.push("reset"); placed(null); },
          turn: (azimuthBy, elevationBy) => { fake.commands.push(`turn ${azimuthBy} ${elevationBy}`); placed({ ...at(), azimuth: at().azimuth + azimuthBy, elevation: at().elevation + elevationBy }); },
          viewFrom: (side) => { fake.commands.push(`viewFrom ${side}`); },
          heightBy: (factor) => { fake.commands.push(`heightBy ${factor}`); },
        },
        shown: () => camera,
        onViewChange: () => () => {},
        onPointer: (listener) => { pointerListeners.add(listener); return () => { pointerListeners.delete(listener); }; },
        resize: () => {},
        dispose: () => { fake.disposed = true; },
      };
    },
  };
  return { renderers: { load2D: async () => renderer, load3D: async () => renderer3D }, drawings };
}
