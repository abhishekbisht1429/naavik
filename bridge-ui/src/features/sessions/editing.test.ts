import { expect, test } from "vitest";

import type { Catalog } from "../configs/catalog";
import type { ConfigNode, SessionComponent } from "../configs/session";
import { connectionOf, entryRemoved, roleBindingOf, roleSlots, roleUnbound } from "./editing";

const text = (value: string) => ({ kind: "scalar" as const, text: value, tag: "str", origin: null });
const mapping = (entries: [string, ConfigNode][]): ConfigNode => ({ kind: "mapping", entries: entries.map(([key, node]) => ({ key, node })) });

const CATALOG = {
  components: new Map([
    ["trainer", { name: "trainer", kind: "step", dependencies: [{ name: "optimizer", kind: "resource", local: false, description: null }] }],
    ["optimizer", { name: "optimizer", kind: "resource", dependencies: [] }],
    ["sgd", { name: "sgd", kind: "resource", dependencies: [] }],
    ["timer", { name: "timer", kind: "hook", dependencies: [] }],
  ]),
  roles: [{ name: "logger", kind: "hook", description: null, deprecated: null }],
} as unknown as Catalog;

const COMPONENTS: SessionComponent[] = [
  { instance: "trainer", component: "trainer", path: ["trainer"] },
  { instance: "adam", component: "optimizer", path: ["optimizer#adam"] },
  { instance: "timer", component: "timer", path: ["timer"] },
];

test("a connection binds the dependency one of the two declares, whichever way it is drawn", () => {
  const wired = { override: { path: "trainer.dependency_bindings.optimizer", value: { text: "adam", tag: "str" } } };
  expect(connectionOf(COMPONENTS, CATALOG, "trainer", "adam")).toEqual(wired);
  expect(connectionOf(COMPONENTS, CATALOG, "adam", "trainer")).toEqual(wired);
});

test("a connection between components that declare no dependency, or not in the session, is refused with why", () => {
  expect(connectionOf(COMPONENTS, CATALOG, "timer", "adam")).toEqual({
    refused: "timer (timer) and adam (optimizer) declare no dependency on each other" });
  expect(connectionOf(COMPONENTS, CATALOG, "trainer", "framework-default")).toHaveProperty("refused");
});

test("a role is bound only to a component of its kind, and back to its default as the base has it", () => {
  const session = mapping([["role_bindings", mapping([["logger", text("timer")]])]]);
  const [slot] = roleSlots(session, CATALOG);
  expect(slot).toEqual({ name: "logger", kind: "hook", bound: "timer" });
  expect(roleSlots(mapping([]), CATALOG)[0]?.bound).toBeNull();

  expect(roleBindingOf(COMPONENTS, CATALOG, slot!, "timer")).toEqual({
    override: { path: "role_bindings.logger", value: { text: "timer", tag: "str" } } });
  expect(roleBindingOf(COMPONENTS, CATALOG, slot!, "adam")).toEqual({
    refused: "logger is a hook; adam (optimizer) is a resource" });
  expect(roleBindingOf(COMPONENTS, CATALOG, slot!, "nowhere")).toHaveProperty("refused");

  expect(roleUnbound(session, slot!)).toEqual({ override: { path: "role_bindings.logger", remove: true } });
  expect(roleUnbound(mapping([]), slot!)).toEqual({ reset: "role_bindings.logger" });
});

test("a component is removed when the base has it, and its addition undone otherwise", () => {
  const base = mapping([["timer", mapping([])]]);
  expect(entryRemoved(base, ["timer"])).toEqual({ override: { path: "timer", remove: true } });
  expect(entryRemoved(base, ["optimizer#adam"])).toEqual({ reset: "optimizer#adam" });
});
