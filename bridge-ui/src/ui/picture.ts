/** An encoded picture (PNG, JPEG, …) decoded in the page and drawn on a canvas: the page's policy loads no
 * image from elsewhere, a `blob:` address included. */

import { type RefObject, useEffect, useState } from "react";

/** Draws `bytes` on `canvas` at the picture's own size; why it could not be, else null. What was drawn
 * stays until the next picture is decoded. */
export function usePictureOn(canvas: RefObject<HTMLCanvasElement | null>, bytes: ArrayBuffer | Uint8Array<ArrayBuffer>): string | null {
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!canvas.current) return undefined;             // (a browser that draws none: no canvas was made)
    let cancelled = false;
    createImageBitmap(new Blob([bytes])).then((bitmap) => {
      const element = canvas.current;
      if (cancelled || !element) return;
      element.width = bitmap.width;
      element.height = bitmap.height;
      element.getContext("2d")?.drawImage(bitmap, 0, 0);
      setProblem(null);
    }, (error: Error) => { if (!cancelled) setProblem(`Cannot decode: ${error.message}`); });
    return () => { cancelled = true; };
  }, [canvas, bytes]);
  return problem;
}
