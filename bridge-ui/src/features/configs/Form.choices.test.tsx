/** A field whose schema lists its values (`enum`: an optimizer's class, a
 * schedule's) is a dropdown of them, set or not, and so is a new item of a
 * list of them: typing filters it, Enter picks the first that matches. A
 * class's arguments are the fields of the class named beside them. */

import { MantineProvider } from "@mantine/core";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { Form, type FormProps } from "./Form";
import type { Catalog } from "./catalog";
import type { ConfigNode, Schema, SessionComponent } from "./session";

afterEach(cleanup);

const mapping = (entries: [string, ConfigNode][] = []): ConfigNode => ({
  kind: "mapping", entries: entries.map(([key, node]) => ({ key, node })),
});
const scalar = (text: string): ConfigNode => ({ kind: "scalar", text, tag: "str", origin: null });

const OPTIMIZERS = ["Adam", "AdamW", "RMSprop", "SGD"];
const SCHEDULES = ["ConstantLR", "CosineAnnealingLR", "LinearLR", "StepLR"];
const schema: Schema = {
  type: "object", required: ["name"], properties: {
    name: { type: "string", enum: OPTIMIZERS },
    warmup: { type: "string", enum: SCHEDULES },
    stages: { type: "array", items: { type: "string", enum: SCHEDULES } },
    kwargs: { type: "object", description: "Its constructor arguments.", "x-naavik-class-arguments": { named_by: "name", classes: {
      SGD: { type: "object", additionalProperties: false, properties: {
        lr: { type: "number", default: 0.001 }, momentum: { type: "number", default: 0 } } },
      Adam: { type: "object", additionalProperties: false, properties: {
        lr: { type: "number", default: 0.001 }, amsgrad: { type: "boolean", default: false } } },
    } } },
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

/** Typing into `input` as a person does: focused first (Mantine takes a change to an input not
 * focused for autofill), and a moment later (its dropdown, opened on focus, settles on a timer). */
async function type(input: HTMLElement, text: string) {
  act(() => input.focus());
  fireEvent.click(input);
  await act(() => new Promise((settled) => setTimeout(settled, 0)));
  fireEvent.change(input, { target: { value: text } });
}

async function typeAndEnter(input: HTMLElement, text: string) {
  await type(input, text);
  await waitFor(() => expect(screen.getAllByRole("option", { hidden: true }).length).toBeGreaterThan(0));
  fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
}

test("a set field with choices filters as one types, and Enter picks the first match", async () => {
  const onOverride = show(mapping([["name", scalar("Adam")]]));
  const name = screen.getByLabelText("optimizer.name", { selector: "input" });
  await type(name, "rms");
  await waitFor(() => expect(screen.getAllByRole("option", { hidden: true }).map((option) => option.textContent))
    .toEqual(["RMSprop"]));
  fireEvent.keyDown(name, { key: "Enter", code: "Enter" });
  await waitFor(() => expect(onOverride).toHaveBeenCalledWith({ path: "optimizer.name", value: { text: "RMSprop", tag: "str" } }));
});

test("an unset field with choices, and a list's new item, are picked the same way", async () => {
  const onOverride = show(mapping([["name", scalar("Adam")]]));
  fireEvent.click(screen.getByRole("button", { name: "+ warmup" }));
  await typeAndEnter(screen.getByLabelText("optimizer.warmup", { selector: "input" }), "linear");
  await waitFor(() => expect(onOverride).toHaveBeenCalledWith(expect.objectContaining({
    path: "optimizer.warmup", value: { text: "LinearLR", tag: "str" } })));

  fireEvent.click(screen.getByRole("button", { name: "+ stages" }));
  await typeAndEnter(await screen.findByLabelText("Add an item to optimizer.stages", { selector: "input" }), "cos");
  await waitFor(() => expect(JSON.stringify(onOverride.mock.calls.at(-1))).toContain("CosineAnnealingLR"));
});

test("a class's arguments are the fields of the class named beside them, each with its default", () => {
  show(mapping([["name", scalar("SGD")], ["kwargs", mapping([])]]));
  const field = (name: string) => screen.queryByLabelText(`optimizer.kwargs.${name}`, { selector: "input" });
  expect(field("lr")?.getAttribute("placeholder")).toBe("0.001");
  expect(field("momentum")?.getAttribute("placeholder")).toBe("0");
  expect(field("amsgrad")).toBeNull();
  expect(screen.getByText("Its constructor arguments.")).toBeTruthy();

  cleanup();
  show(mapping([["name", scalar("Adam")], ["kwargs", mapping([])]]));
  expect(field("amsgrad")).toBeTruthy();
  expect(field("momentum")).toBeNull();
});
