/** The control room's theme: the colours it adds, and the colour of each
 * category of component, wherever one is shown. */

import { Alert, createTheme, type MantineColorsTuple, Menu, Popover } from "@mantine/core";

/** What is shared: yellower than the orange of what is needed. */
const gold: MantineColorsTuple = ["#fff9e0", "#fff0b8", "#ffe485", "#ffd84d", "#ffce1f", "#f5bf00", "#e3b000", "#d9a400", "#a67d00", "#735700"];

/** A press, as a panel or menu hears it: sent from where the press is (`pressedAt`), on its way down. */
const PRESS = "naavik:press";
/** On a box (a dialog, a drawer): the id of the element it was opened from (`ui/openedFrom`). */
export const OPENED_FROM = "data-opened-from";

/** Where a press on `target` is, for a panel that closes on a press outside itself: one in a box opened from
 * somewhere (a dialog, from a button in a popover) is a press where the box was opened from, so the popover stays
 * open, and the box it holds with it. */
function pressedAt(target: Element): Element {
  for (let box = target.closest(`[${OPENED_FROM}]`); box; box = target.closest(`[${OPENED_FROM}]`)) {
    const from = document.getElementById(box.getAttribute(OPENED_FROM)!);
    if (!from || box.contains(from)) break;
    target = from;
  }
  return target;
}

// Every press is said again as `PRESS` from where it is, heard on its way down: a graph's canvas (d3 pan and drag)
// keeps its presses to itself, so heard on the way up, a press on the graph would leave a panel open.
if (typeof document !== "undefined") {
  for (const type of ["mousedown", "touchstart"]) {
    document.addEventListener(type, (event) => {
      if (event.target instanceof Element) pressedAt(event.target).dispatchEvent(new CustomEvent(PRESS, { bubbles: true, composed: true }));
    }, true);
  }
}

/** What drops down is no larger than the window leaves it where it opens (px kept clear of the window's edge): one with
 * more in it scrolls (a menu: theme.css). It opens where asked if it fits there, else over the button if it fits
 * there, else on the side with more room. */
export const WITHIN_WINDOW = { size: { padding: 12 }, flip: { fallbackStrategy: "bestFit" as const } };

export const THEME = createTheme({
  colors: { gold },
  components: {
    // The hue of a message, for its line and tint on a dark page (theme.css).
    Alert: Alert.extend({ vars: (_theme, props) => ({ root: { "--alert-hue": `var(--mantine-color-${props.color ?? "blue"}-5)` } as Record<string, string> }) }),
    // A panel or menu closes on a press anywhere outside it (`PRESS`, above: on its way down, and from where a box
    // was opened for a press in the box); a menu also on a key pressed outside it, as Mantine's does. A menu longer
    // than the window has room for scrolls.
    Popover: Popover.extend({ defaultProps: { clickOutsideCapture: true, clickOutsideEvents: [PRESS] } }),
    Menu: Menu.extend({ defaultProps: { clickOutsideEvents: [PRESS, "keydown"], middlewares: WITHIN_WINDOW } }),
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
