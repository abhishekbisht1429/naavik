/** A component that declares no fields (no `config_schema`) is edited as an
 * open mapping: any key added, its keys edited, or the whole entry as YAML. */

import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { Form, type FormProps } from "./Form";
import type { Catalog } from "./catalog";
import type { ConfigNode, Schema, SessionComponent } from "./session";

afterEach(cleanup);

const mapping = (entries: [string, ConfigNode][] = []): ConfigNode => ({
  kind: "mapping", entries: entries.map(([key, node]) => ({ key, node })),
});
const scalar = (text: string, tag: "str" | "int" | "null" = "str"): ConfigNode => ({ kind: "scalar", text, tag, origin: null });

/** What the catalog gives a component without a `config_schema`. */
const UNTYPED: Schema = { type: "object", title: "probe", "x-naavik-untyped": true };

function show(entry: ConfigNode, schema: Schema = UNTYPED) {
  const onOverride = vi.fn();
  const props: FormProps = {
    session: mapping([["probe", entry]]), base: mapping([["probe", entry]]),
    baseFile: "session.yaml", components: [{ instance: "probe", component: "probe", path: ["probe"] } as SessionComponent],
    catalog: { components: new Map(), roles: [], schemaOf: () => schema, sessionConfigOf: () => undefined } as Catalog,
    problems: [], overrides: [], selected: ["probe"], onSelect: vi.fn(), onOverride, onReset: vi.fn(),
  };
  render(<MantineProvider><Form {...props} /></MantineProvider>);
  return onOverride;
}

test("an empty entry says it declares no fields and takes any key", () => {
  const onOverride = show(scalar("null", "null"));
  expect(screen.getByLabelText("No declared fields").textContent).toMatch(/declares no fields/);
  fireEvent.change(screen.getByRole("textbox", { name: "New key in probe" }), { target: { value: "layers" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Value for new key in probe" }), { target: { value: "[1, 2]" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(onOverride).toHaveBeenCalledWith({ path: "probe.layers", value_yaml: "[1, 2]" });
});

test("a written entry keeps its keys editable and takes new ones", () => {
  const onOverride = show(mapping([["every", scalar("10", "int")]]));
  fireEvent.change(screen.getByRole("textbox", { name: "probe.every" }), { target: { value: "20" } });
  expect(onOverride).toHaveBeenCalledWith({ path: "probe.every", value: { text: "20", tag: "int" } });
  expect(screen.getByRole("textbox", { name: "New key in probe" })).toBeTruthy();
});

test("the whole entry can be edited as YAML, and back as fields", () => {
  const onOverride = show(mapping([["every", scalar("10", "int")]]));
  fireEvent.click(screen.getByRole("switch", { name: "Edit as YAML" }));
  const yaml = screen.getByRole("textbox", { name: "probe" }) as HTMLTextAreaElement;
  expect(yaml.value).toBe('{"every": 10}');
  expect(screen.queryByRole("textbox", { name: "probe.every" })).toBeNull();
  // The entry itself is not reset or removed from here.
  expect(screen.queryByRole("button", { name: "remove probe" })).toBeNull();
  fireEvent.change(yaml, { target: { value: "every: 10\nnested:\n  a: 1\n" } });
  expect(onOverride).toHaveBeenCalledWith({ path: "probe", value_yaml: "every: 10\nnested:\n  a: 1\n" });
  fireEvent.click(screen.getByRole("switch", { name: "Edit as YAML" }));
  expect(screen.getByRole("textbox", { name: "probe.every" })).toBeTruthy();
});

test("a component with declared fields is not offered free keys", () => {
  show(mapping([["every", scalar("10", "int")]]), { type: "object", properties: { every: { type: "integer" } } });
  expect(screen.queryByLabelText("No declared fields")).toBeNull();
  expect(screen.queryByRole("textbox", { name: "New key in probe" })).toBeNull();
});
