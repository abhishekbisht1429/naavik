/** The session graph's palette: the colour of each category of component and of each kind of arrow between two,
 * for whatever draws a session's components (the session canvas; the components of sides compared). Named twice:
 * as CSS (per colour scheme: `theme.css`), for what is drawn in the page; and as the dark scheme's own values, for
 * what is drawn on the graphs' dark ground (a canvas reads no CSS variable). One changed is changed in both. */

export type ComponentKind = "step" | "hook" | "resource";
/** An arrow from a component to another: it reads keys the other writes, needs it, wraps it, or brings it along. */
export type ArrowKind = "reads" | "requires" | "wraps" | "companion";

/** Each category's own colour: its cards' boundary. */
export const KIND_EDGES: Record<ComponentKind, string> = {
  step: "var(--edge-step)",
  hook: "var(--edge-hook)",
  resource: "var(--edge-resource)",
};

/** Each kind of arrow's colour (a hook's wrapping is in the hooks' colour). */
export const ARROW_COLOURS: Record<ArrowKind, string> = {
  reads: "var(--mantine-color-cyan-5)",
  requires: "var(--line-needs)",
  wraps: KIND_EDGES.hook,
  companion: "var(--mantine-color-teal-4)",
};

/** The same on the graphs' dark ground. */
export const KIND_NEON: Record<ComponentKind, string> = { step: "#4da3ff", hook: "#a66bff", resource: "#3dff9e" };
export const ARROW_NEON: Record<ArrowKind, string> = {
  reads: "#22b8cf",
  requires: "#ffc61a",
  wraps: KIND_NEON.hook,
  companion: "#38d9a9",
};
