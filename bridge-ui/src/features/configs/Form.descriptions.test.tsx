/** What each field means (its schema's `description`) is shown with it, in
 * every state a field can be in: set, unset, nested, YAML, offered to add,
 * and a scalar to be replaced by fields. */

import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { Form, type FormProps } from "./Form";
import type { Catalog } from "./catalog";
import type { ConfigNode, Schema, SessionComponent } from "./session";

afterEach(cleanup);

const mapping = (entries: [string, ConfigNode][] = []): ConfigNode => ({
  kind: "mapping", entries: entries.map(([key, node]) => ({ key, node })),
});
const scalar = (text: string, tag: "str" | "int" | "bool" | "null" = "str"): ConfigNode =>
  ({ kind: "scalar", text, tag, origin: null });
const list = (...items: string[]): ConfigNode => ({ kind: "list", items: items.map((item) => scalar(item)) } as ConfigNode);

const schema: Schema = {
  type: "object", required: ["name"], properties: {
    name: { type: "string", description: "The optimizer's class in torch.optim." },
    steps: { type: "integer", default: 1, description: "Iterations per optimizer step." },
    fused: { type: "boolean", description: "Use the fused implementation." },
    mode: { enum: ["fast", "slow"], default: "fast", description: "How hard it works." },
    milestones: { type: "array", items: { type: "integer" }, description: "Step counts between stages." },
    schedule: { type: "object", description: "The learning-rate schedule.", properties: {
      kind: { type: "string", default: "cosine", description: "Shape of the schedule." },
    } },
    warmup: { anyOf: [{ type: "object", properties: { steps: { type: "integer" } } }, { type: "null" }],
      default: null, description: "A warm-up before the schedule." },
    label: { type: "string", description: "A name shown in summaries." },
  },
};

function show(entry: ConfigNode) {
  const props: FormProps = {
    session: mapping([["optimizer", entry]]), base: mapping([["optimizer", entry]]),
    baseFile: "session.yaml", components: [{ instance: "optimizer", component: "optimizer", path: ["optimizer"] } as SessionComponent],
    catalog: { components: new Map(), roles: [], schemaOf: () => schema, sessionConfigOf: () => undefined } as Catalog,
    problems: [], overrides: [], selected: ["optimizer"], onSelect: vi.fn(), onOverride: vi.fn(), onReset: vi.fn(),
  };
  render(<MantineProvider><Form {...props} /></MantineProvider>);
}

test("a set field's description is linked to its input", () => {
  show(mapping([["name", scalar("Adam")], ["fused", scalar("true", "bool")], ["milestones", list("10", "20")],
    ["schedule", mapping([["kind", scalar("linear")]])]]));
  expect(screen.getByRole("textbox", { name: "optimizer.name" }).getAttribute("aria-describedby")).toBeTruthy();
  for (const [field, text] of [["optimizer.name", "The optimizer's class in torch.optim."],
    ["optimizer.milestones", "Step counts between stages."], ["optimizer.schedule.kind", "Shape of the schedule."]]) {
    // A list is described as a whole, its items each an input.
    const input = screen.queryByLabelText(field!, { selector: "input, textarea" }) ?? screen.getByRole("group", { name: field });
    const described = document.getElementById(input.getAttribute("aria-describedby")!.split(" ")[0]!);
    expect(described?.textContent).toBe(text);
  }
  expect(screen.getByText("Use the fused implementation.")).toBeTruthy();
  // A nested section says what it is, under its name.
  expect(screen.getByText("The learning-rate schedule.")).toBeTruthy();
});

test("an unset field shows its description, before and after it is asked for", () => {
  show(mapping([["name", scalar("Adam")]]));
  // With a default (an input) and a choice: described where they are.
  expect(screen.getByText("Iterations per optimizer step.")).toBeTruthy();
  expect(screen.getByText("How hard it works.")).toBeTruthy();
  // A nested object to add: its + button is described.
  expect(screen.getByRole("button", { name: "+ schedule" }).getAttribute("aria-description")).toBe("The learning-rate schedule.");
  // An optional one without a default: its + button is described before it is added.
  const add = screen.getByRole("button", { name: "+ label" });
  expect(add.getAttribute("aria-description")).toBe("A name shown in summaries.");
  fireEvent.click(add);
  expect(screen.getByText("A name shown in summaries.")).toBeTruthy();
});

test("a scalar that must become fields says what the field is before it is replaced", () => {
  show(mapping([["name", scalar("Adam")], ["schedule", scalar("cosine")]]));
  const prompt = screen.getByText(/its settings need named fields/).closest("div")!.parentElement!;
  expect(within(prompt).getByText("The learning-rate schedule.")).toBeTruthy();
});

test("a nullable field's description comes from the field, not one of its alternatives", () => {
  show(mapping([["name", scalar("Adam")], ["warmup", scalar("null", "null")]]));
  expect(screen.getByText("A warm-up before the schedule.")).toBeTruthy();
});
