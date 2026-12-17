/** Browser-local shortcuts for repository files, shared by the file lists. */

import { ActionIcon, Tooltip } from "@mantine/core";
import { IconPin, IconPinFilled } from "@tabler/icons-react";
import { useEffect, useMemo, useState } from "react";

import { useDomain } from "../../api/hooks";

const keyOf = (repository: string) => `naavik.pinnedFiles.v1:${repository}`;

function readPins(repository: string | undefined): Set<string> {
  if (!repository) return new Set();
  try {
    const saved = JSON.parse(localStorage.getItem(keyOf(repository)) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((path): path is string => typeof path === "string") : []);
  } catch {
    return new Set();
  }
}

export function usePinnedFiles() {
  const repository = useDomain("/api/v1/meta", {}, { staleTime: Infinity }).data?.repository;
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState(false);
  useEffect(() => {
    const changed = () => setRevision((value) => value + 1);
    const stored = (event: StorageEvent) => { if (repository && event.key === keyOf(repository)) changed(); };
    window.addEventListener("naavik-pins-changed", changed);
    window.addEventListener("storage", stored);
    return () => {
      window.removeEventListener("naavik-pins-changed", changed);
      window.removeEventListener("storage", stored);
    };
  }, [repository]);
  const pins = useMemo(() => readPins(repository), [repository, revision]);
  const isPinned = (path: string) => pins.has(path);
  const write = (next: Set<string>) => {
    if (!repository) return;
    try {
      localStorage.setItem(keyOf(repository), JSON.stringify([...next]));
      setError(false);
      setRevision((value) => value + 1);
      window.dispatchEvent(new Event("naavik-pins-changed"));
    } catch {
      setError(true);
    }
  };
  const toggle = (path: string) => {
    const next = new Set(pins);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    write(next);
  };
  /** A renamed file keeps its pin: `from`'s pin becomes `to`'s. */
  const follow = (from: string, to: string) => {
    if (!pins.has(from)) return;
    const next = new Set(pins);
    next.delete(from);
    next.add(to);
    write(next);
  };
  return { isPinned, toggle, follow, ready: Boolean(repository), error };
}

export type FilePins = ReturnType<typeof usePinnedFiles>;

export function PinFile({ path, pins }: { path: string; pins: FilePins }) {
  const pinned = pins.isPinned(path);
  const label = `${pinned ? "Unpin" : "Pin"} ${path}`;
  return (
    <Tooltip label={label}>
      <ActionIcon size="xs" variant={pinned ? "light" : "subtle"} aria-label={label}
        aria-pressed={pinned} disabled={!pins.ready} onClick={() => pins.toggle(path)}>
        {pinned ? <IconPinFilled size={14} /> : <IconPin size={14} />}
      </ActionIcon>
    </Tooltip>
  );
}

export function pinnedFirst<T>(items: T[], pathOf: (item: T) => string, isPinned: (path: string) => boolean): T[] {
  return [...items.filter((item) => isPinned(pathOf(item))), ...items.filter((item) => !isPinned(pathOf(item)))];
}
