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
const scalar = (text: string, tag: "str" | "null" = "str"): ConfigNode =>
  ({ kind: "scalar", text, tag, origin: null });

const schema: Schema = {
  type: "object", properties: {
    optimizer: { type: "object", required: ["name"], properties: {
      name: { type: "string" },
      kwargs: { type: "object", additionalProperties: { "x-naavik-untyped": true } },
    } },
    lr_scheduler: { anyOf: [{ type: "object", properties: { stages: { type: "array" } } }, { type: "null" }], default: null },
  }, required: ["optimizer"],
};

function show(entry: ConfigNode) {
  const onOverride = vi.fn();
  const props: FormProps = {
    session: mapping([["optimizer", entry]]), base: mapping([["optimizer", entry]]),
    baseFile: "session.yaml", components: [{ instance: "optimizer", component: "optimizer", path: ["optimizer"] } as SessionComponent],
    catalog: { components: new Map(), roles: [], schemaOf: () => schema, sessionConfigOf: () => undefined } as Catalog,
    problems: [], overrides: [], selected: ["optimizer"], onSelect: vi.fn(), onOverride, onReset: vi.fn(),
  };
  render(<MantineProvider><Form {...props} /></MantineProvider>);
  return onOverride;
}

test("a missing nested object opens as named fields", () => {
  const onOverride = show(mapping());
  fireEvent.click(screen.getByRole("button", { name: "Add fields for optimizer.optimizer" }));
  expect(onOverride).toHaveBeenCalledWith({ path: "optimizer.optimizer", value_yaml: "{}" });
});

test("a required nested object not set yet says it is required", () => {
  show(mapping());
  const add = screen.getByRole("button", { name: "Add fields for optimizer.optimizer" });
  const said = add.getAttribute("aria-describedby");
  expect(said && document.getElementById(said)?.textContent).toBe("required");
});

test("a required field inside a nested object can be entered by name", () => {
  const onOverride = show(mapping([["optimizer", mapping()]]));
  const name = screen.getByRole("textbox", { name: "optimizer.optimizer.name" });
  fireEvent.change(name, { target: { value: "Adam" } });
  fireEvent.blur(name);
  expect(onOverride).toHaveBeenCalledWith({ path: "optimizer.optimizer.name", value: { text: "Adam", tag: "str" } });
});

test("an open nested mapping accepts a named value", () => {
  const onOverride = show(mapping([["optimizer", mapping([["kwargs", mapping()]])]]));
  fireEvent.change(screen.getByRole("textbox", { name: "New key in optimizer.optimizer.kwargs" }), { target: { value: "lr" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Value for new key in optimizer.optimizer.kwargs" }), { target: { value: "0.001" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(onOverride).toHaveBeenCalledWith({ path: "optimizer.optimizer.kwargs.lr", value_yaml: "0.001" });
});

test("an existing scalar is kept until explicitly replaced with object fields", () => {
  const onOverride = show(mapping([["optimizer", scalar("")]]));
  expect(screen.getByText(/its settings need named fields/)).toBeTruthy();
  expect(onOverride).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Replace with fields" }));
  expect(onOverride).toHaveBeenCalledWith({ path: "optimizer.optimizer", value_yaml: "{}" });
});

test("a nullable object can be opened without changing its default first", () => {
  const onOverride = show(mapping([["optimizer", mapping([["name", scalar("Adam")]])], ["lr_scheduler", scalar("null", "null")]]));
  expect(onOverride).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Add fields" }));
  expect(onOverride).toHaveBeenCalledWith({ path: "optimizer.lr_scheduler", value_yaml: "{}" });
});
