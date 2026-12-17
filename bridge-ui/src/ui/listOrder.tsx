/** How a list of files is ordered: by when each was last edited (newest first: the default), by name, or (a
 * list that groups them) by folder; the choice kept per list in this browser. */

import { Group, SegmentedControl, Text } from "@mantine/core";
import { useState } from "react";

export type ListOrder = "edited" | "name" | "folder";

const LABELS: Record<ListOrder, string> = { edited: "Last edited", name: "Name", folder: "Folder" };

const keyOf = (list: string) => `naavik.listOrder.v1:${list}`;

/** `items` in `order` ("folder" leaves them as they are: the list groups them): newest edit first (those whose
 * time is not known last), or by name; equal ones by name. */
export function sortedBy<T>(items: T[], order: ListOrder, { nameOf, modifiedOf }: {
  nameOf: (item: T) => string; modifiedOf: (item: T) => string | null | undefined;
}): T[] {
  if (order === "folder") return items;
  const byName = (a: T, b: T) => nameOf(a).localeCompare(nameOf(b));
  if (order === "name") return [...items].sort(byName);
  const time = (item: T) => {
    const at = Date.parse(modifiedOf(item) ?? "");
    return Number.isNaN(at) ? -Infinity : at;
  };
  return [...items].sort((a, b) => time(b) - time(a) || byName(a, b));
}

/** The order chosen for the list `list` (one of `orders`, the first by default), kept in this browser. */
export function useListOrder(list: string, orders: ListOrder[]): [ListOrder, (order: ListOrder) => void] {
  const [order, setOrder] = useState<ListOrder>(() => {
    try {
      const saved = localStorage.getItem(keyOf(list));
      return orders.includes(saved as ListOrder) ? saved as ListOrder : orders[0]!;
    } catch {
      return orders[0]!;
    }
  });
  const choose = (next: ListOrder) => {
    setOrder(next);
    try {
      localStorage.setItem(keyOf(list), next);
    } catch {
      // Not kept: this visit still uses it.
    }
  };
  return [order, choose];
}

/** "Sort" and the orders a list offers. */
export function SortControl({ value, orders, onChange, label }: {
  value: ListOrder; orders: ListOrder[]; onChange: (order: ListOrder) => void;
  /** What is sorted, for a screen reader ("Sort sessions"). */
  label: string;
}) {
  return (
    <Group gap={6} wrap="nowrap">
      <Text size="xs" c="dimmed">Sort</Text>
      <SegmentedControl size="xs" aria-label={label} value={value} onChange={(next) => onChange(next as ListOrder)}
        data={orders.map((order) => ({ value: order, label: LABELS[order] }))} />
    </Group>
  );
}
