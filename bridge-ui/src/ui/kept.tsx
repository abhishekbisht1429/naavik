/** State that outlives its component: a page left and come back to (back,
 * a link) is as it was left -- what is open, zoomed, picked. Kept in memory
 * per page tab (the root route holds the store: `KeptStore`), until the
 * control room is reloaded; the most recently used `KEPT_AT_MOST` are kept.
 * Outside a store, plain state. */

import { createContext, type Dispatch, type ReactNode, type SetStateAction, useContext, useEffect, useState } from "react";

/** How many kept states a store holds at most: older ones are forgotten. */
const KEPT_AT_MOST = 200;

const Store = createContext<Map<string, unknown> | null>(null);

/** A store of kept states for what is inside it. */
export function KeptStore({ children }: { children: ReactNode }) {
  const [store] = useState(() => new Map<string, unknown>());
  return <Store.Provider value={store}>{children}</Store.Provider>;
}

/** `useState`, kept under `key` (one per page and thing kept: `tree:<launch>`). */
export function useKept<T>(key: string, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const store = useContext(Store);
  const [value, setValue] = useState<T>(() =>
    store?.has(key) ? (store.get(key) as T) : typeof initial === "function" ? (initial as () => T)() : initial);
  useEffect(() => {
    if (!store) return;
    store.delete(key);              // the most recently used last
    store.set(key, value);
    while (store.size > KEPT_AT_MOST) store.delete(store.keys().next().value!);
  }, [store, key, value]);
  return [value, setValue];
}
