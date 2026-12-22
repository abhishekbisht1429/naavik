/** How every graph looks, in every theme of the app: a dark ground, dots
 * drawn as glowing neon rings, faint lines, neon rings round groups. One
 * look, so a graph reads the same on every page and in every theme. */

import type { LinePattern, SceneLook } from "./scene";

export const NEON_LOOK: SceneLook = {
  background: "#05060b",
  text: "#c8d3f5",
  line: "#8c9bc4",
  surface: "#121629",
  wrong: "#ff3355",
};

/** The dots' colours, one per colour group in order; past them, `OTHER_COLOUR`. */
export const DOT_COLOURS = ["#00e5ff", "#ff2bd6", "#a3ff12", "#ffc400", "#9d6bff", "#ff7a1a", "#2bffb1", "#ff4d8d"] as const;
export const OTHER_COLOUR = "#5c6b8c";

/** The rings' colours, one per kind of ring in the style's order (unless the style names its own), round again past them. */
export const RING_COLOURS = ["#3d8bff", "#ff3df2", "#00ffd5", "#ffe14d", "#c84dff", "#ff6b5b"] as const;

/** A tone a style may give the small dot at a dot's middle: the app's state colours (as `ui/StateBadge.tsx` gives
 * a state's badge), so a launch's dot says its state as its badge does. */
export type Tone = "green" | "blue" | "yellow" | "red" | "orange" | "gray";

/** Each tone in neon. */
export const TONE_COLOURS: Record<Tone, string> = {
  green: "#39ff6a", blue: "#4da3ff", yellow: "#ffe14d", red: "#ff3355", orange: "#ff8a1a", gray: "#8fa3c8",
};

/** The colour of the colour group in `slot` (0 first). */
export function dotColour(slot: number): string {
  return DOT_COLOURS[slot] ?? OTHER_COLOUR;
}

/** The colour of the outermost ring in `slot` (0 first). */
export function ringColour(slot: number): string {
  return RING_COLOURS[slot % RING_COLOURS.length]!;
}

/** Each line pattern's dashes and gaps, in screen pixels (dots drawn with round ends), on the canvas and in the key. */
export const LINE_DASHES: Record<LinePattern, number[]> = { dashed: [6, 4], dotted: [1, 3], dashDotted: [8, 3.5, 0.5, 3.5] };
