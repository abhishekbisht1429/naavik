import { expect, test } from "vitest";

import type { AnalysisSetting } from "../../api/analysis";
import type { ChartCheck } from "../../api/presentation";
import { chartTitle, coordinateNames, figureSlots, fieldKey, placedIn, removedFrom, swapped, throughTraining, valuesOf } from "./chartEncoding";

const PLACE = "place along training";
const acc = { measure: { quantity: "acc", field: null } };
const loss = { measure: { quantity: "loss", field: null } };
const lr = { coordinate: "lr" };

const measure = (quantity: string, more: Partial<ChartCheck["measures"][number]> = {}) =>
  ({ quantity, field: null, entry: null, change: null, distance: "l2", name: quantity, ...more });
const check = (form: string | null, keep: string[], measures: ChartCheck["measures"]): ChartCheck =>
  ({ complete: form !== null, form, keep, measures, reason: form ? null : "place a measure", offers: [] });

test("a field put where another is takes its place; put again elsewhere, it moves; a channel cleared holds nothing", () => {
  const picked = placedIn(placedIn({}, "x", lr), "y", acc);
  expect(placedIn(picked, "x", loss)).toEqual({ x: loss, y: acc });
  expect(placedIn(picked, "colour", acc)).toEqual({ x: lr, colour: acc });
  // The same quantity's other value of each analysis is the same measure; another entry or a change is another.
  expect(fieldKey({ measure: { quantity: "acc", field: "max" } })).toBe(fieldKey(acc));
  expect(fieldKey({ measure: { quantity: "acc", change: "previous" } })).not.toBe(fieldKey(acc));
  expect(fieldKey({ measure: { quantity: "acc", change: "previous", distance: "relative" } })).not.toBe(fieldKey({ measure: { quantity: "acc", change: "previous" } }));
  expect(removedFrom(picked, "x")).toEqual({ y: acc });
});

test("x and y swap, either of them empty", () => {
  expect(swapped({ x: lr, y: acc, colour: loss }, "x", "y")).toEqual({ x: acc, y: lr, colour: loss });
  expect(swapped({ x: lr }, "x", "y")).toEqual({ y: lr });
});

test("the figure is told each measure by its place among the measures in slot order, as the core lists them", () => {
  expect(figureSlots({ colour: loss, y: acc, x: lr })).toEqual({ x: { coordinate: "lr" }, y: { measure: 0 }, colour: { measure: 1 } });
});

test("a quantity through training: its value up; with entry axes, each run's entries as a grid", () => {
  expect(throughTraining({ name: "acc", axes: [] }, "max")).toEqual({ x: { coordinate: PLACE }, y: { measure: { quantity: "acc", field: "max" } } });
  expect(throughTraining({ name: "norm", axes: ["layer"] })).toEqual({ x: { coordinate: PLACE }, y: { coordinate: "layer" }, colour: { measure: { quantity: "norm", field: null } } });
});

test("a chart is called \"y vs x\": its measures by their entry and transform, over its coordinates by their short names", () => {
  const names = coordinateNames("iteration", [{ name: "optimizer:optimizer.kwargs.lr", seed: false } as AnalysisSetting,
    { name: "optimizer:optimizer.kwargs.wd", seed: false } as AnalysisSetting]);
  const lrKey = { coordinate: "optimizer:optimizer.kwargs.lr" };
  expect(chartTitle({ x: { coordinate: PLACE }, y: acc }, names)).toBe("acc vs iteration");
  expect(chartTitle({ x: { coordinate: PLACE }, y: acc }, coordinateNames("share", []))).toBe("acc vs fraction of training");
  expect(chartTitle({ x: { coordinate: PLACE }, y: { measure: { quantity: "norm", entry: "fc1" } } }, names)).toBe("norm[fc1] vs iteration");
  expect(chartTitle({ x: { coordinate: PLACE }, y: { measure: { quantity: "acc", change: "previous" } } }, names)).toBe("Δacc (vs previous) vs iteration");
  expect(chartTitle({ x: { coordinate: PLACE }, y: { measure: { quantity: "acc", change: "final", distance: "relative", field: "max" } } }, names))
    .toBe("Δacc (vs final, relative) (max) vs iteration");
  expect(chartTitle({ x: lrKey, y: { coordinate: "optimizer:optimizer.kwargs.wd" }, colour: acc }, names)).toBe("acc vs lr × wd");
  expect(chartTitle({ x: lr, colour: acc }, names)).toBe("acc vs lr");   // a coordinate not named on the page: as itself
  expect(chartTitle({ x: acc, y: loss }, names)).toBe("loss vs acc");
  expect(chartTitle({ x: acc, y: loss, z: { measure: { quantity: "n" } } }, names)).toBe("loss vs acc and n");
  expect(chartTitle({ y: acc }, names)).toBe("acc distribution");
  expect(chartTitle({ x: { coordinate: PLACE } }, names)).toBe("iteration");
  expect(chartTitle({}, names)).toBe("empty chart");
});

test("only one value through training has numbers, a row per run: not its change, nor over anything else", () => {
  expect(valuesOf(check("lines", [PLACE], [measure("norm", { entry: "fc2", field: "max" })]))).toEqual({ quantity: "norm", field: "max", entry: "fc2" });
  expect(valuesOf(check("lines", [PLACE], [measure("acc", { change: "final" })]))).toBeNull();
  expect(valuesOf(check("lines", ["lr"], [measure("acc")]))).toBeNull();
  expect(valuesOf(check("grid", [PLACE, "layer"], [measure("norm")]))).toBeNull();
  expect(valuesOf(check(null, [PLACE], []))).toBeNull();
});
