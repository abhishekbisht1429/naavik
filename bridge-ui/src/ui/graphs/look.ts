/** How every graph looks, in every theme of the app: a dark ground, neon
 * dots that glow, faint lines, neon rings. One look, so a graph reads the
 * same on every page and in every theme. */

import type { SceneLook } from "./scene";

export const NEON_LOOK: SceneLook = {
  background: "#05060b",
  text: "#c8d3f5",
  line: "#8c9bc4",
  surface: "#121629",
  wrong: "#ff3355",
};

/** The dots' colours, one per colour group in order; past them, `OTHER_COLOUR`. */
export const DOT_COLOURS = ["#00e5ff", "#ff2bd6", "#a3ff12", "#ffc400", "#9d6bff", "#ff7a1a", "#2bffb1", "#ff4d8d"] as const;
export const OTHER_COLOUR = "#8fa3c8";

/** The rings' colours, one per outermost ring in order (a ring inside another has its colour), round again past them. */
export const RING_COLOURS = ["#3d8bff", "#ff3df2", "#00ffd5", "#ffe14d", "#c84dff", "#ff6b5b"] as const;

/** The colour of the colour group in `slot` (0 first). */
export function dotColour(slot: number): string {
  return DOT_COLOURS[slot] ?? OTHER_COLOUR;
}

/** The colour of the outermost ring in `slot` (0 first). */
export function ringColour(slot: number): string {
  return RING_COLOURS[slot % RING_COLOURS.length]!;
}
