import { expect, test } from "vitest";

import { type ConfigVersion, historyRows } from "./history";

const version = (id: string, minute: number, origin = "canvas"): ConfigVersion => ({
  id, parent: null, time: new Date(Date.UTC(2026, 11, 9, 10, minute)).toISOString(), origin, summary: id,
  files: ["a.yaml"], about: ["a.yaml"], undoes: null, redoes: null, restores: null, launches: [],
});

const ids = (rows: ReturnType<typeof historyRows>) => rows.map((row) => row.versions.map((item) => item.id));

test("edits of one origin minutes apart fold into one row, newest first", () => {
  expect(ids(historyRows([version("c", 9), version("b", 6), version("a", 2)]))).toEqual([["c", "b", "a"]]);
});

test("a long pause, another origin, or an undo, redo, restore or outside change starts another row", () => {
  const rows = historyRows([
    version("g", 50), version("f", 30), version("e", 29, "editor"), version("d", 28, "undo"),
    version("c", 27, "undo"), version("b", 26, "outside change"), version("a", 25),
  ]);
  expect(ids(rows)).toEqual([["g"], ["f"], ["e"], ["d"], ["c"], ["b"], ["a"]]);
});

test("no versions, no rows", () => {
  expect(historyRows([])).toEqual([]);
});
