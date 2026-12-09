import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { parse } from "yaml";

import { Form, type FormProps } from "./Form";
import { nodeOf, type Schema } from "./session";

afterEach(cleanup);

const strings: Schema = { type: "array", items: { type: "string" } };
const schema: Schema = {
  type: "object",
  required: ["args"],
  properties: {
    args: { type: "array", items: { anyOf: [{ type: "string" }, strings] } },
    outputs: { anyOf: [{ type: "string" }, { $ref: "#/$defs/Keys" }, { type: "object" }] },
    named: { type: "object", additionalProperties: { $ref: "#/$defs/Keys" } },
  },
  $defs: { Keys: strings },
};

function show(config: Record<string, unknown>) {
  const onOverride = vi.fn<FormProps["onOverride"]>();
  function form(value: Record<string, unknown>) {
    const session = nodeOf({ forward: value });
    return (
      <MantineProvider>
        <Form session={session} base={session} baseFile="session.yaml"
          components={[{ instance: "forward", component: "forward", path: ["forward"] } as FormProps["components"][number]]}
          catalog={{ components: new Map(), roles: [], schemaOf: () => schema, sessionConfigOf: () => undefined }}
          problems={[]} overrides={[]} selected={["forward"]} onSelect={vi.fn()}
          onOverride={onOverride} onReset={vi.fn()} />
      </MantineProvider>
    );
  }
  const view = render(form(config));
  const written = () => {
    const change = onOverride.mock.lastCall?.[0];
    expect(change?.value).toBeUndefined();
    expect(change?.value_yaml).toEqual(expect.any(String));
    return { path: change?.path, value: parse(change!.value_yaml!) };
  };
  return { onOverride, written, reopen: (value: Record<string, unknown>) => view.rerender(form(value)) };
}

test("a quoted Forward list can be repaired in the form and reopened with its nesting and order", () => {
  const { onOverride, written, reopen } = show({ args: "[image_batch, [left, right]]" });
  expect(onOverride).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Use as list" }));
  const change = written();
  expect(change).toEqual({ path: "forward.args", value: ["image_batch", ["left", "right"]] });
  reopen({ args: change.value });
  // Reopened as its items, in order: a text, then a list of two.
  const item = (name: string) => (screen.getByRole("textbox", { name }) as HTMLInputElement).value;
  expect([item("forward.args.0"), item("forward.args.1.0"), item("forward.args.1.1")]).toEqual(["image_batch", "left", "right"]);
  expect(screen.queryByRole("button", { name: "Use as list" })).toBeNull();
});

test("a required list without a default can be entered in block YAML", () => {
  const { written } = show({});
  fireEvent.click(screen.getByRole("button", { name: "Edit forward.args as YAML" }));
  const args = screen.getByRole("textbox", { name: "forward.args" });
  fireEvent.change(args, { target: { value: "- image_batch\n- [left, right]" } });
  fireEvent.blur(args);
  expect(written()).toEqual({ path: "forward.args", value: ["image_batch", ["left", "right"]] });
});

test("a field currently holding text can switch to its list or mapping alternatives", () => {
  const { written, reopen } = show({ outputs: "scores" });
  // Switched to a list, the text is its first item.
  fireEvent.click(screen.getByRole("radio", { name: "list" }));
  expect(written()).toEqual({ path: "forward.outputs", value: ["scores"] });
  reopen({ outputs: ["scores"] });
  fireEvent.change(screen.getByRole("textbox", { name: "New item of forward.outputs" }), { target: { value: "features" } });
  fireEvent.click(screen.getByRole("button", { name: "Add to forward.outputs" }));
  expect(written()).toEqual({ path: "forward.outputs", value: ["scores", "features"] });
  reopen({ outputs: ["scores", "features"] });
  fireEvent.click(screen.getByRole("radio", { name: "mapping" }));
  expect(written()).toEqual({ path: "forward.outputs", value: {} });
});

test("new and existing values in a mapping use its declared list type", () => {
  const { written } = show({ named: { old: "[x, y]" } });
  fireEvent.click(screen.getByRole("button", { name: "Use as list" }));
  expect(written()).toEqual({ path: "forward.named.old", value: ["x", "y"] });

  fireEvent.change(screen.getByRole("textbox", { name: "New key in forward.named" }), { target: { value: "new" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Value for new key in forward.named" }), { target: { value: "[a, b]" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(written()).toEqual({ path: "forward.named.new", value: ["a", "b"] });
});
