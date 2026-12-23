import { expect, test } from "vitest";

import type { Curves } from "../../../api/presentation";
import { namedAs } from "./RunCurves";

function line(session_id: string, group: string) {
  return { session_id, group, buckets: [], values: 0, nonfinite: 0, removed: [] };
}

const CURVES = {
  quantity: "loss", bucket_width: 1, first_iteration: null, last_iteration: null, cursor: "", notes: [],
  lines: [line("a/000", "G1"), line("a/001", "G1"), line("a/002", "G2")],
  bands: [{ group: "G1", members: 2, buckets: [], removed: [] }, { group: "G2", members: 1, buckets: [], removed: [] }],
} as unknown as Curves;

test("a seed group is named by the runs in it, as the reader knows them", () => {
  const configuration: Record<string, string> = { "a/000": "A1", "a/001": "A1", "a/002": "B2" };
  const named = namedAs(CURVES, (runs) => configuration[runs[0]!]!, (id) => `run ${id}`);
  expect(named.bands.map((band) => band.group)).toEqual(["A1", "B2"]);
  expect(named.lines.map((each) => each.group)).toEqual(["A1", "A1", "B2"]);
  expect(named.lines.map((each) => each.session_id)).toEqual(["run a/000", "run a/001", "run a/002"]);
});
