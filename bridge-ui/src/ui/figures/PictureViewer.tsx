/** A picture as it was recorded, whole in an area `height` tall whatever its own size: the next one drawn in
 * its place moves nothing, and keeps the part zoomed into. */

import { Text } from "@mantine/core";
import { type Ref, useMemo, useRef } from "react";

import { usePictureOn } from "../picture";
import type { View } from "./renderers/renderer";
import { ZoomPan } from "./ZoomPan";

export function PictureViewer({ png, height, view }: { png: string; height: number; view: Ref<View> }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const bytes = useMemo(() => Uint8Array.from(atob(png), (char) => char.charCodeAt(0)), [png]);
  const problem = usePictureOn(canvas, bytes);
  return (
    <>
      {problem && <Text size="sm" c="red">{problem}</Text>}
      <ZoomPan view={view} style={{ width: "100%", height }}>
        <canvas ref={canvas} style={{ display: "block", width: "100%", height: "100%", objectFit: "contain" }} />
      </ZoomPan>
    </>
  );
}
