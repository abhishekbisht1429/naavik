/** A vertical handle in an SVG drawing that sets a width: dragged sideways, or moved with the arrow keys (Shift: more),
 * back to its natural width on a double-click. It shows as a line where it is, while hovered, focused or dragged. */

import { useWidthHandle } from "./widthHandle";

import "./SvgResizeHandle.css";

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
  const handle = useWidthHandle({ value, min, max, onChange, onReset, label });
  return (
    <g className={["svg-resize-handle", className].filter(Boolean).join(" ")} {...handle} style={{ cursor: "col-resize", outline: "none" }}>
      <title>{`${label}: drag, or the arrow keys; double-click to reset`}</title>
      <rect x={x - 5} y={y} width={10} height={height} fill="transparent" />
      <line className="svg-resize-handle-line" x1={x} x2={x} y1={y} y2={y + height} />
    </g>
  );
}
