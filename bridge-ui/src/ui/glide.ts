/** `useGlide`: a number that moves to each new value it is given at an even pace over `duration`
 * milliseconds, from where it is drawn: never past the value, so what is shown is never ahead of what was
 * said. It jumps where reduced motion is asked, when the value goes back (it started again) and from or
 * to null. */

import { useReducedMotion } from "@mantine/hooks";
import { useEffect, useRef, useState } from "react";

export function useGlide(value: number | null, duration: number): number | null {
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(value);
  const drawn = useRef(value);
  drawn.current = shown;
  useEffect(() => {
    const from = drawn.current;
    if (reduced || value === null || from === null || value <= from || duration <= 0) {
      setShown(value);
      return;
    }
    const start = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const done = Math.min(1, (now - start) / duration);
      setShown(done >= 1 ? value : from + (value - from) * done);
      if (done < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [value, duration, reduced]);
  return shown;
}
