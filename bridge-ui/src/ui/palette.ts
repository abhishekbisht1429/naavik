/** The colors of a chart's series, by identity: eight categorical hues in a
 * fixed order (checked for colour-blind separation in light and dark), each
 * mode its own steps. A series past the eighth is neutral gray: hues are
 * never cycled, the legend still names it. */

const SERIES = {
  light: ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"],
  dark: ["#3987e5", "#d95926", "#199e70", "#c98500", "#d55181", "#0ca30c", "#9085e9", "#e66767"],
} as const;

const OTHER = { light: "#8a8a85", dark: "#8f8e88" } as const;

export type Scheme = keyof typeof SERIES;

/** The color of the series in `slot` (0 first). */
export function seriesColor(slot: number, scheme: Scheme): string {
  return SERIES[scheme][slot] ?? OTHER[scheme];
}

/** `color` (#rrggbb) at `alpha` (0..1), as rgba(). */
export function withAlpha(color: string, alpha: number): string {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
