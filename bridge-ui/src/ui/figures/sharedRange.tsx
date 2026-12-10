/** Figures that move together: inside one `SharedRange`, what a reader
 * shows in one figure (a zoom, a pan, a step, following the latest,
 * everything) every other figure there shows too. Outside one, each
 * figure moves alone. */

import { createContext, type ReactNode, useContext, useState } from "react";

/** What one figure tells the others to show. */
export type RangeCommand = { kind: "show"; first: number; last: number } | { kind: "follow"; width: number } | { kind: "everything" };

export interface RangeChannel {
  /** Tells every figure listening but `from` to show what `command` says. */
  tell: (from: symbol, command: RangeCommand) => void;
  /** Listens as `me`: told at once what was last told, if anything was. */
  listen: (me: symbol, listener: (command: RangeCommand) => void) => () => void;
}

function rangeChannel(): RangeChannel {
  const listeners = new Map<symbol, (command: RangeCommand) => void>();
  let last: RangeCommand | null = null;
  return {
    tell: (from, command) => {
      last = command;
      for (const [me, listener] of listeners) if (me !== from) listener(command);
    },
    listen: (me, listener) => {
      listeners.set(me, listener);
      if (last !== null) listener(last);
      return () => { listeners.delete(me); };
    },
  };
}

const SharedRangeContext = createContext<RangeChannel | null>(null);

/** The figures inside move together. */
export function SharedRange({ children }: { children: ReactNode }) {
  const [channel] = useState(rangeChannel);
  return <SharedRangeContext.Provider value={channel}>{children}</SharedRangeContext.Provider>;
}

/** The channel of the `SharedRange` this figure is in (null: none). */
export function useSharedRange(): RangeChannel | null {
  return useContext(SharedRangeContext);
}
