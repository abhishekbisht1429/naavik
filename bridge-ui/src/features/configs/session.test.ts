import { expect, test } from "vitest";

import {
  addressable,
  addressOf,
  changeText,
  choicesOf,
  type ConfigNode,
  componentAt,
  isWithin,
  leaves,
  marksOf,
  nodeAt,
  type Schema,
  scalarOf,
  schemaAt,
  segmentsOf,
  sessionYaml,
  stillAsked,
  tagOf,
  withOverride,
  withoutOverride,
  yamlOf,
} from "./session";
import { freeInstanceName } from "./AddComponent";

const base = (file: string) => ({ kind: "base", file, override: null });
const SESSION: ConfigNode = {
  kind: "mapping",
  entries: [
    { key: "session_config", node: { kind: "mapping", entries: [{ key: "max_iterations", node: { kind: "scalar", text: "10", tag: "int", origin: base("a.yaml") } }] } },
    {
      key: "optimizer",
      node: {
        kind: "mapping",
        entries: [
          { key: "lr", node: { kind: "scalar", text: "3e-4", tag: "float", origin: { kind: "override", file: null, override: 0 } } },
          { key: "groups", node: { kind: "list", items: [{ kind: "scalar", text: "head", tag: "str", origin: base("model.yaml") }] } },
        ],
      },
    },
  ],
};

test("a node is found by its path, mapping keys and list positions", () => {
  expect(nodeAt(SESSION, ["optimizer", "lr"])).toMatchObject({ text: "3e-4" });
  expect(nodeAt(SESSION, ["optimizer", "groups", 0])).toMatchObject({ text: "head" });
  expect(nodeAt(SESSION, ["optimizer", "nowhere"])).toBeUndefined();
  expect(nodeAt(SESSION, ["optimizer", "lr", "deeper"])).toBeUndefined();
  expect(leaves(SESSION).map((leaf) => leaf.path)).toEqual([["session_config", "max_iterations"], ["optimizer", "lr"], ["optimizer", "groups", 0]]);
});

test("a path is an override's dotted address unless a key holds a bracket", () => {
  expect(addressOf(["optimizer", "param_groups", 0, "lr"])).toBe("optimizer.param_groups.0.lr");
  expect(addressable(["optimizer", "lr"])).toBe(true);
  expect(addressable(["a.b"])).toBe(true);
  expect(addressOf(["layers", "block.0", "lr"])).toBe("layers[block.0].lr");
  expect(addressable(["a[0]"])).toBe(false);
  expect(addressable([""])).toBe(false);
});

test("a path as text is read as its steps, as the bridge reads it", () => {
  expect(segmentsOf("optimizer.param_groups.0.lr")).toEqual(["optimizer", "param_groups", "0", "lr"]);
  expect(segmentsOf("layers[block.0].betas[1]")).toEqual(["layers", "block.0", "betas", "1"]);
  expect(segmentsOf("param_groups[match=head.*].lr")).toEqual(["param_groups", { match: "head.*" }, "lr"]);
  expect(isWithin("layers[block.0].lr", "layers")).toBe(true);
  expect(isWithin("layers[block.0].lr", "layers.block")).toBe(false);
  expect(isWithin("layers2.lr", "layers")).toBe(false);
});

test("what an edit still leaves to the launch: what it neither gives nor asks anew is as the file has it", () => {
  const file = ["model.kwargs.lr", "model.kwargs.wd", "model.layers[block.0]"];
  expect(stillAsked(file, [])).toEqual(file);
  expect(stillAsked(file, [{ path: "model.kwargs.lr", value: { text: "1", tag: "int" } }])).toEqual(file.slice(1));
  // The whole mapping written: what it asks is asked, the rest of it given.
  expect(stillAsked(file, [{ path: "model.kwargs", value_yaml: "{lr: 1, groups: [{wd: ask_at_launch}]}" }]))
    .toEqual(["model.layers[block.0]", "model.kwargs.groups.0.wd"]);
  expect(stillAsked(file, [{ path: "model", remove: true }, { path: "seed", value: { text: "ask_at_launch", tag: "str" } }]))
    .toEqual(["seed"]);
});

test("a subtree is marked changed, from an include, or with its problems", () => {
  const problems = [{ message: "bad", kind: "invalid_value", location: { file: null, path: ["optimizer", "lr"] } }];
  expect(marksOf(SESSION, [], "a.yaml", problems)).toEqual({ changed: true, included: true, problems: 1 });
  const config = nodeAt(SESSION, ["session_config"]) as ConfigNode;
  expect(marksOf(config, ["session_config"], "a.yaml", problems)).toEqual({ changed: false, included: false, problems: 0 });
});

test("a mapping or list is written as flow YAML, strings quoted", () => {
  expect(yamlOf(nodeAt(SESSION, ["optimizer"]) as ConfigNode)).toBe('{"lr": 3e-4, "groups": ["head"]}');
});

test("an edit keeps one override per path, a new one last", () => {
  const first = withOverride([], { path: "a", value: { text: "1", tag: "int" } });
  const both = withOverride(first, { path: "b", remove: true });
  const replaced = withOverride(both, { path: "a", value_yaml: "[1]" });
  expect(replaced.map((item) => item.path)).toEqual(["a", "b"]);
  expect(replaced.map(changeText)).toEqual(["[1]", "removed"]);
  expect(changeText(first[0]!)).toBe("1 (int)");
  expect(withoutOverride(replaced, "a").map((item) => item.path)).toEqual(["b"]);
});

test("a value written at a path is the whole of it: the changes inside it go", () => {
  const inside = withOverride([{ path: "stages.0.name", value: { text: "StepLR", tag: "str" } }, { path: "stagesx", remove: true }],
    { path: "stages.1", remove: true });
  const whole = withOverride(inside, { path: "stages", value_yaml: "[{name: StepLR}]" });
  expect(whole.map((item) => item.path)).toEqual(["stagesx", "stages"]);
});

test("a schema of several kinds of value is the kind the value has, a choice among one kind stays one", () => {
  const schema: Schema = { type: "object", properties: {
    match: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
    mode: { anyOf: [{ const: "a" }, { const: "b" }] },
  } };
  const value = (node: ConfigNode) => (depth: number) => (depth === 1 ? node : undefined);
  expect(schemaAt(schema, ["match"], value({ kind: "list", items: [] }))?.type).toBe("array");
  expect(schemaAt(schema, ["match"], value({ kind: "scalar", text: "x", tag: "str", origin: null }))?.type).toBe("string");
  expect(schemaAt(schema, ["match"])?.anyOf).toHaveLength(2);
  expect(choicesOf(schemaAt(schema, ["mode"], value({ kind: "scalar", text: "a", tag: "str", origin: null })))).toEqual(["a", "b"]);
});

const SCHEMA: Schema = {
  type: "object",
  properties: {
    lr: { anyOf: [{ type: "number" }, { type: "null" }], default: 0.001, description: "the step" },
    mode: { enum: ["fast", "slow"] },
    kind: { anyOf: [{ const: "a" }, { const: "b" }] },
    inner: { $ref: "#/$defs/Inner" },
    groups: { type: "array", items: { $ref: "#/$defs/Inner" } },
    extra: { type: "object", additionalProperties: { type: "integer" } },
  },
  $defs: { Inner: { type: "object", properties: { depth: { type: "integer", default: 2 } } } },
};

test("a value's schema is found through references, lists and optional types", () => {
  expect(schemaAt(SCHEMA, ["lr"])).toMatchObject({ type: "number", default: 0.001, description: "the step" });
  expect(schemaAt(SCHEMA, ["inner", "depth"])).toMatchObject({ type: "integer" });
  expect(schemaAt(SCHEMA, ["groups", 3, "depth"])).toMatchObject({ default: 2 });
  expect(schemaAt(SCHEMA, ["extra", "anything"])).toMatchObject({ type: "integer" });
  expect(schemaAt(SCHEMA, ["nowhere"])).toBeUndefined();
  expect(schemaAt(undefined, ["lr"])).toBeUndefined();
});

test("a schema says the choices and the type a value is written as", () => {
  expect(choicesOf(schemaAt(SCHEMA, ["mode"]))).toEqual(["fast", "slow"]);
  expect(choicesOf(schemaAt(SCHEMA, ["kind"]))).toEqual(["a", "b"]);
  expect(choicesOf(schemaAt(SCHEMA, ["lr"]))).toBeNull();
  expect(tagOf(schemaAt(SCHEMA, ["lr"]))).toBe("float");
  expect(tagOf({ type: ["integer", "null"] })).toBe("int");
  expect(tagOf({ type: ["integer", "string"] })).toBeNull();
  expect(tagOf(undefined)).toBeNull();
  expect([null, true, 2, 2.5, "x", [1]].map(scalarOf)).toEqual([
    { text: "null", tag: "null" },
    { text: "true", tag: "bool" },
    { text: "2", tag: "int" },
    { text: "2.5", tag: "float" },
    { text: "x", tag: "str" },
    null,
  ]);
});

test("a path inside a component's entry is found as that component's", () => {
  const components = [
    { instance: "optimizer", component: "optimizer", path: ["optimizer"] },
    { instance: "logger#2", component: "logger", path: ["hooks", "logger#2"] },
  ];
  expect(componentAt(components, ["hooks", "logger#2", "every"])).toEqual({ component: components[1], inside: ["every"] });
  expect(componentAt(components, ["optimizer"])?.inside).toEqual([]);
  expect(componentAt(components, ["session_config", "max_iterations"])).toBeNull();
});

test("a session is written as block YAML, each scalar as written and every string quoted", () => {
  const session: ConfigNode = {
    kind: "mapping",
    entries: [
      { key: "optimizer", node: { kind: "mapping", entries: [{ key: "lr", node: { kind: "scalar", text: "3e-4", tag: "float", origin: null } }, { key: "name", node: { kind: "scalar", text: "AdamW", tag: "str", origin: null } }] } },
      { key: "groups", node: { kind: "list", items: [{ kind: "mapping", entries: [{ key: "match", node: { kind: "scalar", text: "head.*", tag: "str", origin: null } }] }] } },
      { key: "logger#2", node: { kind: "mapping", entries: [] } },
      { key: "on", node: { kind: "scalar", text: "", tag: "null", origin: null } },
      { key: "a key", node: { kind: "list", items: [] } },
    ],
  };
  expect(sessionYaml(session)).toBe(
    'optimizer:\n  lr: 3e-4\n  name: "AdamW"\ngroups:\n  - {"match": "head.*"}\nlogger#2: {}\n"on": \n"a key": []\n',
  );
  expect(sessionYaml({ kind: "mapping", entries: [] })).toBe("{}\n");
});

test("an added component takes its own name, or the first free #N", () => {
  const listed = (...names: string[]) => names.map((instance) => ({ instance, component: "x", path: [instance] }));
  expect(freeInstanceName("logger", listed("model"))).toBe("logger");
  expect(freeInstanceName("logger", listed("logger", "logger#2"))).toBe("logger#3");
});
