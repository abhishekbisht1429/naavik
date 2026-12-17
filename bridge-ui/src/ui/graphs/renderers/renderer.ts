/** What a graph renderer is: the one seam between graphs and a drawing
 * library, as `ui/figures/renderers/renderer.ts` is for figures.
 *
 * `NetworkGraph` builds a scene and gives it to a drawing; it never sees
 * the library. Each library is wrapped by one adapter in this folder that
 * implements this interface, and every adapter passes the one conformance
 * suite (`e2e/graphs-conformance.spec.ts`). The adapter lays the dots out
 * (a force simulation: dragging one pulls its neighbours), lets the reader
 * zoom, pan and drag, lights a hovered dot with its lines and neighbours,
 * and reports what the reader does. */

import type { Forces, GraphScene } from "../scene";

/** Where a dot is in the drawing: pixels from its top left corner. */
export interface DotAt {
  left: number;
  top: number;
}

/** What the controls ask of the drawing. */
export interface GraphDrawingView {
  /** Shows the dots `factor` times as large about the middle (above 1: nearer). */
  zoomBy: (factor: number) => void;
  /** Every dot in sight again, at the first zoom. */
  reset: () => void;
  /** Settles the dots again with these forces, from where they are. */
  setForces: (forces: Forces) => void;
  /** Lays every dot out again from the start, the settling shown. */
  relayout: () => void;
}

/** A graph scene drawn into an element. */
export interface GraphDrawing {
  /** Draws `scene` in place of the one drawn: a dot drawn before stays where it is, and the zoom and pan stay. */
  draw: (scene: GraphScene) => void;
  view: GraphDrawingView;
  /** Where the dot `id` is now; null when it is not drawn. */
  whereIs: (id: string) => DotAt | null;
  /** Called with the dot the pointer is over, and with null when it leaves it. */
  onHover: (listener: (id: string | null) => void) => () => void;
  /** Called when a dot is clicked (its id), or the empty drawing (null). */
  onSelect: (listener: (id: string | null) => void) => () => void;
  /** Called when a dot is double-clicked. */
  onOpen: (listener: (id: string) => void) => () => void;
  /** Draws again at the element's size. */
  resize: () => void;
  /** Leaves the element as it was. */
  dispose: () => void;
}

/** A drawing library, wrapped. */
export interface GraphRenderer {
  /** Which library: said in tests and the conformance page, never to a reader. */
  name: string;
  /** Whether this browser can draw with it (a canvas). */
  available: () => boolean;
  mount: (element: HTMLElement) => GraphDrawing;
}
