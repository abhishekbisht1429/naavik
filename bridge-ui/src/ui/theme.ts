/** The control room's theme: the colours it adds, and the colour of each
 * category of component, wherever one is shown. */

import { Alert, createTheme, type MantineColorsTuple, Popover } from "@mantine/core";

/** What is shared: yellower than the orange of what is needed. */
const gold: MantineColorsTuple = ["#fff9e0", "#fff0b8", "#ffe485", "#ffd84d", "#ffce1f", "#f5bf00", "#e3b000", "#d9a400", "#a67d00", "#735700"];

export const THEME = createTheme({
  colors: { gold },
  components: {
    // The hue of a message, for its line and tint on a dark page (theme.css).
    Alert: Alert.extend({ vars: (_theme, props) => ({ root: { "--alert-hue": `var(--mantine-color-${props.color ?? "blue"}-5)` } as Record<string, string> }) }),
    // A panel or menu closes on a press anywhere outside it, heard on its way down: a graph's canvas (d3 pan and drag)
    // keeps its presses to itself, so heard on the way up, a press on the graph would leave the panel open.
    Popover: Popover.extend({ defaultProps: { clickOutsideCapture: true } }),
  },
});

export const CATEGORY_COLOURS = { step: "indigo", hook: "violet", resource: "teal" } as const;
/** Each category of component class as a heading names it, in the order they are shown. */
export const CATEGORY_TITLES = { step: "Steps", hook: "Hooks", resource: "Resources" } as const;
/** The categories in order, each with its title and colour. */
export const CATEGORIES = (Object.keys(CATEGORY_TITLES) as (keyof typeof CATEGORY_TITLES)[])
  .map((category) => [category, CATEGORY_TITLES[category], CATEGORY_COLOURS[category]] as [keyof typeof CATEGORY_TITLES, string, string]);

/** The border of what needs fixing: bright, thick and dashed, as no other is. */
export const FAULT_BORDER = "3px dashed var(--mantine-color-red-5)";

/** A part's tone (`data-tone`, theme.css): what a thing is (primary), the main thing to do (highlight), a
 * part it is made of (violet); or how it went, in a status's colour (green done, red failed, orange stopped,
 * yellow running, gray not yet). */
export type Tone = "primary" | "highlight" | "violet" | "green" | "red" | "orange" | "yellow" | "gray";
