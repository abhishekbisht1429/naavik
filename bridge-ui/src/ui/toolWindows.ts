/** Tool windows: panels docked at the corners of the control room's frame,
 * as IntelliJ IDEs have them. Each is opened from its icon, at its corner
 * of the side's stripe; one is open per corner. Alone on its side a window
 * fills it; with both corners open the side is split, top above bottom.
 * Which is open, and the corner each is at (the user may move one), are
 * kept per browser (`localStorage`), never in the URL: the main area keeps
 * the router's addresses.
 *
 * This module is the state and its rules, as pure functions; the frame
 * (`ToolWindowFrame`) draws it. */

export type Corner = "left-top" | "left-bottom" | "right-top" | "right-bottom";
export type Side = "left" | "right";

export const CORNERS: Corner[] = ["left-top", "left-bottom", "right-top", "right-bottom"];

/** A side's corners, top first. */
export const CORNERS_OF: Record<Side, [Corner, Corner]> = {
  left: ["left-top", "left-bottom"],
  right: ["right-top", "right-bottom"],
};

/** A corner as a person says it. */
export const CORNER_NAMES: Record<Corner, string> = {
  "left-top": "top left",
  "left-bottom": "bottom left",
  "right-top": "top right",
  "right-bottom": "bottom right",
};

export interface ToolWindowLayout {
  /** The window open at each corner (its id), if any. */
  open: Record<Corner, string | null>;
  /** Windows the user moved, by id: the corner each is at now. */
  moved: Record<string, Corner>;
  /** Windows the user closed while they had something to show: never
   * opened again by themselves (`openIfFree`). */
  dismissed: string[];
}

export const NO_WINDOWS: ToolWindowLayout = {
  open: { "left-top": null, "left-bottom": null, "right-top": null, "right-bottom": null },
  moved: {},
  dismissed: [],
};

/** The corner window `id` is at: where the user moved it, else its own. */
export function cornerOf(layout: ToolWindowLayout, id: string, own: Corner): Corner {
  return layout.moved[id] ?? own;
}

/** Open window `id` at its corner (closing the one open there), or close it
 * when it is the one open. A window closed this way is dismissed. */
export function toggled(layout: ToolWindowLayout, id: string, corner: Corner): ToolWindowLayout {
  const closing = layout.open[corner] === id;
  return {
    ...layout,
    open: { ...layout.open, [corner]: closing ? null : id },
    dismissed: closing ? [...new Set([...layout.dismissed, id])] : layout.dismissed.filter((item) => item !== id),
  };
}

/** Close whatever is open at `corner` (Esc), dismissing it. */
export function closed(layout: ToolWindowLayout, corner: Corner): ToolWindowLayout {
  const id = layout.open[corner];
  return id === null ? layout : toggled(layout, id, corner);
}

/** Move window `id` (now at `from`) to `to`; it stays open if it was. */
export function moved(layout: ToolWindowLayout, id: string, from: Corner, to: Corner): ToolWindowLayout {
  if (from === to) return layout;
  const wasOpen = layout.open[from] === id;
  const open = { ...layout.open };
  if (wasOpen) {
    open[from] = null;
    open[to] = id;
  }
  return { ...layout, open, moved: { ...layout.moved, [id]: to } };
}

/** Open window `id` because it has something to show, unless its corner
 * shows another or the user closed it before. */
export function openedIfFree(layout: ToolWindowLayout, id: string, corner: Corner): ToolWindowLayout {
  if (layout.open[corner] !== null || layout.dismissed.includes(id)) return layout;
  return { ...layout, open: { ...layout.open, [corner]: id } };
}

const KEY = "naavik.toolWindows.v2";
/** The layout before corners: one window per edge (left, right, bottom). */
const EDGES_KEY = "naavik.toolWindows.v1";
const CORNER_OF_EDGE: Record<string, Corner> = { left: "left-top", right: "right-top", bottom: "left-bottom" };

function isCorner(value: unknown): value is Corner {
  return typeof value === "string" && (CORNERS as string[]).includes(value);
}

/** A kept layout's object as a layout; `at` says which corner a kept place is. */
function layoutOf(kept: { open?: unknown; moved?: unknown; dismissed?: unknown }, at: (place: string) => Corner | undefined): ToolWindowLayout {
  const open = { ...NO_WINDOWS.open };
  for (const [place, id] of Object.entries(kept.open ?? {})) {
    const corner = at(place);
    if (corner && typeof id === "string") open[corner] = id;
  }
  const movedTo: Record<string, Corner> = {};
  for (const [id, place] of Object.entries(kept.moved ?? {})) {
    const corner = typeof place === "string" ? at(place) : undefined;
    if (corner) movedTo[id] = corner;
  }
  const dismissed = Array.isArray(kept.dismissed) ? kept.dismissed.filter((id) => typeof id === "string") : [];
  return { open, moved: movedTo, dismissed };
}

/** The layout as this browser kept it (one kept by edge is converted;
 * anything unreadable: none open). */
export function readLayout(storage: Pick<Storage, "getItem"> = localStorage): ToolWindowLayout {
  try {
    const kept = JSON.parse(storage.getItem(KEY) ?? "null");
    if (kept && typeof kept === "object") return layoutOf(kept, (place) => (isCorner(place) ? place : undefined));
    const earlier = JSON.parse(storage.getItem(EDGES_KEY) ?? "null");
    if (earlier && typeof earlier === "object") return layoutOf(earlier, (place) => CORNER_OF_EDGE[place]);
  } catch {
    // Unreadable: none open.
  }
  return NO_WINDOWS;
}

export function saveLayout(layout: ToolWindowLayout, storage: Pick<Storage, "setItem"> = localStorage): void {
  storage.setItem(KEY, JSON.stringify(layout));
}
