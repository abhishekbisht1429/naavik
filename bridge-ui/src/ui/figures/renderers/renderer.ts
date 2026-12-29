/** What a renderer is: the one seam between figures and a drawing library.
 *
 * A figure builds a scene and gives it to a drawing; it never sees the
 * library. Each library is wrapped by one adapter in this folder that
 * implements this interface, and every adapter passes the same conformance
 * suite (`e2e/figures-conformance.spec.ts`), so one can replace another
 * without a figure changing. The figure draws its own controls, legend and
 * read-out; a renderer draws the scene and reports what the reader does. */

import type { Scene } from "../scene";

/** What every figure's controls ask of what it shows. */
export interface View {
  /** Shows `factor` times as much along each zoomed axis, about the middle (0.5: zoom in). */
  zoomBy: (factor: number) => void;
  /** Everything again. */
  reset: () => void;
}

/** A 2-D drawing's view. */
export interface View2D extends View {
  /** Dragging selects the part to zoom to (true), or pans (false). */
  selectToZoom: (active: boolean) => void;
  /** Shows x from `first` to `last` (values of x, not shares of the range); it stays there as the scene grows. */
  show: (first: number, last: number) => void;
  /** Keeps the last `width` of x shown, moving with every scene drawn after (null: stays where it is). A reader's
   * own zoom or pan stops it, and so does any other command that moves the view. */
  follow: (width: number | null) => void;
}

/** Where a 3-D drawing is looked at from: degrees round (0: from the front) and up (90: from above), and how far. */
export interface Camera3D {
  azimuth: number;
  elevation: number;
  distance: number;
}

/** A 3-D drawing's view. `zoomBy` moves the camera nearer (below 1) or further. */
export interface View3D extends View {
  /** Turns the camera by degrees round and up. */
  turn: (azimuthBy: number, elevationBy: number) => void;
  /** Looks from straight above, the front or the side. */
  viewFrom: (side: "above" | "front" | "side") => void;
  /** Draws the heights `factor` times as tall as now. */
  heightBy: (factor: number) => void;
}

/** The x range a 2-D drawing shows. */
export interface Shown2D {
  first: number;
  last: number;
}

/** Where the pointer is over a drawing, and what is under it.
 * `left` and `top`: pixels from the drawing's top left corner.
 * 2-D: `x`, `y`, the values there (a category axis: the index); absent off the plot.
 * 3-D: `part`, the id of the part under it, and `index`, which of its values (a grid's: row × columns + column). */
export interface PointerAt {
  left: number;
  top: number;
  x?: number;
  y?: number;
  part?: string;
  index?: number;
}

/** A scene drawn into an element. */
export interface Drawing<V extends View, Shown> {
  /** Draws `scene` in place of the one drawn; the reader's zoom and pan stay. */
  draw: (scene: Scene) => void;
  view: V;
  /** What is shown now: null while it is everything (nothing zoomed into; in 3-D, the camera where it starts). */
  shown: () => Shown | null;
  /** Called whenever what is shown changes: `byReader` true when the reader did it, false for a view command. */
  onViewChange: (listener: (shown: Shown, byReader: boolean) => void) => () => void;
  /** Called as the pointer moves over the drawing, and with null when it leaves. */
  onPointer: (listener: (at: PointerAt | null) => void) => () => void;
  /** Draws again at the element's size. */
  resize: () => void;
  /** Leaves the element as it was. */
  dispose: () => void;
}

/** A drawing library, wrapped. */
export interface Renderer<V extends View, Shown> {
  /** Which library: said in tests and the conformance page, never to a reader. */
  name: string;
  dimensions: 2 | 3;
  /** Whether this browser can draw with it (a canvas; WebGL for 3-D). */
  available: () => boolean;
  mount: (element: HTMLElement) => Drawing<V, Shown>;
}

export type Renderer3D = Renderer<View3D, Camera3D>;
export type Drawing3D = Drawing<View3D, Camera3D>;
export type Renderer2D = Renderer<View2D, Shown2D>;
export type Drawing2D = Drawing<View2D, Shown2D>;
