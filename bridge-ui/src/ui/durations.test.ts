import { expect, test } from "vitest";

import { amountOf, walltimeSeconds, walltimeText } from "./durations";

test("a walltime is read and written as the files have it", () => {
  for (const text of ["00:15:00", "23:59:59", "1-12:00:00", "10-00:00:01"]) expect(walltimeText(walltimeSeconds(text)!)).toBe(text);
  expect(walltimeText(walltimeSeconds("48:00:00")!)).toBe("2-00:00:00");
  expect(walltimeText(0)).toBeUndefined();
  for (const text of ["", "1h", "01:60:00", "01:00:60", "100:00:00", "1:2"]) expect(walltimeSeconds(text)).toBeNull();
});

test("an amount is its number and one of the units", () => {
  expect(amountOf("64G", ["M", "G"])).toEqual({ amount: 64, unit: "G" });
  for (const text of ["64", "64K", "G", "1.5G", "64 G"]) expect(amountOf(text, ["M", "G"])).toBeNull();
});
