import { expect, test } from "vitest";

import type { AnalysisQuantity } from "../../api/analysis";
import { type AxesOf, type ChartAxis, chartOf, needsY, needsZ, xChoices, yChoices, zChoices } from "./chartAxes";

const quantity = (name: string, axis: string | null = null, entries: string[] = []): AnalysisQuantity =>
  ({ name, kind: axis ? "family" : "scalar", axis, entries, role: "sample", fields: ["mean"], weight: null, weighs: [], analyses: 4,
    axes: axis ? [{ name: axis, labels: entries }] : [] });

const AXES: AxesOf = {
  quantities: [quantity("acc"), quantity("loss"), quantity("norm", "layer", ["fc1", "fc2"])],
  settings: [{ name: "lr", label: "lr", values: [0.1, 0.5] }, { name: "wd", label: "wd", values: [0, 1] }],
};

const keys = (choices: { key: string }[]) => choices.map((each) => each.key);
const axis = (key: string): ChartAxis => [...xChoices(AXES), ...yChoices({ kind: "training" }, AXES), ...yChoices({ kind: "entries", quantity: "norm" }, AXES)]
  .find((each) => each.key === key)!.axis;

test("across: the training, each single value, a quantity's entries, or a setting", () => {
  expect(keys(xChoices(AXES))).toEqual(["training", "value:acc", "value:loss", "value:norm/fc1", "value:norm/fc2", "entries:norm", "setting:lr", "setting:wd"]);
  expect(xChoices(AXES).find((each) => each.key === "value:norm/fc1")!.label).toBe("norm · fc1");
});

test("up: only what goes with what is across", () => {
  expect(keys(yChoices(axis("training"), AXES))).toEqual(["value:acc", "value:loss", "value:norm/fc1", "value:norm/fc2",
    "moved:acc", "moved:loss", "moved:norm", "entries:norm"]);
  expect(keys(yChoices(axis("entries:norm"), AXES))).toEqual(["each-entry:norm"]);
  expect(keys(yChoices(axis("value:acc"), AXES))).toEqual(["value:loss", "value:norm/fc1", "value:norm/fc2"]);       // not itself
  expect(keys(yChoices(axis("setting:lr"), AXES))).toEqual(["value:acc", "value:loss", "value:norm/fc1", "value:norm/fc2", "setting:wd"]);
  expect([needsY(axis("value:acc")), needsY(axis("training")), needsY(axis("setting:lr"))]).toEqual([false, true, true]);   // a value alone is a chart
});

test("a third: of a quantity's entries, its values (needed); of two values, a third value; of two settings, the value (needed)", () => {
  expect([keys(zChoices(axis("training"), axis("entries:norm"), AXES)), needsZ(axis("training"), axis("entries:norm"))]).toEqual([["each-entry:norm"], true]);
  expect(keys(zChoices(axis("value:acc"), axis("value:loss"), AXES))).toEqual(["value:norm/fc1", "value:norm/fc2"]);
  expect(needsZ(axis("value:acc"), axis("value:loss"))).toBe(false);
  expect([zChoices(axis("setting:lr"), axis("setting:wd"), AXES).length, needsZ(axis("setting:lr"), axis("setting:wd"))]).toEqual([4, true]);
  expect(zChoices(axis("training"), axis("value:acc"), AXES)).toEqual([]);
});

test("each choice of axes is the chart it makes; an incomplete or mismatched one is none", () => {
  const made = (x: string, y: string | null, z: string | null = null) => chartOf(axis(x), y ? axis(y) : null, z ? axis(z) : null, AXES);
  expect(made("value:acc", null)).toEqual({ kind: "spread", quantity: "acc", entry: null });
  expect(made("value:norm/fc2", null)).toEqual({ kind: "spread", quantity: "norm", entry: "fc2" });
  expect(made("training", "value:norm/fc1")).toEqual({ kind: "through", quantity: "norm", entry: "fc1" });
  expect(made("training", "moved:norm")).toEqual({ kind: "moved", quantity: "norm", entry: null });
  expect(made("training", "entries:norm", "each-entry:norm")).toEqual({ kind: "each-run", quantity: "norm", entry: null });
  expect(made("entries:norm", "each-entry:norm")).toEqual({ kind: "at-point", quantity: "norm", entry: null });
  expect(made("value:acc", "value:loss", "value:norm/fc1")).toEqual(
    { kind: "against", quantity: "acc", entry: null, against: { x: "acc", y: "loss", z: "norm/fc1", colourBy: null } });
  expect(made("setting:lr", "value:acc")).toEqual({ kind: "over-settings", quantity: "acc", entry: null, laidOut: { rows: "lr", columns: null, fixed: {} } });
  expect(made("setting:lr", "setting:wd", "value:norm/fc2")).toEqual(
    { kind: "over-settings", quantity: "norm", entry: "fc2", laidOut: { rows: "wd", columns: "lr", fixed: {} } });   // across: the columns
  for (const [x, y, z] of [["training", null, null], ["training", "entries:norm", null], ["setting:lr", "setting:wd", null], ["entries:norm", "value:acc", null]] as const) {
    expect(made(x, y, z)).toBeNull();
  }
});
