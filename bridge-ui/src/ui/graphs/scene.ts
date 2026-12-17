/** A graph as it is to be drawn, said without any drawing library: dots
 * (each a shape, size, colour, label and what it says on hover) and the
 * lines between them. `model.ts` makes one from a graph, its style and
 * what the reader chose; a renderer (`renderers/`) draws it. */

export type DotShape = "circle" | "square" | "diamond" | "triangle";

export interface SceneDot {
  /** The node's id in the graph: what the renderer reports. */
  id: string;
  label: string;
  shape: DotShape;
  /** Its diameter in pixels at the drawing's first zoom. */
  size: number;
  colour: string;
  /** Drawn as an outline only (something missing). */
  hollow: boolean;
  /** A ring round it in this colour (something wrong with it); null: none. */
  ring: string | null;
  /** Lit: matched by the search, or the one selected. Dimmed: everything else while something is lit. */
  lit: boolean;
  dimmed: boolean;
  /** What hovering over it says, a line each. */
  says: string[];
}

export interface SceneLine {
  source: string;
  target: string;
  /** What hovering over it says: the relation, in words. */
  says: string;
  dashed: boolean;
  dimmed: boolean;
}

/** The colours a drawing uses besides its dots'. */
export interface SceneLook {
  text: string;
  line: string;
  /** What a dot's label is written on. */
  surface: string;
}

/** How the dots push and pull each other while they settle. */
export interface Forces {
  /** How hard dots push each other apart. */
  repel: number;
  /** How long a line would be at rest, in pixels. */
  lineLength: number;
  /** How hard every dot is pulled to the middle (0 to 1). */
  centre: number;
}

export const DEFAULT_FORCES: Forces = { repel: 120, lineLength: 60, centre: 0.1 };

export interface GraphScene {
  dots: SceneDot[];
  lines: SceneLine[];
  look: SceneLook;
  forces: Forces;
}
