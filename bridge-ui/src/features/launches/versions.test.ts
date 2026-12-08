import { expect, test } from "vitest";

import { currentVersionText, versionHistory, versionLabels } from "./versions";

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

test("a file's history lists each version launched, newest first, with its launches", () => {
  const launches = [
    { mission: "a", created: "2026-12-01T09:00:00Z", mission_file_version: "x" },
    { mission: "b", created: "2026-12-02T09:00:00Z", mission_file_version: "x" },
    { mission: "c", created: "2026-12-03T09:00:00Z", mission_file_version: "y" },
    { mission: "d", created: "2026-12-04T09:00:00Z", mission_file_version: null },
  ];
  expect(versionHistory(launches, "y")).toEqual([
    { version: "y", label: "v2", launches: 1, first: "2026-12-03T09:00:00Z", newest: "c", current: true },
    { version: "x", label: "v1", launches: 2, first: "2026-12-01T09:00:00Z", newest: "b", current: false },
  ]);
});

test("the file now is said by the version a launch ran, or as not launched yet since its newest", () => {
  const launches = [
    { mission: "a", created: "2026-12-01T09:00:00Z", mission_file_version: "x" },
    { mission: "b", created: "2026-12-02T09:00:00Z", mission_file_version: "y" },
  ];
  expect(currentVersionText(launches, "x")).toBe("v1");
  expect(currentVersionText(launches, "z")).toBe("not launched yet (edited since v2)");
  expect(currentVersionText([], "z")).toBe("not launched yet");
  expect(currentVersionText(launches, null)).toBeNull();
});
