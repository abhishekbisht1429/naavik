/** State that outlives its component, in two ways.
 *
 * `useKept`: what is in hand on a page (picked, zoomed, compared, its charts): a page left and come back to (back, a
 * link, its tab closed and the page opened again) is as it was left. Kept in memory by the control room (the root
 * route holds the store, `KeptStore`, and every page tab is inside it: a tab closed takes nothing with it), until
 * the control room is reloaded; the most recently used `KEPT_AT_MOST` are kept. Outside a store, plain state.
 *
 * `useRemembered`: how a page is looked at (what is hidden, drawn as what, in which order, how wide): remembered by
 * the browser, so it is the same after a reload, in another tab and the next day. What is asked (which data, what is
 * selected) belongs to the page's address instead, so that a copied link opens the same thing. */

import { createContext, type Dispatch, type ReactNode, type SetStateAction, useCallback, useContext, useEffect, useRef, useState } from "react";

/** How many kept states a store holds at most: older ones are forgotten. (A page keeps ten or so.) */
const KEPT_AT_MOST = 2000;

const Store = createContext<Map<string, unknown> | null>(null);

/** A store of kept states for what is inside it. One inside another is that other: a page tab (its own root
 * route, so its own `KeptStore`) keeps its pages' states in the control room's store, where they outlive the tab. */
export function KeptStore({ children }: { children: ReactNode }) {
  const around = useContext(Store);
  const [own] = useState(() => new Map<string, unknown>());
  return <Store.Provider value={around ?? own}>{children}</Store.Provider>;
}

const first = <T,>(initial: T | (() => T)): T => (typeof initial === "function" ? (initial as () => T)() : initial);

/** `useState`, kept under `key` (one per page and thing kept: `tree:<launch>`). A key that changes while it is
 * mounted is another thing kept: what is kept under it is read, and nothing of the earlier one written over it. */
export function useKept<T>(key: string, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const store = useContext(Store);
  const read = () => (store?.has(key) ? (store.get(key) as T) : first(initial));
  const [held, setHeld] = useState<{ key: string; value: T }>(() => ({ key, value: read() }));
  const now = held.key === key ? held : { key, value: read() };
  if (now !== held) setHeld(now);
  const { value } = now;
  useEffect(() => {
    if (!store) return;
    store.delete(key);              // the most recently used last
    store.set(key, value);
    while (store.size > KEPT_AT_MOST) store.delete(store.keys().next().value!);
  }, [store, key, value]);
  const setValue = useCallback<Dispatch<SetStateAction<T>>>((next) => setHeld((before) => ({
    key: before.key, value: typeof next === "function" ? (next as (before: T) => T)(before.value) : next,
  })), []);
  return [value, setValue];
}

/** Where the browser remembers under: one namespace, its keys listed (the most recently set last) under `INDEX`. */
const REMEMBERED = "naavik.view.v1:";
const INDEX = "naavik.view.v1";
/** How many things are remembered at most: older ones are forgotten. */
const REMEMBERED_AT_MOST = 400;

function recalled<T>(key: string): { value: T } | null {
  try {
    const text = window.localStorage.getItem(REMEMBERED + key);
    return text === null ? null : { value: JSON.parse(text) as T };
  } catch {
    return null;
  }
}

function remember(key: string, value: unknown): void {
  try {
    const storage = window.localStorage;
    storage.setItem(REMEMBERED + key, JSON.stringify(value));
    const listed: unknown = JSON.parse(storage.getItem(INDEX) ?? "[]");
    const keys = [...(Array.isArray(listed) ? listed.filter((each): each is string => typeof each === "string" && each !== key) : []), key];
    for (const old of keys.splice(0, Math.max(0, keys.length - REMEMBERED_AT_MOST))) storage.removeItem(REMEMBERED + old);
    storage.setItem(INDEX, JSON.stringify(keys));
  } catch {
    // A browser that keeps nothing (its storage blocked or full): it is as it was while the page is open.
  }
}

/** Those showing something remembered, in this document: each told what is set under a key, and by whom. */
const SHOWING = new Set<(key: string, value: unknown, by: object) => void>();

/** `value` remembered under `key` unless something already is (tests: a page opened by a reader who chose it on
 * an earlier visit). */
export function rememberedBefore(key: string, value: unknown): void {
  if (recalled(key) === null) remember(key, value);
}

/** Everything remembered, forgotten (tests: each starts as a browser that has seen nothing). */
export function forgetRemembered(): void {
  try {
    const storage = window.localStorage;
    for (const key of Object.keys(storage)) if (key === INDEX || key.startsWith(REMEMBERED)) storage.removeItem(key);
  } catch {
    // Nothing kept, nothing to forget.
  }
}

/** `useState`, remembered by the browser under `key` (one per page and thing: `missionOverview:hidden:<file>`), for
 * values JSON can say. Only what is set is written (never a default), whatever else shows the same follows it
 * (another browser tab, or another part of this page: a page tab, a panel), and a key that changes while mounted is
 * another thing remembered. */
export function useRemembered<T>(key: string, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const read = () => recalled<T>(key)?.value ?? first(initial);
  const [held, setHeld] = useState<{ key: string; value: T }>(() => ({ key, value: read() }));
  const now = held.key === key ? held : { key, value: read() };
  if (now !== held) setHeld(now);
  const latest = useRef(now);
  latest.current = now;
  const setValue = useCallback<Dispatch<SetStateAction<T>>>((next) => {
    const before = latest.current;
    const value = typeof next === "function" ? (next as (before: T) => T)(before.value) : next;
    if (Object.is(value, before.value)) return;       // set to what it is: nothing to write, as `useState`
    latest.current = { key: before.key, value };
    remember(before.key, value);
    setHeld(latest.current);
    for (const told of [...SHOWING]) told(before.key, value, latest);
  }, []);
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key !== REMEMBERED + key) return;
      const found = recalled<T>(key);
      if (found) setHeld({ key, value: found.value });
    };
    // Set by another showing the same in this document (the browser tells only other documents).
    const set = (changed: string, value: unknown, by: object) => {
      if (changed !== key || by === latest) return;
      latest.current = { key, value: value as T };
      setHeld(latest.current);
    };
    window.addEventListener("storage", changed);
    SHOWING.add(set);
    return () => { window.removeEventListener("storage", changed); SHOWING.delete(set); };
  }, [key]);
  return [now.value, setValue];
}

/** Copies what is kept under each key ending `:<from>` to the same key ending `:<to>`: a thing kept in
 * several states (what is picked, open, drawn …) duplicated as another. Outside a store, nothing. */
export function useKeptCopy(): (from: string, to: string) => void {
  const store = useContext(Store);
  return useCallback((from: string, to: string) => {
    if (!store) return;
    for (const [key, value] of [...store]) {
      if (key.endsWith(`:${from}`)) store.set(`${key.slice(0, key.length - from.length)}${to}`, value);
    }
  }, [store]);
}
