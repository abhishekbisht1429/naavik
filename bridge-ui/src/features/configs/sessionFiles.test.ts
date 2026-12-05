import { expect, test } from "vitest";

import { sessionFileChoices } from "./sessionFiles";

const FILES = [
  { path: "configs/train.yaml", problem: null, session_type: "training" },
  { path: "configs/probe.yaml", problem: null, session_type: "analysis" },
  { path: "configs/broken.yaml", problem: "missing.yaml not found", session_type: null },
];

test("a session type is offered its own files, and those that do not load are said but not choosable", () => {
  expect(sessionFileChoices(FILES, "analysis")).toEqual([
    { group: "Analysis session files", items: [{ value: "configs/probe.yaml", label: "configs/probe.yaml" }] },
    { group: "Not loading", items: [{ value: "configs/broken.yaml", label: "configs/broken.yaml (does not load: missing.yaml not found)", disabled: true }] },
  ]);
  expect(sessionFileChoices(FILES, "training")[0]!.items.map((item) => item.value)).toEqual(["configs/train.yaml"]);
});

test("a group with no files is left out", () => {
  expect(sessionFileChoices(FILES.slice(0, 1), "analysis")).toEqual([]);
});
