/** A value given by itself, entered as its field is: what each kind of field offers, and what is given. */
import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";

import type { Schema } from "./session";
import { ValueField, ValuesField } from "./ValueField";

afterEach(cleanup);

const section: Schema = { type: "object", required: ["name"], properties: {
  name: { type: "string" }, width: { type: "integer", default: 3 }, rate: { type: "number" } } };
const nothing: Schema = { type: "null" };
const given: { now: unknown } = { now: undefined };

function Held({ schema, start, several }: { schema?: Schema; start?: unknown; several: boolean }) {
  const [value, setValue] = useState<unknown>(start);
  given.now = value;
  const common = { label: "the value", schema, name: "part" };
  return several ? <ValuesField {...common} value={value as unknown[] | undefined} onValue={setValue} />
    : <ValueField {...common} value={value} onValue={setValue} />;
}
const show = (schema?: Schema, start?: unknown, several = false) =>
  render(<MantineProvider><Held schema={schema} start={start} several={several} /></MantineProvider>);
const type = (name: string, text: string) => fireEvent.change(screen.getByRole("textbox", { name }), { target: { value: text } });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const pick = async (name: string) => {
  fireEvent.click(screen.getByRole("combobox", { name: "the value" }));
  fireEvent.click(await screen.findByRole("option", { name, hidden: true }));
};

test("a mapping is given in its own fields, and is no value until it is", () => {
  show(section);
  expect(given.now).toBeUndefined();
  click("Add fields for part");
  fireEvent.click(screen.getByRole("button", { name: "+ rate" }));
  type("part.name", "wide");
  fireEvent.blur(screen.getByRole("textbox", { name: "part.name" }));
  expect(given.now).toEqual({ name: "wide" });
  type("part.width", "5");
  fireEvent.blur(screen.getByRole("textbox", { name: "part.width" }));
  expect(given.now).toEqual({ name: "wide", width: 5 });
  // Nothing of a file's: no reset, no leaving it to the launch, nothing to open.
  expect(screen.queryByRole("button", { name: /^(reset|ask) / })).toBeNull();
  expect(screen.queryByText("open")).toBeNull();
  click("remove part");
  expect(given.now).toBeUndefined();
});

test("a number half typed is kept as typed, and one that is none is no value, said where it is", () => {
  show(section, { name: "a", rate: 1 });
  for (const text of ["0", "0.", "0.0", "0.05"]) {
    type("part.rate", text);
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "part.rate" }).value).toBe(text);
  }
  expect(given.now).toEqual({ name: "a", rate: 0.05 });
  type("part.rate", "fast");
  expect(given.now).toBeUndefined();
  expect(screen.getByText("not a number")).toBeTruthy();
  type("part.rate", "2");
  expect(given.now).toEqual({ name: "a", rate: 2 });
});

test("a list is given item by item, or as an empty one", () => {
  show({ type: "array", items: { type: "integer" } });
  click("An empty list");
  expect(given.now).toEqual([]);
  for (const text of ["4", "5"]) {
    type("New item of part", text);
    click("Add to part");
  }
  expect(given.now).toEqual([4, 5]);
  click("Remove part.0");
  expect(given.now).toEqual([5]);
});

test("null is given by choosing it, only where the field may be null", () => {
  show({ anyOf: [section, nothing], default: null });
  expect(given.now).toBeUndefined();
  click("null (no value)");
  expect(given.now).toBeNull();
  click("Give a value");
  expect(given.now).toBeUndefined();
  cleanup();
  show(section);
  expect(screen.queryByRole("button", { name: "null (no value)" })).toBeNull();
});

test("a value of several kinds is switched between them", () => {
  show({ anyOf: [{ type: "string" }, section] });
  fireEvent.click(within(screen.getByRole("radiogroup", { name: "part is" })).getByRole("radio", { name: "fields" }));
  expect(given.now).toEqual({});
  fireEvent.click(within(screen.getByRole("radiogroup", { name: "part is" })).getByRole("radio", { name: "text" }));
  type("part", "007");
  expect(given.now).toBe("007");
});

test("choices and yes or no are picked, with null where it is one", async () => {
  show({ anyOf: [{ enum: ["relu", "gelu"] }, nothing] });
  await pick("gelu");
  expect(given.now).toBe("gelu");
  await pick("null (no value)");
  expect(given.now).toBeNull();
  cleanup();
  show({ type: "boolean" });
  await pick("false");
  expect(given.now).toBe(false);
});

test("the values to vary of a choice are picked among them", async () => {
  show({ type: "boolean" }, undefined, true);
  fireEvent.click(screen.getByRole("combobox", { name: "the value" }));
  fireEvent.click(await screen.findByRole("option", { name: "true", hidden: true }));
  fireEvent.click(await screen.findByRole("option", { name: "false", hidden: true }));
  expect(given.now).toEqual([true, false]);
});

test("the values to vary of a mapping are each given in its own fields; one left empty is left out, and said", () => {
  show(section, [{ name: "a", width: 1 }], true);
  click("Add a value to the value");
  expect(given.now).toEqual([{ name: "a", width: 1 }]);
  expect(screen.getByText("Nothing is given here yet: this value is left out.")).toBeTruthy();
  const second = within(screen.getByRole("group", { name: "the value, value 2" }));
  fireEvent.click(second.getByRole("button", { name: "Add fields for part" }));
  fireEvent.change(second.getByRole("textbox", { name: "part.name" }), { target: { value: "b" } });
  fireEvent.blur(second.getByRole("textbox", { name: "part.name" }));
  expect(given.now).toEqual([{ name: "a", width: 1 }, { name: "b" }]);
  expect(screen.queryByText(/is left out/)).toBeNull();
  click("Remove value 1 of the value");
  expect(given.now).toEqual([{ name: "b" }]);
});

test("without a schema it is one line of YAML, and what cannot be read is no value", () => {
  show();
  type("the value", "{a: 1, b: [x]}");
  expect(given.now).toEqual({ a: 1, b: ["x"] });
  type("the value", "{a: 1");
  expect(given.now).toBeUndefined();
  expect(screen.getByText(/cannot be read/)).toBeTruthy();
});

test("a value half typed as YAML stays as typed, and is no value until it can be read", () => {
  show({ type: "array", items: { type: "integer" } }, [1]);
  click("Edit part as YAML");
  type("part", "[1, 2");
  expect(given.now).toBeUndefined();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "part" }).value).toBe("[1, 2");
  type("part", "[1, 2]");
  expect(given.now).toEqual([1, 2]);
});
