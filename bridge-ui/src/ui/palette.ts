/** The colors of a chart's series, by identity: eight categorical hues in a
 * fixed order (checked for colour-blind separation in light and dark), each
 * theme its own steps. A series past the eighth is neutral gray: hues are
 * never cycled, the legend still names it. */

const SERIES = {
  light: ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"],
  dark: ["#3987e5", "#d95926", "#199e70", "#c98500", "#d55181", "#0ca30c", "#9085e9", "#e66767"],
  neon: ["#1597ff", "#f0561a", "#00a884", "#cf8a00", "#f0409c", "#2fa32f", "#a06bff", "#ff5a4f"],
} as const;

const OTHER = { light: "#8a8a85", dark: "#8f8e88", neon: "#8fa3c8" } as const;

const AXIS = { light: "#5f5e5a", dark: "#c3c2b7", neon: "#8fa3c8" } as const;

export type Scheme = keyof typeof SERIES;

/** The color of the series in `slot` (0 first). */
export function seriesColor(slot: number, scheme: Scheme): string {
  return SERIES[scheme][slot] ?? OTHER[scheme];
}

/** The color of a chart's axes and their labels. */
export function axisColor(scheme: Scheme): string {
  return AXIS[scheme];
}

/** `color` (#rrggbb) at `alpha` (0..1), as rgba(). */
export function withAlpha(color: string, alpha: number): string {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
