/** A value that follows another once it has stopped changing. */

import { useEffect, useRef, useState } from "react";

/** `value`, once it has been the same for `ms` (as typing settles). */
export function useDebounced<Value>(value: Value, ms: number): Value {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** `value`, except while `holding`: then the value it had when it last was not (a status waiting for a
 * check to come back keeps what it last knew, and does not flicker through what is half known). */
export function useHeldWhile<Value>(value: Value, holding: boolean): Value {
  const held = useRef(value);
  if (!holding) held.current = value;
  return held.current;
}
