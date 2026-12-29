/** Drawing only what is in view of a large grid (a row per item, a column
 * per item, each of a fixed size): the rows and columns in view of a
 * scrolled box, a few more past each edge, and before the box's size is
 * known the first few. Tens of thousands of cells then draw as fast as a
 * few hundred; spacers before and after keep the scrollbars true. */

import { type RefObject, useLayoutEffect, useState } from "react";

export interface Sizes {
  /** A row's height and a column's width (px). */
  row: number;
  column: number;
  /** The width of what stays in view at the left (a sticky first column), not counted as columns. */
  leading: number;
  /** What is drawn before the box's size is known. */
  firstRows: number;
  firstColumns: number;
}

/** Rows and columns drawn past each edge of the view, so a scroll shows drawn cells. */
const OVERSCAN = 6;

export interface Scrolled {
  top: number;
  left: number;
  height: number;
  width: number;
}

/** The rows and columns [from, to) of a grid of `rows` x `columns` in view of a box scrolled to `at`. */
export function inView(at: Scrolled, rows: number, columns: number, sizes: Sizes) {
  const span = (from: number, length: number, size: number, count: number, first: number): [number, number] => {
    if (length <= 0) return [0, Math.min(count, first)];
    const start = Math.min(count, Math.max(0, Math.floor(from / size) - OVERSCAN));
    return [start, Math.min(count, Math.ceil((from + length) / size) + OVERSCAN)];
  };
  return {
    rows: span(at.top, at.height, sizes.row, rows, sizes.firstRows),
    // Column i starts at `leading` + i x column; what stays at the left covers the view's left edge.
    columns: span(at.left, at.width - sizes.leading, sizes.column, columns, sizes.firstColumns),
  };
}

/** Where the box is scrolled to and its size, as it changes (each animation frame at most). */
export function useScrolled(box: RefObject<HTMLElement | null>): Scrolled {
  const [at, setAt] = useState<Scrolled>({ top: 0, left: 0, height: 0, width: 0 });
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return undefined;
    let frame = 0;
    const read = () => {
      frame = 0;
      setAt((now) => {
        const next = { top: element.scrollTop, left: element.scrollLeft, height: element.clientHeight, width: element.clientWidth };
        return next.top === now.top && next.left === now.left && next.height === now.height && next.width === now.width ? now : next;
      });
    };
    const later = () => { if (!frame) frame = requestAnimationFrame(read); };
    read();
    element.addEventListener("scroll", later, { passive: true });
    const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(later);
    resized?.observe(element);
    return () => {
      element.removeEventListener("scroll", later);
      resized?.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [box]);
  return at;
}
