import { expect, test } from "vitest";

import type { ChartCheck } from "../../api/presentation";
import { chartTitle, figureSlots, pickKey, placedIn, removedFrom, swapped, throughTraining, valuesOf } from "./chartPicks";

const PLACE = "place along training";
const acc = { measure: { quantity: "acc", field: null } };
const loss = { measure: { quantity: "loss", field: null } };
const lr = { coordinate: "lr" };

const measure = (quantity: string, more: Partial<ChartCheck["measures"][number]> = {}) =>
  ({ quantity, field: null, entry: null, change: null, distance: "l2", name: quantity, ...more });
const check = (form: string | null, keep: string[], measures: ChartCheck["measures"]): ChartCheck =>
  ({ complete: form !== null, form, keep, measures, reason: form ? null : "place a measure", offers: [] });

test("a pick put where another is takes its place; put again elsewhere, it moves; a slot cleared holds nothing", () => {
  const picked = placedIn(placedIn({}, "x", lr), "y", acc);
  expect(placedIn(picked, "x", loss)).toEqual({ x: loss, y: acc });
  expect(placedIn(picked, "colour", acc)).toEqual({ x: lr, colour: acc });
  // The same quantity's other value of each analysis is the same measure; another entry or a change is another.
  expect(pickKey({ measure: { quantity: "acc", field: "max" } })).toBe(pickKey(acc));
  expect(pickKey({ measure: { quantity: "acc", change: "previous" } })).not.toBe(pickKey(acc));
  expect(pickKey({ measure: { quantity: "acc", change: "previous", distance: "relative" } })).not.toBe(pickKey({ measure: { quantity: "acc", change: "previous" } }));
  expect(removedFrom(picked, "x")).toEqual({ y: acc });
});

test("across and up swap, either of them empty", () => {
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

test("a chart is called by its measures, as the core names them once checked, and what they are over, against or their spread", () => {
  const change = measure("acc", { change: "previous", name: "acc: change from the previous checkpoint" });
  expect(chartTitle({ x: { coordinate: PLACE }, y: { measure: { quantity: "acc", change: "previous" } } }, check("lines", [PLACE], [change])))
    .toBe("acc: change from the previous checkpoint · through training");
  expect(chartTitle({ x: { coordinate: PLACE }, y: { measure: { quantity: "norm", entry: "fc1" } } })).toBe("norm/fc1 · through training");   // not checked yet
  expect(chartTitle({ x: lr, y: { coordinate: "wd" }, colour: acc })).toBe("acc · over lr and wd");
  expect(chartTitle({ x: acc, y: loss })).toBe("loss against acc");
  expect(chartTitle({ x: acc, y: loss, z: { measure: { quantity: "n" } } })).toBe("loss against acc and n");
  expect(chartTitle({ y: acc })).toBe("acc · spread over the analyses");
  expect(chartTitle({ x: { coordinate: PLACE } })).toBe("training");
  expect(chartTitle({})).toBe("nothing picked");
});

test("only one value through training has numbers, a row per run: not its change, nor over anything else", () => {
  expect(valuesOf(check("lines", [PLACE], [measure("norm", { entry: "fc2", field: "max" })]))).toEqual({ quantity: "norm", field: "max", entry: "fc2" });
  expect(valuesOf(check("lines", [PLACE], [measure("acc", { change: "final" })]))).toBeNull();
  expect(valuesOf(check("lines", ["lr"], [measure("acc")]))).toBeNull();
  expect(valuesOf(check("grid", [PLACE, "layer"], [measure("norm")]))).toBeNull();
  expect(valuesOf(check(null, [PLACE], []))).toBeNull();
});
