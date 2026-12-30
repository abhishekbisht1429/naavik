import { describe, expect, test } from "vitest";

import { type ConfigNode, nodeOf, plainOf, withOverrides, withoutOverride } from "../configs/session";
import type { ImportPreview } from "./canvas";
import { broughtOnlyBy, expectedParts, freeImportSuffix, importedName, importInsertion, importNamed, importRemoval, importSuffixProblem, importWiresOf,
  namedToImport, withExpected } from "./imports";
import { type Changes, describePin, type Pin } from "./wiring";

/** `session` once `changes` are made to it (nothing of it an earlier edit's). */
const after = (session: ConfigNode, changes: Changes) => plainOf(withOverrides(session, changes.overrides)) as Record<string, unknown>;
const preview = (name: string, more: Partial<ImportPreview> = {}, index?: number): ImportPreview => ({
  entry: `import_components.${name}${index === undefined ? "" : `[${index}]`}`,
  path: ["import_components", name, ...(index === undefined ? [] : [index])], checkpoint: "ask_at_launch", problem: null, ...more });

test("what an import brings in is called as the framework calls it", () => {
  expect(importedName("net", "")).toBe("net#imported");
  expect(importedName("net", "teacher")).toBe("net#teacher");
  expect(importedName("net#a", "teacher")).toBe("net#teacher_a");
  const taken = new Set(["net#imported", "net#2"]);
  expect(freeImportSuffix("net", taken)).toBe("3");
  expect(freeImportSuffix("other", taken)).toBe("");
  expect(importSuffixProblem("net", "", taken)).toMatch(/has a component by this name/);
  expect(importSuffixProblem("net", "imported", new Set())).toMatch(/reserved/);
  expect(importSuffixProblem("net", "a-b", new Set())).toMatch(/letters, digits/);
  expect(importSuffixProblem("net", "teacher", taken)).toBeNull();
});

test("the first import of a component is its entry; another of it joins it in a list", () => {
  const session = nodeOf({ net: {} });
  const first = importInsertion(session, { component: "net", checkpoint: "runs/a", suffix: "" });
  expect(first.instance).toBe("net#imported");
  const once = withOverrides(session, first.changes.overrides);
  expect(plainOf(once)).toEqual({ net: {}, import_components: { net: { checkpoint: "runs/a" } } });
  const second = importInsertion(once, { component: "net", checkpoint: "ask_at_launch", suffix: "teacher" });
  expect(after(once, second.changes).import_components).toEqual({ net: [
    { checkpoint: "runs/a" }, { checkpoint: "ask_at_launch", instance_name: "teacher" }] });
});

test("an import taken out goes with every wire into what it brings in; the others of its list stay", () => {
  const session = nodeOf({
    import_components: { net: [{ checkpoint: "a" }, { checkpoint: "b", instance_name: "teacher" }] },
    role_bindings: { model: "net#teacher", other: "net#imported" },
    train: { dependency_bindings: { block: "block#teacher", net: "net#imported" } },
  });
  const components = [{ instance: "train", component: "train", path: ["train"] }];
  const second = after(session, importRemoval(session, session, components, [preview("net", {}, 1)], ["net#teacher", "block#teacher"]));
  expect(second).toEqual({ import_components: { net: [{ checkpoint: "a" }] }, role_bindings: { other: "net#imported" },
    train: { dependency_bindings: { net: "net#imported" } } });
  const both = after(session, importRemoval(session, session, components, [preview("net", {}, 0), preview("net", {}, 1)],
    ["net#imported", "net#teacher", "block#teacher"]));
  expect(both).toEqual({ import_components: {}, role_bindings: {}, train: { dependency_bindings: {} } });
  const alone = nodeOf({ import_components: { net: { checkpoint: "a" } } });
  expect(after(alone, importRemoval(alone, alone, [], [preview("net")], ["net#imported"]))).toEqual({ import_components: {} });
});

test("a labelled import named by its component keeps its values, its suffix and its role said the keyed way", () => {
  const session = nodeOf({ import_components: { pretrained: {
    checkpoint: "ask_at_launch", resource: "model", role: "backbone", suffix: "pre", overwritten_dependencies: { a: "b" } } } });
  const { instance, changes } = importNamed(session, session, preview("pretrained"), "net");
  expect(instance).toBe("net#pre");
  expect(after(session, changes)).toEqual({
    import_components: { net: { checkpoint: "ask_at_launch", overwritten_dependencies: { a: "b" }, instance_name: "pre" } },
    role_bindings: { backbone: "net#pre" } });
});

test("undoing what the edit added undoes what it changed inside it too", () => {
  const overrides = [{ path: "adam", value_yaml: "{}" }, { path: "adam.lr", value_yaml: "1" }, { path: "adam2", value_yaml: "{}" }];
  expect(withoutOverride(overrides, "adam")).toEqual([{ path: "adam2", value_yaml: "{}" }]);
});

test("a checkpoint's component is offered by its name alone, unless it holds several", () => {
  const held = (...names: string[]) => namedToImport(names.map((name) => ({ name }))).map((item) => item.name);
  expect(held("net#imported", "head")).toEqual(["net", "head"]);
  expect(held("net#teacher", "net#student", "head#a")).toEqual(["net#teacher", "net#student", "head"]);
});

describe("what an import not read here is to bring beside what it names", () => {
  const wired = (name: string, filler: string): Pin => ({ name, filler, category: "resource", local: true, description: null, state: "wired" });
  const waits = (asked: string, target: string, ...names: string[]) => ({ asked, target, imports: names.map((name) => `import_components.${name}`) });
  const [net, head] = [preview("net", { at_launch: "later", instance: "net#imported" }), preview("head", { at_launch: "later", instance: "head#imported" })];
  const nodes = [{ name: "train", awaited: [waits("net", "net#imported", "net"), waits("block", "block#imported", "net"), waits("other", "other#imported", "net", "head")] }];

  test("is expected from it, drawn as a wire from its card only when no other import may bring it", () => {
    const parts = expectedParts(nodes, [net, head]).get("train")!;
    expect(parts.map((part) => part.asked)).toEqual(["block", "other"]);                       // `net` is what an import names: known
    const pins = withExpected([wired("net", "net#imported"), wired("block", "block#imported"), wired("other", "other#imported")], parts);
    expect(importWiresOf({ pins: new Map([["train", pins]]) }, [net, head])).toEqual([
      { consumer: "train", pin: "net", instance: "net#imported" },
      { consumer: "train", pin: "block", instance: "net#imported", expected: true },
    ]);
    expect(describePin(pins[2]!)).toBe(
      "wired to other#imported, expected from import_components.net or import_components.head: not checked until its checkpoint is read");
    expect(withExpected([wired("block", "adam")], parts)[0]!.expectedFrom).toBeUndefined();       // wired elsewhere since
  });

  test("goes with it, unless another import may bring it", () => {
    expect(broughtOnlyBy(nodes, new Set(["import_components.net"]))).toEqual(["net#imported", "block#imported"]);
    expect(broughtOnlyBy(nodes, new Set(["import_components.net", "import_components.head"]))).toEqual(["net#imported", "block#imported", "other#imported"]);
    expect(broughtOnlyBy(nodes, new Set(["import_components.head"]))).toEqual([]);
  });
});
