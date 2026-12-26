import { expect, test } from "vitest";

import { comparisonOf } from "../search";
import { pickOf, picksOf, toggled, uniqueName, without } from "./picks";

const A1 = { name: "A1", targets: ["experiment:sweep-1/probes/lr/000", "experiment:sweep-1/probes/lr/001"] };
const LAUNCH = { name: "sweep-2", targets: ["launch:sweep-2"] };
const FILE = { name: "train.yaml", targets: ["file:configs/train.yaml"] };

test("a side toggled is picked last, and taken out when what it names is picked already, whatever it is called", () => {
  const picked = toggled(toggled([], A1), LAUNCH);
  expect(picked).toEqual([A1, LAUNCH]);
  // The same experiments in another order, under another name: the same pick.
  expect(toggled(picked, { name: "again", targets: [...A1.targets].reverse() })).toEqual([LAUNCH]);
  expect(pickOf(picked, [...A1.targets].reverse())).toEqual(A1);
  expect(pickOf(picked, FILE.targets)).toBeUndefined();
  // What names nothing is no pick.
  expect(toggled(picked, { name: "empty", targets: [] })).toEqual(picked);
});

test("each pick has a name of its own, as the bridge reads a name", () => {
  const other = { name: "train.yaml", targets: ["file:campaigns/vit/train.yaml"] };
  const third = { name: "train.yaml", targets: ["file:campaigns/gpt/train.yaml"] };
  const picked = toggled(toggled(toggled([], FILE), other), third);
  expect(picked.map((pick) => pick.name)).toEqual(["train.yaml", "train.yaml (2)", "train.yaml (3)"]);
  expect(uniqueName([], "lr=3e-4, wide")).toBe("lr_3e-4_ wide");
  expect(uniqueName([], "  ")).toBe("side");
});

test("a pick is taken out by its name; the first left is the baseline of the comparison they open", () => {
  const picked = [A1, LAUNCH, FILE];
  expect(without(picked, "A1")).toEqual([LAUNCH, FILE]);
  expect(without(picked, "nothing")).toEqual(picked);
  const left = without(picked, "A1");
  expect(comparisonOf(left, left[0]!.name)).toMatchObject({ to: "/comparisons", search: { sides: [LAUNCH, FILE], baseline: "sweep-2", lens: "overview" } });
});

test("what a browser remembered is read as the Comparisons page reads its sides: anything else is dropped", () => {
  expect(picksOf([A1, LAUNCH])).toEqual([A1, LAUNCH]);
  expect(picksOf([A1, { name: "A1", targets: ["launch:other"] }, { name: "no targets", targets: [] }, { name: "odd", targets: ["nothing:here"] }, "text", null]))
    .toEqual([A1]);
  expect(picksOf("not a list")).toEqual([]);
  expect(picksOf(undefined)).toEqual([]);
});
