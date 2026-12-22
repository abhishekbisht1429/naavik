/** What a graph renderer is: the one seam between graphs and a drawing
 * library, as `ui/figures/renderers/renderer.ts` is for figures.
 *
 * `NetworkGraph` builds a scene and gives it to a drawing; it never sees
 * the library. Each library is wrapped by one adapter in this folder that
 * implements this interface, and every adapter passes the one conformance
 * suite (`e2e/graphs-conformance.spec.ts`). The adapter lays the dots out
 * (a force simulation: dragging one pulls its neighbours), draws the rings
 * round their groups, lets the reader zoom, pan from anywhere and drag a dot
 * or a ring, makes a hovered dot glow and say its name (nothing else dims),
 * and reports what the reader does. */

import type { Forces, GraphScene } from "../scene";

/** Where a dot is in the drawing: pixels from its top left corner. */
export interface DotAt {
  left: number;
  top: number;
}

/** Where a ring is in the drawing: its middle, in pixels from the drawing's top left corner, and its radius. */
export interface RingAt extends DotAt {
  radius: number;
}

/** A name written on the drawing (a dot's, or a ring's) and the box it takes, in pixels from its top left corner. */
/** A line as it was last drawn, the way it takes (bent round the rings holding neither end), from its source's
 * middle to its target's, in pixels from the drawing's top left corner. */
export interface LineAt {
  source: string;
  target: string;
  points: DotAt[];
}

/** A tagged dot's hexagon as last drawn: where its middle is, its corners' distance from it, its tags' colours in the
 * order its outline shares them out. */
export interface HexagonAt {
  id: string;
  left: number;
  top: number;
  radius: number;
  colours: string[];
  /** Drawn dimmed, with its dot. */
  dimmed: boolean;
}

export interface NameAt {
  text: string;
  /** Whose: a dot's or a ring's, and its id. */
  of: "dot" | "ring";
  id: string;
  /** Written along its ring's arc (else straight). */
  curved: boolean;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Where dots are in the layout (not in the drawing: zoom and pan do not change it), by their ids. */
export type Places = ReadonlyMap<string, { x: number; y: number }>;

/** How a drawing starts. */
export interface DrawingStart {
  /** Where its dots are, from a drawing of them before (`GraphDrawing.places`): one whose dots all have a place moves none. */
  places?: Places;
  /** The first scene is drawn settled, not settling (a graph too large to settle in a moment settles on in sight). */
  settled?: boolean;
}

/** What the controls ask of the drawing. */
export interface GraphDrawingView {
  /** Shows the dots `factor` times as large about the middle (above 1: nearer). */
  zoomBy: (factor: number) => void;
  /** Puts the dot or ring `id` in the middle, as near as it and the dots `near` are all in sight (but never so far
   * that dots are too small to read: some may be out of it); `keepZoom`: as near as it is now. Glides there, unless
   * the reader asked for less motion. Nothing when it is not drawn. */
  focus: (id: string, near: string[], keepZoom?: boolean) => void;
  /** Every dot and ring in sight, from where they are now. */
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
  /** Where the ring `id` is now; null when it is not drawn. */
  whereIsRing: (id: string) => RingAt | null;
  /** Where every dot is in the layout. */
  places: () => Places;
  /** The names written when it was last drawn, and where. */
  namesWritten: () => NameAt[];
  /** The lines when it was last drawn, and the ways they took. */
  linesDrawn: () => LineAt[];
  /** The tagged dots' hexagons when it was last drawn. */
  hexagonsDrawn: () => HexagonAt[];
  /** Called with the dot the pointer is over, and with null when it leaves it. */
  onHover: (listener: (id: string | null) => void) => () => void;
  /** Called when a dot is clicked (its id), or the empty drawing (null); `apart`: with Cmd or Ctrl held. */
  onSelect: (listener: (id: string | null, apart: boolean) => void) => () => void;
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
  mount: (element: HTMLElement, start?: DrawingStart) => GraphDrawing;
}
