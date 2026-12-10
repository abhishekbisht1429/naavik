/** A renderer for tests: draws nothing, remembers every scene and view
 * command, and lets a test play the reader (move the view, point at a
 * place). Figures are tested with it, never with a library. */

import type { Scene } from "../scene";
import type { Drawing2D, PointerAt, Renderer2D, Shown2D } from "./renderer";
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

/** Renderers that draw nothing (`available` false: as a browser that cannot draw), and their drawings. */
export function fakeRenderers(available = true): { renderers: Renderers; drawings: FakeDrawing[] } {
  const drawings: FakeDrawing[] = [];
  const renderer: Renderer2D = {
    name: "fake",
    dimensions: 2,
    available: () => available,
    mount: (): Drawing2D => {
      const viewListeners = new Set<(shown: Shown2D, byReader: boolean) => void>();
      const pointerListeners = new Set<(at: PointerAt | null) => void>();
      let range: Shown2D | null = null;
      const fake: FakeDrawing = {
        scenes: [], commands: [], disposed: false,
        move: (shown, byReader = true) => {
          range = shown;
          for (const listener of viewListeners) listener(shown, byReader);
        },
        point: (at) => { for (const listener of pointerListeners) listener(at); },
      };
      drawings.push(fake);
      return {
        draw: (scene) => { fake.scenes.push(scene); },
        view: {
          zoomBy: (factor) => { fake.commands.push(`zoomBy ${factor}`); },
          reset: () => { fake.commands.push("reset"); range = null; },
          selectToZoom: (active) => { fake.commands.push(`selectToZoom ${active}`); },
          show: (first, last) => { fake.commands.push(`show ${first} ${last}`); range = { first, last }; },
          follow: (width) => { fake.commands.push(`follow ${width}`); },
        },
        shown: () => range,
        onViewChange: (listener) => { viewListeners.add(listener); return () => { viewListeners.delete(listener); }; },
        onPointer: (listener) => { pointerListeners.add(listener); return () => { pointerListeners.delete(listener); }; },
        resize: () => {},
        dispose: () => { fake.disposed = true; },
      };
    },
  };
  return { renderers: { load2D: async () => renderer }, drawings };
}
