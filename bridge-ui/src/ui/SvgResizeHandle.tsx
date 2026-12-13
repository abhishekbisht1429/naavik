/** A vertical handle in an SVG drawing that sets a width: dragged sideways, or moved with the arrow keys (Shift: more),
 * back to its natural width on a double-click. It shows as a line where it is, while hovered, focused or dragged. */

import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";

import "./SvgResizeHandle.css";

/** How far an arrow key moves it (px; with Shift, three times as far). */
const STEP = 16;

export function SvgResizeHandle({ x, y, height, value, min, max, onChange, onReset, label, className }: {
  /** Where it is in the drawing, and how tall. */
  x: number; y: number; height: number;
  /** The width it sets, and its bounds. */
  value: number; min: number; max: number;
  onChange: (value: number) => void;
  /** Back to the natural width. */
  onReset: () => void;
  /** What it sets, said aloud and on hover ("Width of the lr column"). */
  label: string;
  className?: string;
}) {
  const drag = useRef<{ x0: number; from: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const clamped = (next: number) => Math.max(min, Math.min(max, next));
  const end = (event: PointerEvent<SVGGElement>) => {
    drag.current = null;
    setDragging(false);
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  };
  const onKey = (event: KeyboardEvent<SVGGElement>) => {
    const step = event.shiftKey ? STEP * 3 : STEP;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      event.stopPropagation();
      onChange(clamped(value + (event.key === "ArrowLeft" ? -step : step)));
    }
  };
  return (
    <g className={["svg-resize-handle", className].filter(Boolean).join(" ")} role="separator" aria-orientation="vertical"
      aria-label={label} aria-valuenow={Math.round(value)} aria-valuemin={Math.round(min)} aria-valuemax={Math.round(max)}
      tabIndex={0} data-dragging={dragging || undefined} style={{ cursor: "col-resize", outline: "none" }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.stopPropagation();
        event.preventDefault();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        drag.current = { x0: event.clientX, from: value };
        setDragging(true);
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        event.stopPropagation();
        onChange(clamped(drag.current.from + event.clientX - drag.current.x0));
      }}
      onPointerUp={end} onPointerCancel={end}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => { event.stopPropagation(); onReset(); }}
      onKeyDown={onKey}>
      <title>{`${label}: drag, or the arrow keys; double-click to reset`}</title>
      <rect x={x - 5} y={y} width={10} height={height} fill="transparent" />
      <line className="svg-resize-handle-line" x1={x} x2={x} y1={y} y2={y + height} />
    </g>
  );
}
