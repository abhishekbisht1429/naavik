import { expect, test } from "vitest";

import type { Overview } from "./overview";
import { overviewAnswer } from "./overviewTesting";
import { countsText, LONG, matching, settingCount, type SettingNode, sharedTree } from "./sharedConfiguration";

type Shared = Overview["shared"][number];

const shared = (component: string | null, path: string[], value: unknown, change: Partial<Shared> = {}): Shared => ({
  component, path, address: component ? `${component}: ${path.join(".")}` : path.join("."), value, present: true, default: false,
  origin: { kind: "session", file: "configs/train.yaml", at: null, as_written: null }, source: false, ...change,
});

/** A node's names down the tree, a mapping with what is under it. */
const outline = (nodes: readonly SettingNode[]): unknown[] => nodes.map((node) => ("children" in node ? [node.name, outline(node.children)] : node.name));

const settingAt = (nodes: readonly SettingNode[], address: string): Extract<SettingNode, { address: string }> => {
  for (const node of nodes) {
    if ("children" in node) {
      try { return settingAt(node.children, address); } catch { /* not under this one */ }
    } else if (node.address === address) return node;
  }
  throw new Error(`no setting ${address}`);
};

test("a group per component, the session's own entries first, with the counts the head says", () => {
  const tree = sharedTree(overviewAnswer());
  expect(tree.groups.map((group) => [group.name, group.settings, group.varying])).toEqual([
    ["session settings", 1, 0], ["optimizer", 1, 1], ["fine_tuned_model", 1, 1],
  ]);
  expect([tree.shared, tree.varying, tree.components]).toEqual([1, 2, 2]);
  expect(countsText(tree)).toBe("1 shared · 2 vary · 2 components");
  expect(tree.files).toEqual(["train.yaml", "attn.yaml"]);
});

test("a component's settings nest by their path, a varying one in its place; a mapping with one entry is written with it", () => {
  const tree = sharedTree(overviewAnswer({ shared: [
    shared("optimizer", ["optimizer", "type"], "AdamW"),
    shared("optimizer", ["optimizer", "kwargs", "eps"], 1e-8),
    shared("optimizer", ["optimizer", "kwargs", "betas"], [0.9, 0.999]),
    shared("optimizer", ["scheduler", "warmup", "steps"], 500),
  ] }));
  const optimizer = tree.groups.find((group) => group.name === "optimizer")!;
  expect(outline(optimizer.nodes)).toEqual([
    ["optimizer", ["type", ["kwargs", ["eps", "betas", "lr"]]]],
    "scheduler.warmup.steps",
  ]);
  expect([optimizer.settings, optimizer.varying]).toEqual([5, 1]);
  // No session entry is shared here: there is no group of them.
  expect(tree.groups.map((group) => group.name)).toEqual(["optimizer", "fine_tuned_model"]);
});

test("a shared setting says its value and where it comes from: a default, the session file, another file by name", () => {
  const tree = sharedTree(overviewAnswer({ shared: [
    shared(null, ["session_config", "max_iterations"], 10),
    shared(null, ["session_config", "log_every"], 50, { default: true, origin: { kind: "default", file: null, at: "session_config's default", as_written: null } }),
    shared("optimizer", ["optimizer", "kwargs", "eps"], 0.00000001, { origin: { kind: "include", file: "configs/parts/optim.yaml", at: null, as_written: null } }),
  ] }));
  const nodes = tree.groups.flatMap((group) => group.nodes);
  expect(settingAt(nodes, "session_config.max_iterations").setting).toMatchObject({ varies: false, value: "10", default: false, origin: "session file" });
  expect(settingAt(nodes, "session_config.log_every").setting).toMatchObject({ value: "50", default: true, origin: "default", where: "session_config's default" });
  expect(settingAt(nodes, "optimizer: optimizer.kwargs.eps").setting).toMatchObject({ value: "1e-8", origin: "included file optim.yaml", where: "configs/parts/optim.yaml" });
});

test("a setting the configurations differ in says its distinct values, whose they are, and what makes it vary", () => {
  const nodes = sharedTree(overviewAnswer()).groups.flatMap((group) => group.nodes);
  expect(settingAt(nodes, "optimizer: optimizer.kwargs.lr").setting).toEqual({
    varies: true, values: ["1e-3", "3e-4"], more: 0, whole: "1e-3: A0, B0\n3e-4: A1, B1", why: "recipes change it from 1e-3",
  });
  expect(settingAt(nodes, "fine_tuned_model: frozen").setting).toMatchObject({ values: ["[]", "[\"head.*\"]"], why: "session files differ" });
});

test("more distinct values than fit are counted", () => {
  const answer = overviewAnswer();
  const lr = answer.facts[0]!;
  const tree = sharedTree({ ...answer, facts: [{ ...lr, values: lr.values.map((value, index) => ({ ...value, value: (index + 1) / 10 })) }, answer.facts[1]!] });
  expect(settingAt(tree.groups.flatMap((group) => group.nodes), lr.address).setting).toMatchObject({ values: ["0.1", "0.2", "0.3"], more: 1 });
});

test("a component not every configuration has says which have it, and its settings are not counted as shared", () => {
  const answer = overviewAnswer();
  const present = (there: boolean) => ({ value: there ? "ExponentialAverage" : null, present: there, default: false, origin: null, source: null });
  const tree = sharedTree({
    ...answer,
    facts: [...answer.facts, { component: "ema", path: [], address: "the ema entry", common: false, source: false, values: [false, true, false, true].map(present) }],
    within: [shared("ema", ["decay"], 0.999)],
  });
  const ema = tree.groups.find((group) => group.component === "ema")!;
  expect(ema).toMatchObject({ only: ["A1", "B1"], implementation: "ExponentialAverage", settings: 1, varying: 0 });
  expect([tree.shared, tree.varying, tree.some, tree.components]).toEqual([1, 2, 1, 3]);
  expect(countsText(tree)).toBe("1 shared · 2 vary · 1 not in all · 3 components (1 not in all)");
});

test("one configuration: nothing varies, and its settings are still the tree", () => {
  const answer = overviewAnswer();
  const tree = sharedTree({ ...answer, facts: [], configurations: answer.configurations.slice(0, 1), starts: answer.starts.slice(0, 1),
    shared: [shared(null, ["session_config", "max_iterations"], 10), shared("optimizer", ["optimizer", "kwargs", "lr"], 0.001)] });
  expect(tree.groups.map((group) => [group.name, group.settings])).toEqual([["session settings", 1], ["optimizer", 1]]);
  expect(countsText(tree)).toBe("2 shared · 1 component");
});

test("a long tree starts folded but for the components with a varying setting; a short one open", () => {
  const short = sharedTree(overviewAnswer());
  expect(short.long).toBe(false);
  expect(short.groups.every((group) => group.open)).toBe(true);
  const many = Array.from({ length: LONG }, (_, index) => shared("model", ["layers", `width_${index}`], index));
  const long = sharedTree(overviewAnswer({ shared: [shared(null, ["session_config", "max_iterations"], 10), ...many] }));
  expect(long.long).toBe(true);
  expect(long.groups.map((group) => [group.name, group.open])).toEqual([
    ["session settings", false], ["model", false], ["optimizer", true], ["fine_tuned_model", true],
  ]);
});

test("the filter keeps the settings with the text in their address, value or origin, and the mappings that hold one", () => {
  const tree = sharedTree(overviewAnswer({ shared: [
    shared("optimizer", ["optimizer", "type"], "AdamW"),
    shared("optimizer", ["optimizer", "kwargs", "eps"], 1e-8),
  ] }));
  const nodes = tree.groups.find((group) => group.name === "optimizer")!.nodes;
  expect(outline(matching(nodes, "kwargs"))).toEqual([["optimizer", [["kwargs", ["eps", "lr"]]]]]);
  expect(outline(matching(nodes, "adamw"))).toEqual([["optimizer", ["type"]]]);
  expect(outline(matching(nodes, "varies"))).toEqual([["optimizer", [["kwargs", ["lr"]]]]]);
  expect(settingCount(matching(nodes, "nothing like it"))).toBe(0);
  expect(settingCount(matching(nodes, ""))).toBe(3);
});

test("the overview's components are the groups, in its order: what each is, which configurations have it, one with no settings too", () => {
  const answer = overviewAnswer();
  const everywhere = [true, true, true, true];
  const tree = sharedTree({
    ...answer,
    components: [
      { name: "fine_tuned_model", component: "VisionTransformer", present: everywhere },
      { name: "optimizer", component: "optimizer", present: everywhere },
      { name: "ema", component: "ExponentialAverage", present: [false, true, false, true] },
      { name: "logger", component: "ConsoleLogger", present: everywhere },
    ],
    within: [shared("ema", ["decay"], 0.999)],
  });
  expect(tree.groups.map((group) => [group.name, group.implementation, group.only, group.settings])).toEqual([
    ["session settings", null, null, 1],
    ["fine_tuned_model", "VisionTransformer", null, 1],
    // The same word as its name: not said twice.
    ["optimizer", null, null, 1],
    ["ema", "ExponentialAverage", ["A1", "B1"], 1],
    ["logger", "ConsoleLogger", null, 0],
  ]);
  expect([tree.shared, tree.varying, tree.some, tree.components]).toEqual([1, 2, 1, 4]);
  expect(countsText(tree)).toBe("1 shared · 2 vary · 1 not in all · 4 components (1 not in all)");
});

test("which configurations have a listed component is the list's to say, not its entry's among the facts", () => {
  const answer = overviewAnswer();
  const entry = (there: boolean) => ({ value: there ? "ExponentialAverage" : null, present: there, default: false, origin: null, source: null });
  const decay = (value: number | null) => ({ value, present: value !== null, default: false, origin: null, source: null });
  const tree = sharedTree({
    ...answer,
    components: [{ name: "ema", component: "ExponentialAverage", present: [false, true, true, true] }],
    facts: [...answer.facts,
      { component: "ema", path: [], address: "the ema entry", common: false, source: false, values: [false, true, false, true].map(entry) },
      { component: "ema", path: ["decay"], address: "ema: decay", common: false, source: false, values: [null, 0.99, 0.999, 0.999].map(decay) }],
  });
  const ema = tree.groups.find((group) => group.component === "ema")!;
  expect(ema.only).toEqual(["A1", "B0", "B1"]);
  // Its entry is not a setting; where it is not, a setting of it has no value to differ by.
  expect(ema.settings).toBe(1);
  expect(settingAt(ema.nodes, "ema: decay").setting).toMatchObject({ values: ["0.99", "0.999"], whole: "0.99: A1\n0.999: B0, B1" });
  // The list's length, whatever else the settings name.
  expect(tree.components).toBe(1);
  expect(tree.groups.map((group) => group.name)).toEqual(["session settings", "ema", "optimizer", "fine_tuned_model"]);
});
