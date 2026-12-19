/** An image's pixels, drawn unsmoothed. */

import { type Ref, useEffect, useRef } from "react";

import type { View } from "./renderers/renderer";
import { ZoomPan } from "./ZoomPan";

export function ImageViewer({ image, view }: {
  image: { width: number; height: number; rgba: string };
  view: Ref<View>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  // As drawn before any zoom: each value a square of whole pixels (at most 32), the image at most 512 wide.
  const base = Math.max(1, Math.min(32, Math.floor(512 / image.width)));
  useEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    const bytes = Uint8ClampedArray.from(atob(image.rgba), (char) => char.charCodeAt(0));
    context.putImageData(new ImageData(bytes, image.width, image.height), 0, 0);
  }, [image]);
  return (
    <ZoomPan view={view} style={{ width: image.width * base, maxWidth: "100%", height: image.height * base }}>
      <canvas ref={canvas} width={image.width} height={image.height}
        style={{ display: "block", imageRendering: "pixelated", width: image.width * base, height: image.height * base }} />
    </ZoomPan>
  );
}
