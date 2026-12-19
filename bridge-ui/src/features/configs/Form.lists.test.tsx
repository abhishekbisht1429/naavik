import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { parse } from "yaml";

import { Form, type FormProps } from "./Form";
import { nodeOf, type Override, type Schema } from "./session";

afterEach(cleanup);

// The shapes of the built-in optimizer's schedule, and a value of one of two kinds.
const stage: Schema = {
  type: "object", required: ["name"], additionalProperties: false,
  properties: { name: { type: "string" }, kwargs: { type: "object", additionalProperties: { "x-naavik-untyped": true } } },
};
const schema: Schema = {
  type: "object",
  properties: {
    stages: { type: "array", items: stage, description: "The schedules, one per stage." },
    milestones: { type: "array", items: { type: "integer" } },
    activities: { type: "array", items: { enum: ["cpu", "cuda"] }, default: ["cpu"] },
    groups: { anyOf: [{ type: "array", items: { type: "object", properties: { match: { type: "string" } } }, "x-naavik-item-key": "match" }, { type: "null" }], default: null },
    class_token: { anyOf: [{ type: "boolean" }, { type: "object", properties: { init_std: { type: "number", default: 0.02 } } }] },
  },
};

function show(config: Record<string, unknown>, overrides: Override[] = []) {
  const onOverride = vi.fn<FormProps["onOverride"]>();
  const session = nodeOf({ schedule: config });
  render(
    <MantineProvider>
      <Form session={session} base={session} baseFile="session.yaml"
        components={[{ instance: "schedule", component: "schedule", path: ["schedule"] } as FormProps["components"][number]]}
        catalog={{ components: new Map(), roles: [], schemaOf: () => schema, sessionConfigOf: () => undefined }}
        problems={[]} overrides={overrides} selected={["schedule"]} onSelect={vi.fn()}
        onOverride={onOverride} onReset={vi.fn()} />
    </MantineProvider>,
  );
  const written = () => {
    const change = onOverride.mock.lastCall![0];
    return { path: change.path, value: change.value_yaml === undefined || change.value_yaml === null ? change.value : parse(change.value_yaml) };
  };
  return { onOverride, written };
}

test("a list of mappings is a card per item, its fields in it; items are added, moved and removed", () => {
  const { written } = show({ stages: [{ name: "LinearLR" }, { name: "CosineAnnealingLR", kwargs: { T_max: 10 } }] });
  const list = screen.getByRole("group", { name: "schedule.stages" });
  expect(within(list).getByText("The schedules, one per stage.")).toBeTruthy();
  const second = within(list).getByRole("group", { name: "schedule.stages.1" });
  expect((within(second).getByRole("textbox", { name: "schedule.stages.1.name" }) as HTMLInputElement).value).toBe("CosineAnnealingLR");

  fireEvent.click(screen.getByRole("button", { name: "Move schedule.stages.1 up" }));
  expect(written()).toEqual({ path: "schedule.stages",
    value: [{ name: "CosineAnnealingLR", kwargs: { T_max: 10 } }, { name: "LinearLR" }] });
  fireEvent.click(screen.getByRole("button", { name: "Remove schedule.stages.0" }));
  expect(written()).toEqual({ path: "schedule.stages", value: [{ name: "CosineAnnealingLR", kwargs: { T_max: 10 } }] });
  fireEvent.click(screen.getByRole("button", { name: "Add an item to schedule.stages" }));
  expect(written().value).toHaveLength(3);
  // An item's field is changed where it is.
  fireEvent.change(within(second).getByRole("textbox", { name: "schedule.stages.1.name" }), { target: { value: "StepLR" } });
  expect(written()).toEqual({ path: "schedule.stages.1.name", value: { text: "StepLR", tag: "str" } });
});

test("a typed item is added as its type; a list not set but with a default is changed from it", () => {
  const { written } = show({ milestones: [10, 20] });
  fireEvent.change(screen.getByRole("textbox", { name: "New item of schedule.milestones" }), { target: { value: "30" } });
  fireEvent.click(screen.getByRole("button", { name: "Add to schedule.milestones" }));
  expect(written()).toEqual({ path: "schedule.milestones", value: [10, 20, 30] });

  expect(screen.getByText("default: [\"cpu\"]")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Change schedule.activities" }));
  expect(written()).toEqual({ path: "schedule.activities", value: ["cpu"] });
});

test("changes inside a list not drawn yet are kept when the list is written whole", () => {
  const { written } = show({ stages: [{ name: "LinearLR" }, { name: "StepLR" }] },
    [{ path: "schedule.stages.1.name", value: { text: "OneCycleLR", tag: "str" } }]);
  fireEvent.click(screen.getByRole("button", { name: "Remove schedule.stages.0" }));
  expect(written()).toEqual({ path: "schedule.stages", value: [{ name: "OneCycleLR" }] });
});

test("a list item is named by its key; a nullable list is a list", () => {
  show({ groups: [{ match: "head.*" }] });
  expect(within(screen.getByRole("group", { name: "schedule.groups.0" })).getByText("1 · \"head.*\"")).toBeTruthy();
});

test("a value of one of several kinds switches between them, and shows the field of the kind it is", () => {
  const { written } = show({ class_token: true });
  const field = screen.getByRole("group", { name: "schedule.class_token" });
  expect((within(field).getByRole("radio", { name: "yes/no" }) as HTMLInputElement).checked).toBe(true);
  expect(within(field).getByRole("switch", { name: "schedule.class_token" })).toBeTruthy();
  fireEvent.click(within(field).getByRole("radio", { name: "fields" }));
  expect(written()).toEqual({ path: "schedule.class_token", value: {} });
});

test("a list can still be written as YAML, and back to its items", () => {
  const { written } = show({ milestones: [10] });
  fireEvent.click(screen.getByRole("button", { name: "Edit schedule.milestones as YAML" }));
  fireEvent.change(screen.getByRole("textbox", { name: "schedule.milestones" }), { target: { value: "[5, 15]" } });
  expect(written()).toEqual({ path: "schedule.milestones", value: [5, 15] });
  fireEvent.click(screen.getByRole("button", { name: "Edit schedule.milestones as fields" }));
  expect(screen.getByRole("group", { name: "schedule.milestones" })).toBeTruthy();
});
