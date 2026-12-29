/** What is inside, moved by hand: the wheel zooms about the pointer, dragging pans, `view` does both from
 * the figure's controls. */

import { type CSSProperties, type ReactNode, type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";

import type { View } from "./renderers/renderer";

const CLOSEST = 64;
const AS_DRAWN = { scale: 1, x: 0, y: 0 };

export function ZoomPan({ view, style, children }: { view: Ref<View>; style: CSSProperties; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(AS_DRAWN);
  const dragged = useRef<{ x: number; y: number } | null>(null);

  /** Zooms by `factor` (below 1: in), what is at (x, y) of the box staying there. */
  const zoomAbout = (factor: number, x: number, y: number) => setShown((now) => {
    const scale = Math.min(CLOSEST, Math.max(1, now.scale / factor));
    if (scale === 1) return AS_DRAWN;
    const by = scale / now.scale;
    return { scale, x: x - (x - now.x) * by, y: y - (y - now.y) * by };
  });
  useImperativeHandle(view, () => ({
    zoomBy: (factor: number) => {
      const size = box.current?.getBoundingClientRect();
      zoomAbout(factor, (size?.width ?? 0) / 2, (size?.height ?? 0) / 2);
    },
    reset: () => setShown(AS_DRAWN),
  }), []);
  useEffect(() => {
    const element = box.current;
    if (!element) return undefined;
    // Not React's `onWheel`, which cannot keep the page from scrolling too.
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const size = element.getBoundingClientRect();
      zoomAbout(event.deltaY > 0 ? 1.25 : 0.8, event.clientX - size.left, event.clientY - size.top);
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, []);

  return (
    <div ref={box} style={{ overflow: "hidden", cursor: "grab", touchAction: "none", ...style }}
      onPointerDown={(event) => { dragged.current = { x: event.clientX - shown.x, y: event.clientY - shown.y }; }}
      onPointerMove={(event) => {
        const from = dragged.current;
        if (from) setShown((now) => ({ ...now, x: event.clientX - from.x, y: event.clientY - from.y }));
      }}
      onPointerUp={() => { dragged.current = null; }}
      onPointerLeave={() => { dragged.current = null; }}
    >
      <div style={{ width: "100%", height: "100%", transformOrigin: "0 0", transform: `translate(${shown.x}px, ${shown.y}px) scale(${shown.scale})` }}>
        {children}
      </div>
    </div>
  );
}
