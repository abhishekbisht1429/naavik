/** A list of files shown a week at a time: those changed in the last
 * `RECENT_DAYS` days, and **Load older** for the rest. An item whose time
 * is not known is always shown: nothing is hidden without a reason. */

import { Button } from "@mantine/core";
import { useState } from "react";

export const RECENT_DAYS = 7;

/** Whether an item changed at `modified` (ISO; null: not known) is shown by default. */
export function isRecent(modified: string | null | undefined, now: number = Date.now()): boolean {
  if (!modified) return true;
  const at = Date.parse(modified);
  return Number.isNaN(at) || now - at <= RECENT_DAYS * 24 * 3600 * 1000;
}

/** `items`, the recent ones only until `showOlder`; how many older ones are hidden. */
export function useRecent<T>(items: T[], modifiedOf: (item: T) => string | null | undefined) {
  const [all, setAll] = useState(false);
  const recent = items.filter((item) => isRecent(modifiedOf(item)));
  return { shown: all ? items : recent, older: all ? 0 : items.length - recent.length, showOlder: () => setAll(true) };
}

export function LoadOlder({ older, onClick }: { older: number; onClick: () => void }) {
  if (older === 0) return null;
  return (
    <Button size="compact-xs" variant="subtle" onClick={onClick} w="fit-content">
      Load older ({older})
    </Button>
  );
}
