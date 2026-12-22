import { expect, test } from "vitest";

import type { Catalog } from "../configs/catalog";
import type { ConfigNode, SessionComponent } from "../configs/session";
import { automaticFiller, bindRole, categoryOf, describePin, fits, removal, rolesUsedIn, unwire, wire, wiringOf } from "./wiring";

const text = (value: string) => ({ kind: "scalar" as const, text: value, tag: "str", origin: null });
const mapping = (entries: [string, ConfigNode][]): ConfigNode => ({ kind: "mapping", entries: entries.map(([key, node]) => ({ key, node })) });
const dependency = (name: string, kind: string, local = false) => ({ name, kind, local, description: null });

const CATALOG = {
  components: new Map([
    ["data_manager", { name: "data_manager", kind: "stateful_resource", dependencies: [dependency("dataset", "resource"), dependency("ddp", "resource"), dependency("sampler", "resource", true)] }],
    ["cifar", { name: "cifar", kind: "resource", dependencies: [] }],
    ["ddp", { name: "ddp", kind: "resource", dependencies: [] }],
    ["backward", { name: "backward", kind: "step", dependencies: [dependency("forward_context", "hook")] }],
    ["forward_context", { name: "forward_context", kind: "hook", dependencies: [] }],
  ]),
  roles: [{ name: "dataset", kind: "resource", description: "the training data", deprecated: null },
    { name: "teacher", kind: "resource", description: null, deprecated: null }],
} as unknown as Catalog;

const COMPONENTS: SessionComponent[] = [
  { instance: "data_manager", component: "data_manager", path: ["data_manager"] },
  { instance: "cifar", component: "cifar", path: ["cifar"] },
  { instance: "backward", component: "backward", path: ["backward"] },
];
const [manager, cifar, backward] = COMPONENTS as [SessionComponent, SessionComponent, SessionComponent];

test("a dependency is filled by its own wiring, the role of its name, a component of its name, or nothing", () => {
  const unbound = wiringOf(COMPONENTS, mapping([]), CATALOG, new Map([["ddp", "resource"]]));
  expect(unbound.pins.get("data_manager")).toEqual([
    expect.objectContaining({ name: "dataset", state: "unfilled", filler: null, role: "dataset" }),
    expect.objectContaining({ name: "ddp", state: "auto", filler: "ddp", role: undefined }),
    expect.objectContaining({ name: "sampler", state: "unfilled", local: true, role: undefined }),
  ]);
  // A role is drawn only when needed or bound: teacher is declared, but nothing needs it.
  expect(unbound.roles).toEqual([{ name: "dataset", category: "resource", description: "the training data", filler: null, bound: false, used: true }]);
  expect(unbound.pins.get("backward")?.[0]).toMatchObject({ name: "forward_context", category: "hook", state: "unfilled" });

  const session = mapping([
    ["role_bindings", mapping([["dataset", text("cifar")]])],
    ["data_manager", mapping([["dependency_bindings", mapping([["sampler", text("cifar")]])]])],
  ]);
  const bound = wiringOf(COMPONENTS, session, CATALOG);
  expect(bound.pins.get("data_manager")?.map((pin) => [pin.name, pin.state, pin.filler])).toEqual([
    ["dataset", "role", "cifar"], ["ddp", "unfilled", null], ["sampler", "wired", "cifar"]]);
  expect(bound.roleOf.get("cifar")).toBe("dataset");
  expect(describePin(bound.pins.get("data_manager")![0]!)).toBe("filled by the role dataset (cifar)");
});

test("a component fits a pin of its category, a stateful resource being a resource", () => {
  const wiring = wiringOf(COMPONENTS, mapping([]), CATALOG);
  expect(categoryOf("stateful_resource")).toBe("resource");
  expect(fits(wiring, "data_manager", { category: "resource" })).toBe(true);
  expect(fits(wiring, "backward", { category: "resource" })).toBe(false);
});

test("wiring, unwiring and binding a role are overrides of the edit, or put back what the base has", () => {
  expect(wire(manager, "dataset", "cifar")).toEqual({
    overrides: [{ path: "data_manager.dependency_bindings.dataset", value: { text: "cifar", tag: "str" } }], resets: [] });
  const base = mapping([["data_manager", mapping([["dependency_bindings", mapping([["dataset", text("cifar")]])]])]]);
  expect(unwire(base, manager, "dataset").overrides).toEqual([{ path: "data_manager.dependency_bindings.dataset", remove: true }]);
  expect(unwire(mapping([]), manager, "dataset")).toEqual({ overrides: [], resets: ["data_manager.dependency_bindings.dataset"] });
  expect(bindRole(mapping([]), "dataset", "cifar").overrides[0]).toMatchObject({ path: "role_bindings.dataset" });
  expect(bindRole(mapping([]), "dataset", null)).toEqual({ overrides: [], resets: ["role_bindings.dataset"] });
});

test("a component removed takes every wire into it with it", () => {
  const session = mapping([
    ["role_bindings", mapping([["dataset", text("cifar")]])],
    ["data_manager", mapping([["dependency_bindings", mapping([["sampler", text("cifar")]])]])],
    ["cifar", mapping([])],
  ]);
  const removed = removal(session, session, COMPONENTS, cifar);
  expect(removed.overrides.map((override) => override.path)).toEqual(["cifar", "data_manager.dependency_bindings.sampler", "role_bindings.dataset"]);
  expect(removal(mapping([]), session, COMPONENTS, backward)).toEqual({ overrides: [], resets: ["backward"] });
});

test("a dependency left automatic is its role's, else the instance of its name's; a local one is never a role's", () => {
  const instances = new Set(["data"]);
  expect(automaticFiller({ name: "data", local: false }, "other", instances)).toBe("other");
  expect(automaticFiller({ name: "data", local: true }, "other", instances)).toBe("data");
  expect(automaticFiller({ name: "data", local: false }, null, instances)).toBe("data");
  expect(automaticFiller({ name: "model", local: false }, undefined, instances)).toBeNull();
});

test("a role is used as the session's graph uses it: a dependency of its name its consumer does not wire itself", () => {
  // Bound, but no dependency the catalog knows asks for it (a local one, or one of a component it does not know).
  const session = mapping([["role_bindings", mapping([["teacher", text("cifar")]])]]);
  const teacher = wiringOf(COMPONENTS, session, CATALOG).roles.find((role) => role.name === "teacher");
  expect(teacher).toMatchObject({ name: "teacher", used: false });
  const asked = { kind: "requires", source: "data_manager", target: "cifar", asked: "teacher" };

  expect(rolesUsedIn([teacher!], { edges: [asked], consumer_bindings: [] })).toEqual([{ ...teacher, used: true }]);
  // The consumer wires the name itself: the role is not what fills it.
  expect(rolesUsedIn([teacher!], { edges: [asked], consumer_bindings: [{ consumer: "data_manager", role: "teacher" }] })).toEqual([teacher]);
  expect(rolesUsedIn([teacher!], { edges: [{ ...asked, kind: "reads" }], consumer_bindings: [] })).toEqual([teacher]);
});
