/** A value left to whoever launches the session (`ask_at_launch`): a field is asked with its `?`, says so in
 * the place of a value, and typed over is a value of its own kind again. */

import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { Form, type FormProps } from "./Form";
import type { Catalog } from "./catalog";
import { ASK_AT_LAUNCH, type ConfigNode, type Schema, type SessionComponent } from "./session";

afterEach(cleanup);

const mapping = (entries: [string, ConfigNode][] = []): ConfigNode => ({
  kind: "mapping", entries: entries.map(([key, node]) => ({ key, node })),
});
const scalar = (text: string, tag: "str" | "int" | "float" = "str"): ConfigNode => ({ kind: "scalar", text, tag, origin: null });

const schema: Schema = {
  type: "object", required: ["lr", "name"], properties: {
    lr: { type: "number", description: "The learning rate." },
    name: { type: "string", description: "The optimizer's class." },
  },
};

function show(entry: ConfigNode, of: Schema = schema) {
  const onOverride = vi.fn();
  const props: FormProps = {
    session: mapping([["optimizer", entry]]), base: mapping([["optimizer", entry]]),
    baseFile: "session.yaml", components: [{ instance: "optimizer", component: "optimizer", path: ["optimizer"] } as SessionComponent],
    catalog: { components: new Map(), roles: [], schemaOf: () => of, sessionConfigOf: () => undefined } as Catalog,
    problems: [], overrides: [], selected: ["optimizer"], onSelect: vi.fn(), onOverride, onReset: vi.fn(),
  };
  render(<MantineProvider><Form {...props} /></MantineProvider>);
  return onOverride;
}

test("a field with a value is left to the launch with its ?", () => {
  const onOverride = show(mapping([["lr", scalar("0.001", "float")], ["name", scalar("AdamW")]]));
  expect(screen.queryByRole("note", { name: "optimizer.lr is asked at launch" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "ask optimizer.lr at launch" }));
  expect(onOverride).toHaveBeenCalledWith({ path: "optimizer.lr", value: { text: ASK_AT_LAUNCH, tag: "str" } });
});

test("a field asked says so, is not taken as a value of the wrong kind, and typed over is its own kind again", () => {
  const onOverride = show(mapping([["lr", scalar(ASK_AT_LAUNCH)], ["name", scalar("AdamW")]]));
  expect(screen.getByRole("note", { name: "optimizer.lr is asked at launch" }).textContent).toContain("asked at launch");
  expect(screen.queryByText(/the schema says/)).toBeNull();
  // Asked already: nothing more to ask of it.
  expect(screen.queryByRole("button", { name: "ask optimizer.lr at launch" })).toBeNull();
  fireEvent.change(screen.getByRole("textbox", { name: "optimizer.lr" }), { target: { value: "0.01" } });
  expect(onOverride).toHaveBeenCalledWith({ path: "optimizer.lr", value: { text: "0.01", tag: "float" } });
});

test("a required field not set yet can be asked instead of given", () => {
  const onOverride = show(mapping([["name", scalar("AdamW")]]));
  fireEvent.click(screen.getByRole("button", { name: "ask optimizer.lr at launch" }));
  expect(onOverride).toHaveBeenCalledWith({ path: "optimizer.lr", value: { text: ASK_AT_LAUNCH, tag: "str" } });
});

const section: Schema = { type: "object", properties: { width: { type: "integer" } } };
const numbers: Schema = { type: "array", items: { type: "integer" } };

test.each<[string, Schema, string | null, string]>([
  ["a mapping", section, "Give its settings here", "{}"],
  ["a mapping or null", { anyOf: [section, { type: "null" }] }, "Give its settings here", "{}"],
  ["a list", numbers, "Give its items here", "[]"],
  ["a value of several kinds", { anyOf: [{ type: "string" }, section] }, null, "{}"],
  ["a value of several kinds, none of them text", { anyOf: [{ type: "integer" }, section] }, null, "{}"],
])("%s asked says so, and is given here instead", (_, field, gives, written) => {
  const onOverride = show(mapping([["part", scalar(ASK_AT_LAUNCH)]]), { type: "object", properties: { part: field } });
  expect(screen.getByRole("note", { name: "optimizer.part is asked at launch" })).toBeTruthy();
  expect(screen.queryByText(/needs? named fields|ask_at_launch/)).toBeNull();
  expect(screen.queryByDisplayValue(/ask_at_launch/)).toBeNull();
  expect(screen.queryByRole("button", { name: "ask optimizer.part at launch" })).toBeNull();
  if (gives) fireEvent.click(screen.getByText(gives));
  else fireEvent.click(screen.getByRole("radio", { name: "fields" }));
  expect(onOverride).toHaveBeenCalledWith({ path: "optimizer.part", value_yaml: written });
});

test.each<[string, Schema, ConfigNode | null]>([
  ["a mapping", section, mapping([["width", scalar("2", "int")]])], ["a mapping not set", { ...section, default: {} }, null],
  ["a list", numbers, { kind: "list", items: [scalar("2", "int")] }], ["a list not set", { ...numbers, default: [] }, null],
  ["a value of several kinds", { anyOf: [{ type: "string" }, section] }, scalar("x")],
  ["a value of several kinds not set", { anyOf: [{ type: "string" }, section], default: "x" }, null],
])("%s is left to the launch with its ?", (_, field, node) => {
  const onOverride = show(mapping(node ? [["part", node]] : []), { type: "object", properties: { part: field } });
  fireEvent.click(screen.getByRole("button", { name: "ask optimizer.part at launch" }));
  expect(onOverride).toHaveBeenCalledWith({ path: "optimizer.part", value: { text: ASK_AT_LAUNCH, tag: "str" } });
});

test("a whole number in a field of numbers is typed over with one that is not", () => {
  const onOverride = show(mapping([["lr", scalar("1", "int")], ["name", scalar("AdamW")]]));
  expect(screen.queryByText(/the schema says/)).toBeNull();
  fireEvent.change(screen.getByRole("textbox", { name: "optimizer.lr" }), { target: { value: "0.5" } });
  expect(onOverride).toHaveBeenCalledWith({ path: "optimizer.lr", value: { text: "0.5", tag: "float" } });
});

test.each<[string, Schema, string, { text: string; tag: string }]>([
  ["a choice", { enum: ["narrow", "wide"] }, "wide", { text: "wide", tag: "str" }],
  ["a yes or no", { type: "boolean" }, "false", { text: "false", tag: "bool" }],
])("%s asked is picked to give it here", async (_, field, option, value) => {
  const onOverride = show(mapping([["part", scalar(ASK_AT_LAUNCH)]]), { type: "object", properties: { part: field } });
  expect(screen.getByRole("note", { name: "optimizer.part is asked at launch" })).toBeTruthy();
  expect(screen.queryByDisplayValue(/ask_at_launch/)).toBeNull();
  fireEvent.click(screen.getByRole("combobox", { name: "optimizer.part" }));
  fireEvent.click(await screen.findByRole("option", { name: option, hidden: true }));
  expect(onOverride).toHaveBeenCalledWith({ path: "optimizer.part", value });
});
