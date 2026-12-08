import { expect, test } from "vitest";

import { versionLabels } from "./versions";

const at = (day: number) => `2026-12-0${day}T09:00:00Z`;

test("versions are numbered in the order each was first launched, and the current one is said", () => {
  const labels = versionLabels([
    { mission: "third", created: at(3), mission_file_version: "aaa" },
    { mission: "first", created: at(1), mission_file_version: "aaa" },
    { mission: "second", created: at(2), mission_file_version: "bbb" },
  ], "bbb");

  expect(Object.fromEntries(labels)).toEqual({
    first: { label: "v1", current: false },
    second: { label: "v2", current: true },
    third: { label: "v1", current: false },
  });
});

test("a version that is not known is said so, and so is whether one is current when the file's is not", () => {
  const labels = versionLabels([
    { mission: "old", created: at(1), mission_file_version: null },
    { mission: "new", created: at(2), mission_file_version: "aaa" },
  ], null);

  expect(labels.get("old")).toEqual({ label: "unknown", current: null });
  expect(labels.get("new")).toEqual({ label: "v1", current: null });
});

test("a launch whose time is not known counts as launched last", () => {
  const labels = versionLabels([
    { mission: "untimed", created: null, mission_file_version: "zzz" },
    { mission: "timed", created: at(1), mission_file_version: "aaa" },
  ], null);

  expect(labels.get("timed")?.label).toBe("v1");
  expect(labels.get("untimed")?.label).toBe("v2");
});
