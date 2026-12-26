/** The sizes of a tree's look (the mission overview's tree, wherever a tree is drawn) and where its columns and rows
 * are: a column line per depth, the root's first; each depth's labels centred on its line (the root's name left of
 * its ring). Columns of one width (`evenColumns`: a tree fitted to its panel) or each as wide as asked
 * (`bandColumns`: as wide as its labels, or as it was made). Pure. */

/** A row's height, and the strip of headings'. */
export const ROW = 34;
export const HEADER = 34;
/** A node's dot and the root's ring (radii). */
export const NODE_RADIUS = 3.6;
export const ROOT_RADIUS = 9;
/** The sizes of a value's label, a heading and the root's name (px), and where a heading is written down its strip. */
export const LABEL_SIZE = 10.5;
export const HEADING_SIZE = 11.5;
export const HEADING_BASELINE = 20;
export const ROOT_SIZE = 11.5;
export const MONO = "var(--mantine-font-family-monospace)";
/** About how wide a character is, for its size: of the values' monospace font, and of the headings' own. */
export const CHAR = 0.62;
export const SANS_CHAR = 0.58;
/** What a band keeps free round its label, and what is between the root's name and its ring. */
export const BAND_PAD = 10;
const ROOT_NAME_GAP = 15;
const LEFT_PAD = 6;

/** How many characters of a label `size` pixels high fit in `room` pixels (whole ones: not one fewer for a float's
 * error; never fewer than four). */
export const fits = (room: number, size: number, char = CHAR) => Math.max(4, Math.floor(room / (size * char) + 1e-6));

/** About how wide `text` is at `size`. */
export const textWidth = (text: string, size: number, char = CHAR) => text.length * size * char;

/** `text` in at most `characters`, cut at the end with "…". */
export function clip(text: string, characters: number): string {
  return text.length > characters ? `${text.slice(0, Math.max(1, characters - 1))}…` : text;
}

export interface TreeColumns {
  /** Each depth's column line (px across the drawing), the root's first. */
  x: readonly number[];
  /** How wide each depth's labels may be (px): centred on its line; the root's name, left of its ring. */
  room: readonly number[];
}

/** Where the root's name ends, left of its ring. */
export const rootNameEnd = (columns: TreeColumns) => columns.x[0]! - ROOT_NAME_GAP;

/** `depth` columns of one width after the root at `left`. */
export function evenColumns(depth: number, left: number, column: number): TreeColumns {
  return {
    x: Array.from({ length: depth + 1 }, (_, at) => left + at * column),
    room: Array.from({ length: depth + 1 }, (_, at) => (at === 0 ? left - ROOT_NAME_GAP - LEFT_PAD : column - BAND_PAD)),
  };
}

/** Columns as wide as `widths` says (a band per depth, its line at its middle; the root's band is its name's), `gap`
 * between bands. */
export function bandColumns(widths: readonly number[], gap: number): TreeColumns {
  const x: number[] = [];
  let edge = 0;
  widths.forEach((width, depth) => {
    if (depth === 0) {
      x.push(LEFT_PAD + width - BAND_PAD + ROOT_NAME_GAP);
      edge = x[0]! + ROOT_RADIUS;
    } else {
      x.push(edge + gap + width / 2);
      edge += gap + width;
    }
  });
  return { x, room: widths.map((width) => Math.max(0, width - BAND_PAD)) };
}

/** A row's middle down the drawing, its first row's top at `top`. */
export const rowMiddle = (row: number, top = 0) => top + row * ROW + ROW / 2;
