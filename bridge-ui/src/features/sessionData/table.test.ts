import { expect, test } from "vitest";

import { numericColumn, readCsv } from "./table";

test("a table is read as Python's csv module writes it", () => {
  const table = readCsv('layer,note,norm\nfc1,"a, b",0.5\nfc2,"says ""hi""",nan\r\nfc3,,inf\n');
  expect(table.columns).toEqual(["layer", "note", "norm"]);
  expect(table.rows).toEqual([["fc1", "a, b", "0.5"], ["fc2", 'says "hi"', "nan"], ["fc3", "", "inf"]]);
  expect(numericColumn(table, 2)).toEqual([0.5, NaN, Infinity]);
  expect(numericColumn(table, 0)).toBeNull(); // names
  expect(numericColumn(table, 1)).toBeNull(); // an empty cell is not a number
});

test("a table whose rows differ in length is refused", () => {
  expect(() => readCsv("a,b\n1,2\n3\n")).toThrow("row 2 has 1 cells, the header 2");
});
