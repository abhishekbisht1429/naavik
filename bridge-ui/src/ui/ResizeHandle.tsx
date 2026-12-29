/** A handle in the bottom right corner of what it resizes (which is positioned: `position: relative`).
 * Dragged, it tells how far from where the drag began; with the arrow keys, a step at a time (right and down:
 * wider and taller); double-clicked, it asks for the size to be put back. What a size is, and what a step,
 * is its owner's. */

import { useRef } from "react";

export function ResizeHandle({ label, onStart, onDrag, onEnd, onStep, onReset }: {
  /** What it resizes, said: "Resize …". */
  label: string;
  /** A drag begins. */
  onStart: () => void;
  /** How far the pointer is from where the drag began, across and down, in pixels. */
  onDrag: (across: number, down: number) => void;
  /** The drag ends. */
  onEnd?: () => void;
  onStep: (across: -1 | 0 | 1, down: -1 | 0 | 1) => void;
  onReset?: () => void;
}) {
  const from = useRef<{ x: number; y: number } | null>(null);
  return (
    <div role="button" tabIndex={0} aria-label={label} title={`${label}: drag, or use the arrow keys; double-click to put it back`}
      style={{ position: "absolute", right: 0, bottom: 0, width: 16, height: 16, cursor: "nwse-resize", touchAction: "none", zIndex: 1,
        background: "linear-gradient(135deg, transparent 50%, var(--mantine-color-dimmed) 50%, transparent 60%, transparent 70%, var(--mantine-color-dimmed) 70%, transparent 80%)",
        borderBottomRightRadius: 8 }}
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        from.current = { x: event.clientX, y: event.clientY };
        onStart();
      }}
      onPointerMove={(event) => {
        if (from.current) onDrag(event.clientX - from.current.x, event.clientY - from.current.y);
      }}
      onPointerUp={(event) => {
        if (!from.current) return;
        from.current = null;
        event.currentTarget.releasePointerCapture?.(event.pointerId);
        onEnd?.();
      }}
      onDoubleClick={onReset}
      onKeyDown={(event) => {
        const step = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as const)[event.key as "ArrowLeft"];
        if (!step) return;
        event.preventDefault();
        onStep(step[0], step[1]);
      }} />
  );
}
