/** A deprecated key is offered only where it is already written, and there says what to do instead. */

import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { Form, type FormProps } from "./Form";
import type { Catalog } from "./catalog";
import { nodeAt, nodeOf, type Schema, type SessionComponent } from "./session";

afterEach(cleanup);

const old = { deprecated: true, "x-naavik-deprecation": "use call_every" } satisfies Schema;
const section: Schema = { type: "object", properties: { name: { type: "string" }, every: { type: "integer", ...old } } };
const schema: Schema = {
  type: "object", properties: {
    call_every: { type: "integer", default: 10 },
    number: { type: ["integer", "null"], default: null, description: "Iterations between lines.", ...old },
    choice: { enum: ["a", "b"], default: "a", ...old },
    names: { anyOf: [{ type: "array", items: { type: "string" } }, { type: "null" }], default: null, ...old },
    kinds: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }], default: "all", ...old },
    part: { anyOf: [section, { type: "null" }], default: null, ...old },
    untyped: { ...old },
    sections: { type: "array", items: section, default: [] },
  },
};

function show(values: Record<string, unknown>) {
  const session = nodeOf({ recorder: values });
  const onOverride = vi.fn();
  const props: FormProps = {
    session, base: session, baseFile: "session.yaml",
    components: [{ instance: "recorder", component: "recorder", path: ["recorder"] } as SessionComponent],
    catalog: { components: new Map(), roles: [], schemaOf: () => schema, sessionConfigOf: () => undefined } as Catalog,
    problems: [], overrides: [], selected: ["recorder"], onSelect: vi.fn(), onOverride, onReset: vi.fn(),
  };
  expect(nodeAt(session, ["recorder"])).toBeTruthy();
  render(<MantineProvider><Form {...props} /></MantineProvider>);
  return onOverride;
}

const marked = (address: string) => screen.getByRole("group", { name: `${address} is deprecated` });

const unused = () => screen.queryByRole("group", { name: "Deprecated settings not used here", hidden: true });

test("a deprecated key not written is not offered, the others are; a folded line tells of them", () => {
  show({});
  expect(screen.getByLabelText("recorder.call_every")).toBeTruthy();
  for (const key of ["number", "choice", "names", "kinds", "part", "untyped"]) {
    expect(screen.queryByLabelText(`recorder.${key}`)).toBeNull();
    expect(screen.queryByText(`+ ${key}`)).toBeNull();
    expect(within(unused()!).getByText(key)).toBeTruthy();
  }
  const line = screen.getByText("6 deprecated settings, not used here");
  expect(line.closest("details")!.open).toBe(false);
  expect(within(unused()!).getAllByText(/: use call_every$/)).toHaveLength(6);
  expect(screen.queryByText("deprecated")).toBeNull();
});

test.each([
  ["number", 5], ["number", null], ["choice", "b"], ["names", ["x"]], ["names", null], ["kinds", "x"], ["kinds", ["x"]],
  ["part", { name: "x" }], ["part", null], ["untyped", 3], ["untyped", { a: 1 }],
])("one that is written (%s: %j) says what to do instead, and is still a field", (key, value) => {
  show({ [key]: value });
  const field = within(marked(`recorder.${key}`));
  expect(field.getByText("deprecated")).toBeTruthy();
  expect(field.getByText("use call_every")).toBeTruthy();
  expect(field.getAllByText(key, { exact: false }).length).toBeGreaterThan(0);
  expect(screen.getAllByText("deprecated")).toHaveLength(1);
});

test("it is still changed and removed like any other, its own description kept", () => {
  const onOverride = show({ number: 5 });
  const field = within(marked("recorder.number"));
  expect(field.getByText("Iterations between lines.")).toBeTruthy();
  fireEvent.change(field.getByRole("textbox", { name: "recorder.number" }), { target: { value: "6" } });
  expect(onOverride).toHaveBeenCalledWith({ path: "recorder.number", value: { text: "6", tag: "int" } });
  expect(field.getByRole("button", { name: /remove recorder\.number/i })).toBeTruthy();
});

test("the folded line leaves out the ones that are written, and goes when none is left", () => {
  show({ number: 5, choice: "b", names: ["x"], kinds: "x", part: {} });
  expect(screen.getByText("1 deprecated setting, not used here")).toBeTruthy();
  expect(within(unused()!).getByText("untyped")).toBeTruthy();
  expect(within(unused()!).queryByText("number")).toBeNull();
  cleanup();
  show({ number: 5, choice: "b", names: ["x"], kinds: "x", part: {}, untyped: 1 });
  expect(screen.queryByText(/not used here/)).toBeNull();
});

test("one inside a list's item says it there, and is not offered in an item without it", () => {
  show({ sections: [{ name: "a", every: 2 }, { name: "b" }] });
  expect(within(marked("recorder.sections.0.every")).getByText("use call_every")).toBeTruthy();
  expect(screen.getAllByText("deprecated")).toHaveLength(1);
  expect(screen.queryByLabelText("recorder.sections.1.every")).toBeNull();
});
