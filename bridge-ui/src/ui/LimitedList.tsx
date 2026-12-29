/** A list showing its first `limit` items, the rest on "Show more" (and "Hide" again). */

import { Button, Stack } from "@mantine/core";
import { type ReactNode, useState } from "react";

export function LimitedList<Item>({ items, limit, label, children: row, maw }: {
  items: Item[];
  limit: number;
  /** Its accessible name. */
  label: string;
  children: (item: Item) => ReactNode;
  /** How wide it may grow. */
  maw?: number;
}) {
  const [all, setAll] = useState(false);
  return (
    <Stack gap={0} aria-label={label} maw={maw}>
      {(all ? items : items.slice(0, limit)).map(row)}
      {items.length > limit && (
        <Button size="compact-xs" variant="subtle" w="fit-content" mt={2} aria-expanded={all} onClick={() => setAll((open) => !open)}>
          {all ? "Hide" : `Show more (${items.length - limit})`}
        </Button>
      )}
    </Stack>
  );
}
