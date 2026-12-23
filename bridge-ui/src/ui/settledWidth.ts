/** The size a drawing lays itself out by: its box's, measured as it changes, but taken only once the change has
 * rested (`SETTLED_MS`). While a pane beside it is dragged or the window resized, the drawing keeps the layout it has
 * (an `<svg>` in the box shrunk to fit a narrower box as a picture of it, by the compositor: nothing laid out, drawn or
 * its text shaped again; in a wider one, as it was), then is laid out once, at the size it came to. */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import "./settledWidth.css";

/** How long after its last change a box's size has settled (ms). */
export const SETTLED_MS = 140;

interface Size { width: number; height: number }

/** Calls `settled` with `element`'s size once each change of it has rested; the first size (or one after none, as
 * when its tab is shown again) at once, nothing being drawn yet to keep. Meanwhile it is marked `data-resizing` (see
 * `settledWidth.css`) and an `<svg>` in it shrunk to fit: `settled` ends that (`endResizing`) once drawn anew. Returns
 * what stops watching it. */
export function watchSettledSize(element: HTMLElement, settled: (size: Size) => void, ms = SETTLED_MS): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  let last: Size | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const observer = new ResizeObserver((entries) => {
    const box = entries[entries.length - 1]!.contentRect;
    const next = { width: Math.round(box.width), height: Math.round(box.height) };
    clearTimeout(timer);
    if (!last || !last.width || !next.width) { last = next; settled(next); return; }
    if (next.width === last.width && next.height === last.height) { endResizing(element); return; }
    element.setAttribute("data-resizing", "");
    const scale = String(Math.min(1, next.width / last.width));
    for (const svg of element.querySelectorAll<SVGSVGElement>(":scope > svg")) svg.style.transform = `scale(${scale})`;
    timer = setTimeout(() => { last = next; settled(next); }, ms);
  });
  observer.observe(element);
  return () => { observer.disconnect(); clearTimeout(timer); endResizing(element); };
}

/** `element` drawn at its new size: no longer marked resizing, its drawing no longer shrunk. */
export function endResizing(element: HTMLElement): void {
  element.removeAttribute("data-resizing");
  for (const svg of element.querySelectorAll<SVGSVGElement>(":scope > svg")) svg.style.removeProperty("transform");
}

export interface SettledWidth {
  /** Give it to the box measured (its drawing, an `<svg>`, right inside it). */
  ref: (element: HTMLElement | null) => void;
  /** The box's width, as last settled (0: not yet measured). */
  width: number;
}

export function useSettledWidth(): SettledWidth {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(0);
  const now = useRef(width);
  now.current = width;
  useEffect(() => {
    if (!element) return;
    return watchSettledSize(element, (size) => {
      // The same width as drawn (changed and back): nothing to draw anew.
      if (size.width === now.current) endResizing(element);
      else setWidth(size.width);
    });
  }, [element]);
  // Drawn at the width it came to: shown as drawn, before it is painted.
  useLayoutEffect(() => { if (element) endResizing(element); }, [element, width]);
  const ref = useCallback((next: HTMLElement | null) => setElement(next), []);
  return { ref, width };
}
