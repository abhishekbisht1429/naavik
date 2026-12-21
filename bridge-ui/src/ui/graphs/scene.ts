/** A graph as it is to be drawn, said without any drawing library: dots
 * (each a size, colour, name and what it says on hover), the lines between
 * them, the rings round groups of dots, how it looks and the forces the
 * dots settle under. `model.ts` makes one from a graph, its style and what
 * the reader chose; a renderer (`renderers/`) draws it. */

export interface SceneDot {
  /** The node's id in the graph: what the renderer reports. */
  id: string;
  /** What it is called in full: said first on hover. */
  label: string;
  /** What is written beside it (short): when `named`, and while it is hovered. */
  name: string;
  /** Its diameter in pixels at the first zoom, as drawn: larger the more lies under it (or, of a kind with no tier, the
   * more lines it has). */
  size: number;
  colour: string;
  /** Drawn with a dashed ring (something missing). */
  dashed: boolean;
  /** The colour of a small dot at its middle (a launch's state); two: its left half's and its right half's (a launch
   * partly failed); null: none. */
  centreDot: string | readonly [string, string] | null;
  /** Something is wrong with it: circled in the look's `wrong` colour. */
  wrong: boolean;
  /** Lit: matched by the search, or the one selected. Dimmed: everything else while the search lights some. */
  lit: boolean;
  dimmed: boolean;
  /** The dot of the page the reader is at (a light goes out from it), or of one they have been at (it glows). */
  mark?: "here" | "visited";
  /** Its name is written beside it (all names asked for, or lit). */
  named: boolean;
  /** Its name is left out where it would be written over another name or a dot that has one. */
  nameGivesWay?: boolean;
  /** What hovering over it says, a line each. */
  says: string[];
  /** The band it is pulled into, 0 the top (Tiers); null: none. */
  tier: number | null;
  /** The rings it is in (their ids), outermost first. */
  rings: string[];
}

export interface SceneLine {
  source: string;
  target: string;
  /** What hovering over it says: the relation, in words. */
  says: string;
  dashed: boolean;
  dimmed: boolean;
}

/** A ring round a group of dots: those whose `rings` name it. */
export interface SceneRing {
  id: string;
  /** Written along its top. */
  name: string;
  colour: string;
  /** The ring it is inside; null: an outermost one. */
  parent: string | null;
  /** The ring of the page the reader is at: it glows. */
  mark?: "here";
}

/** The colours a drawing uses besides its dots' and rings'. */
export interface SceneLook {
  /** What everything is drawn on. */
  background: string;
  text: string;
  line: string;
  /** What hover's words are written on. */
  surface: string;
  /** The circle round a dot something is wrong with. */
  wrong: string;
}

/** How the dots push and pull each other while they settle: every pull is soft (0 turns it off). */
export interface Forces {
  /** How hard dots push each other apart. */
  repel: number;
  /** How long a line would be at rest, in pixels, between the dots' edges. */
  lineLength: number;
  /** How hard every dot is pulled to the middle (0 to 1). */
  centre: number;
  /** How hard each dot pulls every other, for each of its lines (gravity: big dots pull most). */
  pullOfBigDots: number;
  /** How hard a dot is pulled to the middle of its ring, and rings pushed apart (0 to 1). */
  pullToRing: number;
  /** How hard a dot is pulled into its tier's band (0 to 1). */
  pullToTier: number;
  /** The room each dot keeps round itself past its edge, in pixels: dots spread, and their rings grow, with it. */
  space: number;
}

export const DEFAULT_FORCES: Forces = { repel: 120, lineLength: 40, centre: 0.3, pullOfBigDots: 8, pullToRing: 0.5, pullToTier: 0.5, space: 6 };

/** How a graph is laid out: `plane`, its dots settling under forces (tiers as rows, when on); `disk`, in a Poincaré
 * disk (tiers as bands round the middle; a click brings a dot to the middle). */
export type GraphLayout = "plane" | "disk";

/** How the plane lays tiers out: `rows`, each ring's (and the graph's) tiers in rows down it; `circles`, on circles
 * round its middle, the first tier in the middle. */
export const TIERS_AS = ["rows", "circles"] as const;
export type TiersAs = (typeof TIERS_AS)[number];

export interface GraphScene {
  dots: SceneDot[];
  lines: SceneLine[];
  rings: SceneRing[];
  look: SceneLook;
  forces: Forces;
  /** How the plane lays tiers out (rows when not given). */
  tiersAs?: TiersAs;
}
