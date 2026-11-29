import { expect, test } from "vitest";

import { ago, size, valueText } from "./format";

test("a time reads relative to now", () => {
  const now = new Date("2026-11-27T12:00:00Z");
  expect(ago("2026-11-27T11:57:00Z", now)).toBe("3 minutes ago");
  expect(ago("2026-11-25T12:00:00Z", now)).toBe("2 days ago");
  expect(ago(null, now)).toBe("");
  expect(ago("not a time", now)).toBe("not a time");
});

test("values read as one line", () => {
  expect(valueText(0.123456789)).toBe("0.123457");
  expect(valueText(42)).toBe("42");
  expect(valueText("as is")).toBe("as is");
  expect(valueText({ a: [1] })).toBe('{"a":[1]}');
  expect(valueText(null)).toBe("");
});

test("a size is in the unit that reads best", () => {
  expect(size(0)).toBe("0 B");
  expect(size(1023)).toBe("1023 B");
  expect(size(1536)).toBe("1.5 KiB");
  expect(size(20 * 1024 * 1024)).toBe("20 MiB");
  expect(size(5 * 1024 ** 5)).toBe("5120 TiB");
});
