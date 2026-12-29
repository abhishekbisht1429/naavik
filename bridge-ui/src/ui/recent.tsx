/** A list of files shown a week at a time: those changed in the last
 * `RECENT_DAYS` days, and **Load older** for the rest. An item whose time
 * is not known is always shown: nothing is hidden without a reason. */

import { Button, Divider } from "@mantine/core";
import { type ReactNode, useState } from "react";

export const RECENT_DAYS = 7;

/** Whether an item changed at `modified` (ISO; null: not known) is shown by default. */
export function isRecent(modified: string | null | undefined, now: number = Date.now()): boolean {
  if (!modified) return true;
  const at = Date.parse(modified);
  return Number.isNaN(at) || now - at <= RECENT_DAYS * 24 * 3600 * 1000;
}

/** Recent and pinned items until `showOlder`; pinned ones first, even when old. */
export function useRecent<T>(items: T[], modifiedOf: (item: T) => string | null | undefined,
  pinnedOf: (item: T) => boolean = () => false) {
  const [all, setAll] = useState(false);
  const visible = all ? items : items.filter((item) => pinnedOf(item) || isRecent(modifiedOf(item)));
  const pinnedItems = visible.filter(pinnedOf);
  const shown = [...pinnedItems, ...visible.filter((item) => !pinnedOf(item))];
  return { shown, pinned: pinnedItems.length, older: all ? 0 : items.length - visible.length, showOlder: () => setAll(true) };
}

/** The line between a list's pinned items and the others, labelled. */
export function PinnedLine() {
  return <Divider label="Others" labelPosition="left" my={2} />;
}

/** `items`, the first `pinned` of them pinned: a line between those and the others, when there are
 * both. */
export function PinnedFirst<T>({ items, pinned, children: row }: { items: T[]; pinned: number; children: (item: T) => ReactNode }) {
  return (
    <>
      {items.slice(0, pinned).map(row)}
      {pinned > 0 && pinned < items.length && <PinnedLine />}
      {items.slice(pinned).map(row)}
    </>
  );
}

export function LoadOlder({ older, onClick }: { older: number; onClick: () => void }) {
  if (older === 0) return null;
  return (
    <Button size="compact-xs" variant="subtle" onClick={onClick} w="fit-content">
      Load older ({older})
    </Button>
  );
}
