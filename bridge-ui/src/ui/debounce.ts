/** A value that follows another once it has stopped changing. */

import { useEffect, useState } from "react";

/** `value`, once it has been the same for `ms` (as typing settles). */
export function useDebounced<Value>(value: Value, ms: number): Value {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
