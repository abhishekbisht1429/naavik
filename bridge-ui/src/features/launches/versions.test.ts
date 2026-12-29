import { expect, test } from "vitest";

import { currentVersionText, versionHistory, versionLabels } from "./versions";

const at = (day: number) => `2026-12-0${day}T09:00:00Z`;

test("versions are said by the core's numbers, and the current one is said", () => {
  const labels = versionLabels([
    { mission: "third", created: at(3), mission_file_version: "aaa", version_number: 1 },
    { mission: "second", created: at(2), mission_file_version: "bbb", version_number: 2 },
  ], "bbb");

  expect(Object.fromEntries(labels)).toEqual({
    second: { label: "v2", current: true },
    third: { label: "v1", current: false },
  });
});

test("a version that is not known is said so, and so is whether one is current when the file's is not", () => {
  const labels = versionLabels([
    { mission: "old", created: at(1), mission_file_version: null },
    { mission: "new", created: at(2), mission_file_version: "aaa", version_number: 1 },
  ], null);

  expect(labels.get("old")).toEqual({ label: "unknown", current: null });
  expect(labels.get("new")).toEqual({ label: "v1", current: null });
});

test("a file's history lists each version launched, newest first, with its launches", () => {
  const launches = [
    { mission: "a", created: "2026-12-01T09:00:00Z", mission_file_version: "x", version_number: 1 },
    { mission: "b", created: "2026-12-02T09:00:00Z", mission_file_version: "x", version_number: 1 },
    { mission: "c", created: "2026-12-03T09:00:00Z", mission_file_version: "y", version_number: 2 },
    { mission: "d", created: "2026-12-04T09:00:00Z", mission_file_version: null },
  ];
  expect(versionHistory(launches, "y")).toEqual([
    { version: "y", label: "v2", launches: 1, first: "2026-12-03T09:00:00Z", newest: "c", current: true },
    { version: "x", label: "v1", launches: 2, first: "2026-12-01T09:00:00Z", newest: "b", current: false },
  ]);
});

test("the file now is said by the version a launch ran, or as not launched yet since its newest", () => {
  const launches = [
    { mission: "a", created: "2026-12-01T09:00:00Z", mission_file_version: "x", version_number: 1 },
    { mission: "b", created: "2026-12-02T09:00:00Z", mission_file_version: "y", version_number: 2 },
  ];
  expect(currentVersionText(launches, "x")).toBe("v1");
  expect(currentVersionText(launches, "z")).toBe("not launched yet (edited since v2)");
  expect(currentVersionText([], "z")).toBe("not launched yet");
  expect(currentVersionText(launches, null)).toBeNull();
});
