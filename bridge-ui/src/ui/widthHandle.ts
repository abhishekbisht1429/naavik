/** What makes a handle set a width, whatever it is drawn as (a line in an SVG drawing, a bar between two panes):
 * dragged sideways, or moved with the arrow keys (Shift: more); back to its natural width on a double-click. */

import { type KeyboardEvent, type MouseEvent, type PointerEvent, useRef, useState } from "react";

/** How far an arrow key moves it (px; with Shift, three times as far). */
export const WIDTH_STEP = 16;

export interface WidthHandleOptions {
  /** The width it sets, and its bounds. */
  value: number; min: number; max: number;
  onChange: (value: number) => void;
  /** Back to the natural width. */
  onReset: () => void;
  /** What it sets, said aloud ("Width of the lr column"). */
  label: string;
  /** Which edge of what it sizes it is on: the end (right: dragged right, wider), or the start (left: dragged left, wider). */
  edge?: "end" | "start";
}

/** The handle's props: spread them on what is drawn as it. */
export function useWidthHandle({ value, min, max, onChange, onReset, label, edge = "end" }: WidthHandleOptions) {
  const drag = useRef<{ x0: number; from: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const sign = edge === "end" ? 1 : -1;
  const clamped = (next: number) => Math.max(min, Math.min(max, next));
  const end = (event: PointerEvent<Element>) => {
    drag.current = null;
    setDragging(false);
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  };
  return {
    role: "separator" as const,
    "aria-orientation": "vertical" as const,
    "aria-label": label,
    "aria-valuenow": Math.round(value), "aria-valuemin": Math.round(min), "aria-valuemax": Math.round(max),
    tabIndex: 0,
    "data-dragging": dragging || undefined,
    onPointerDown: (event: PointerEvent<Element>) => {
      if (event.button !== 0) return;
      event.stopPropagation();
      event.preventDefault();
      event.currentTarget.setPointerCapture?.(event.pointerId);
      drag.current = { x0: event.clientX, from: value };
      setDragging(true);
    },
    onPointerMove: (event: PointerEvent<Element>) => {
      if (!drag.current) return;
      event.stopPropagation();
      onChange(clamped(drag.current.from + sign * (event.clientX - drag.current.x0)));
    },
    onPointerUp: end,
    onPointerCancel: end,
    onClick: (event: MouseEvent<Element>) => event.stopPropagation(),
    onDoubleClick: (event: MouseEvent<Element>) => { event.stopPropagation(); onReset(); },
    onKeyDown: (event: KeyboardEvent<Element>) => {
      const step = event.shiftKey ? WIDTH_STEP * 3 : WIDTH_STEP;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      event.stopPropagation();
      onChange(clamped(value + sign * (event.key === "ArrowLeft" ? -step : step)));
    },
  };
}
