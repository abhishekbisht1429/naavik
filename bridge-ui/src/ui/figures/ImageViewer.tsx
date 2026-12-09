/** An image's pixels, drawn unsmoothed: the wheel zooms about the pointer,
 * dragging pans. */

import { type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";

import type { View } from "./engine";

export function ImageViewer({ image, view }: {
  image: { width: number; height: number; rgba: string };
  view: Ref<View>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [shown, setShown] = useState({ scale: 1, x: 0, y: 0 });
  const dragged = useRef<{ x: number; y: number } | null>(null);
  // As drawn before any zoom: each value a square of whole pixels (at most 32), the image at most 512 wide.
  const base = Math.max(1, Math.min(32, Math.floor(512 / image.width)));

  useEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    const bytes = Uint8ClampedArray.from(atob(image.rgba), (char) => char.charCodeAt(0));
    context.putImageData(new ImageData(bytes, image.width, image.height), 0, 0);
  }, [image]);

  const zoomBy = (factor: number) => setShown((now) => ({ ...now, scale: Math.min(64, Math.max(1, now.scale / factor)) }));
  useImperativeHandle(view, () => ({
    zoomBy,
    reset: () => setShown({ scale: 1, x: 0, y: 0 }),
    selectToZoom: () => {},
  }), []);

  return (
    <div
      style={{ overflow: "hidden", width: image.width * base, maxWidth: "100%", height: image.height * base, cursor: "grab", touchAction: "none" }}
      onWheel={(event) => zoomBy(event.deltaY > 0 ? 1.25 : 0.8)}
      onPointerDown={(event) => { dragged.current = { x: event.clientX - shown.x, y: event.clientY - shown.y }; }}
      onPointerMove={(event) => {
        const from = dragged.current;
        if (from) setShown((now) => ({ ...now, x: event.clientX - from.x, y: event.clientY - from.y }));
      }}
      onPointerUp={() => { dragged.current = null; }}
      onPointerLeave={() => { dragged.current = null; }}
    >
      <canvas ref={canvas} width={image.width} height={image.height}
        style={{
          imageRendering: "pixelated", width: image.width * base, height: image.height * base, transformOrigin: "0 0",
          transform: `translate(${shown.x}px, ${shown.y}px) scale(${shown.scale})`,
        }} />
    </div>
  );
}
