/** Pins kept in this browser, per repository: one set of names per kind of thing pinned (files, charts).
 * Every list showing a kind sees its pins change at once, in this tab and the others. */

import { useEffect, useMemo, useState } from "react";

import { useDomain } from "../api/hooks";

/** The kinds pinned, each under its own storage key. */
export type PinKind = "files" | "charts";

const STORED: Record<PinKind, string> = { files: "naavik.pinnedFiles.v1", charts: "naavik.pinnedCharts.v1" };
const CHANGED = "naavik-pins-changed";

const keyOf = (kind: PinKind, repository: string) => `${STORED[kind]}:${repository}`;

function readPins(kind: PinKind, repository: string | undefined): Set<string> {
  if (!repository) return new Set();
  try {
    const saved = JSON.parse(localStorage.getItem(keyOf(kind, repository)) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((name): name is string => typeof name === "string") : []);
  } catch {
    return new Set();
  }
}

/** The pins of `kind`: whether a name is pinned, pinning or unpinning one, and one renamed keeping its pin. */
export function usePins(kind: PinKind) {
  const repository = useDomain("/api/v1/meta", {}, { staleTime: Infinity }).data?.repository;
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState(false);
  useEffect(() => {
    const changed = () => setRevision((value) => value + 1);
    const stored = (event: StorageEvent) => { if (repository && event.key === keyOf(kind, repository)) changed(); };
    window.addEventListener(CHANGED, changed);
    window.addEventListener("storage", stored);
    return () => {
      window.removeEventListener(CHANGED, changed);
      window.removeEventListener("storage", stored);
    };
  }, [kind, repository]);
  const pins = useMemo(() => readPins(kind, repository), [kind, repository, revision]);
  const isPinned = (name: string) => pins.has(name);
  const write = (next: Set<string>) => {
    if (!repository) return;
    try {
      localStorage.setItem(keyOf(kind, repository), JSON.stringify([...next]));
      setError(false);
      setRevision((value) => value + 1);
      window.dispatchEvent(new Event(CHANGED));
    } catch {
      setError(true);
    }
  };
  const toggle = (name: string) => {
    const next = new Set(pins);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    write(next);
  };
  /** A renamed one keeps its pin: `from`'s pin becomes `to`'s. */
  const follow = (from: string, to: string) => {
    if (!pins.has(from)) return;
    const next = new Set(pins);
    next.delete(from);
    next.add(to);
    write(next);
  };
  return { isPinned, toggle, follow, ready: Boolean(repository), error };
}

export type Pins = ReturnType<typeof usePins>;
