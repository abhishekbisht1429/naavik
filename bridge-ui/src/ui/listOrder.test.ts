import { expect, test } from "vitest";

import { sortedBy } from "./listOrder";

const ITEMS = [
  { name: "b", modified: "2026-12-01T00:00:00Z" },
  { name: "a", modified: "2026-12-01T00:00:00Z" },
  { name: "c", modified: null },
  { name: "d", modified: "2026-12-10T00:00:00Z" },
  { name: "e", modified: "not a time" },
];
const by = { nameOf: (item: { name: string }) => item.name, modifiedOf: (item: { modified: string | null }) => item.modified };
const names = (items: { name: string }[]) => items.map((item) => item.name);

test("by last edit: newest first, equal ones by name, those without a known time last", () => {
  expect(names(sortedBy(ITEMS, "edited", by))).toEqual(["d", "a", "b", "c", "e"]);
});

test("by name; by folder leaves the order to the list's grouping; the items given are not changed", () => {
  expect(names(sortedBy(ITEMS, "name", by))).toEqual(["a", "b", "c", "d", "e"]);
  expect(names(sortedBy(ITEMS, "folder", by))).toEqual(["b", "a", "c", "d", "e"]);
  expect(names(ITEMS)).toEqual(["b", "a", "c", "d", "e"]);
});
