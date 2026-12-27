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
