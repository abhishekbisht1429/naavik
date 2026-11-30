/** Tool windows: panels docked on the edges of the control room's frame,
 * as IntelliJ IDEs have them. Each is opened from its icon on its edge's
 * stripe; one is open per edge. Which is open, and the edge each is on
 * (the user may move one), are kept per browser (`localStorage`), never
 * in the URL: the main area keeps the router's addresses.
 *
 * This module is the state and its rules, as pure functions; the frame
 * (`ToolWindowFrame`) draws it. */

export type Edge = "left" | "right" | "bottom";

export const EDGES: Edge[] = ["left", "right", "bottom"];

export interface ToolWindowLayout {
  /** The window open on each edge (its id), if any. */
  open: Record<Edge, string | null>;
  /** Windows the user moved, by id: the edge each is on now. */
  moved: Record<string, Edge>;
  /** Windows the user closed while they had something to show: never
   * opened again by themselves (`openIfFree`). */
  dismissed: string[];
}

export const NO_WINDOWS: ToolWindowLayout = { open: { left: null, right: null, bottom: null }, moved: {}, dismissed: [] };

/** The edge window `id` is on: where the user moved it, else its own. */
export function edgeOf(layout: ToolWindowLayout, id: string, defaultEdge: Edge): Edge {
  return layout.moved[id] ?? defaultEdge;
}

/** Open window `id` on its edge (closing the one open there), or close it
 * when it is the one open. A window closed this way is dismissed. */
export function toggled(layout: ToolWindowLayout, id: string, edge: Edge): ToolWindowLayout {
  const closing = layout.open[edge] === id;
  return {
    ...layout,
    open: { ...layout.open, [edge]: closing ? null : id },
    dismissed: closing ? [...new Set([...layout.dismissed, id])] : layout.dismissed.filter((item) => item !== id),
  };
}

/** Close whatever is open on `edge` (Esc), dismissing it. */
export function closed(layout: ToolWindowLayout, edge: Edge): ToolWindowLayout {
  const id = layout.open[edge];
  return id === null ? layout : toggled(layout, id, edge);
}

/** Move window `id` (now on `from`) to `to`; it stays open if it was. */
export function moved(layout: ToolWindowLayout, id: string, from: Edge, to: Edge): ToolWindowLayout {
  if (from === to) return layout;
  const wasOpen = layout.open[from] === id;
  const open = { ...layout.open };
  if (wasOpen) {
    open[from] = null;
    open[to] = id;
  }
  return { ...layout, open, moved: { ...layout.moved, [id]: to } };
}

/** Open window `id` because it has something to show, unless its edge
 * shows another or the user closed it before. */
export function openedIfFree(layout: ToolWindowLayout, id: string, edge: Edge): ToolWindowLayout {
  if (layout.open[edge] !== null || layout.dismissed.includes(id)) return layout;
  return { ...layout, open: { ...layout.open, [edge]: id } };
}

const KEY = "naavik.toolWindows.v1";

function isEdge(value: unknown): value is Edge {
  return typeof value === "string" && (EDGES as string[]).includes(value);
}

/** The layout as this browser kept it (anything unreadable: none open). */
export function readLayout(storage: Pick<Storage, "getItem"> = localStorage): ToolWindowLayout {
  try {
    const kept = JSON.parse(storage.getItem(KEY) ?? "null") as Partial<ToolWindowLayout> | null;
    if (!kept || typeof kept !== "object") return NO_WINDOWS;
    const open = { ...NO_WINDOWS.open };
    for (const edge of EDGES) {
      const id = kept.open?.[edge];
      if (typeof id === "string") open[edge] = id;
    }
    const movedTo = Object.fromEntries(Object.entries(kept.moved ?? {}).filter(([, edge]) => isEdge(edge))) as Record<
      string,
      Edge
    >;
    const dismissed = Array.isArray(kept.dismissed) ? kept.dismissed.filter((id) => typeof id === "string") : [];
    return { open, moved: movedTo, dismissed };
  } catch {
    return NO_WINDOWS;
  }
}

export function saveLayout(layout: ToolWindowLayout, storage: Pick<Storage, "setItem"> = localStorage): void {
  storage.setItem(KEY, JSON.stringify(layout));
}
