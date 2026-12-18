/** How figures look: the one place that says it.
 *
 * Colour is assigned by the job it does. *Identity* (which series): eight
 * categorical hues in a fixed order, each theme its own steps, checked for
 * colour-blind separation against the theme's surface; a series past the
 * eighth is neutral gray, never a generated hue (the legend still names
 * it). *Magnitude* (a grid's values): one hue, from near the surface to far
 * from it. *Polarity* (a difference): two hues either side of a neutral
 * midpoint. Text and axes wear text colours, never a series colour. */

const SERIES = {
  light: ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"],
  dark: ["#3987e5", "#d95926", "#199e70", "#c98500", "#d55181", "#0ca30c", "#9085e9", "#e66767"],
  neon: ["#1597ff", "#f0561a", "#00a884", "#cf8a00", "#f0409c", "#2fa32f", "#a06bff", "#ff5a4f"],
} as const;

const OTHER = { light: "#8a8a85", dark: "#8f8e88", neon: "#8fa3c8" } as const;
const AXIS = { light: "#5f5e5a", dark: "#c3c2b7", neon: "#8fa3c8" } as const;
const GRID = { light: "rgba(0, 0, 0, 0.08)", dark: "rgba(255, 255, 255, 0.09)", neon: "rgba(143, 163, 200, 0.14)" } as const;
/** One hue, lightest to darkest. */
const BLUE = ["#cce3fd", "#9dc8f7", "#6aabf1", "#338ced", "#2370cd", "#1757ac", "#0e3d7e"];
const RED = ["#fbd5d4", "#f4a9a7", "#ec7d7b", "#e34948", "#c33433", "#9f2524", "#7a1918"];
const MIDPOINT = { light: "#efefef", dark: "#383838", neon: "#2a2f45" } as const;
/** What a read-out is written on, and with. */
const READOUT = {
  light: { surface: "#ffffff", ink: "#1f1f1c" }, dark: { surface: "#25262b", ink: "#ecebe4" }, neon: { surface: "#0d1124", ink: "#dbe4fb" },
} as const;

export type Scheme = keyof typeof SERIES;

/** The colour of the series in `slot` (0 first). */
export function seriesColor(slot: number, scheme: Scheme): string {
  return SERIES[scheme][slot] ?? OTHER[scheme];
}

/** `color` (#rrggbb) at `alpha` (0..1), as rgba(). */
export function withAlpha(color: string, alpha: number): string {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export interface FigureTheme {
  scheme: Scheme;
  /** Axes, ticks, legend and read-out text. */
  text: string;
  /** Grid lines: one step off the surface. */
  grid: string;
  /** The read-out under the pointer: its surface and its ink. */
  readout: { surface: string; ink: string };
  series: (slot: number) => string;
  /** A magnitude's colours, from the least value to the greatest. */
  sequential: string[];
  /** A difference's colours: below zero, zero, above zero. */
  diverging: string[];
  /** Where values are not finite (a loss gone NaN). */
  notFinite: string;
}

export function figureTheme(scheme: Scheme): FigureTheme {
  const onDark = scheme !== "light";
  return {
    scheme,
    text: AXIS[scheme],
    grid: GRID[scheme],
    readout: READOUT[scheme],
    series: (slot) => seriesColor(slot, scheme),
    // The least value recedes toward the surface: light on a light one, dark on a dark one.
    sequential: onDark ? [...BLUE].reverse() : BLUE,
    diverging: [...(onDark ? BLUE.slice(1, 5) : BLUE.slice(2, 6)).reverse(), MIDPOINT[scheme], ...(onDark ? RED.slice(1, 5) : RED.slice(2, 6))],
    notFinite: onDark ? RED[2]! : RED[4]!,
  };
}
