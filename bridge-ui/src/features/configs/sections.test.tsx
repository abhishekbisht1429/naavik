/** A setting that is a mapping, however its component declares it: what it takes is offered, in the session's form and
 * for a value given by itself alike; where nothing is known of it, any key or YAML. Never an empty box. */
import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useMemo, useState } from "react";
import { afterEach, describe, expect, test } from "vitest";

import type { Catalog } from "./catalog";
import { Form } from "./Form";
import { nodeAt, nodeOf, type Override, plainOf, type Schema, type SessionComponent, withOverride, withOverrides } from "./session";
import { ValueField } from "./ValueField";

afterEach(cleanup);

const mapping = (properties: Record<string, Schema>, required: string[] = []): Schema =>
  ({ type: "object", properties, required, additionalProperties: false });
const line = mapping({ kind: { enum: ["line"] }, length: { type: "integer" }, color: { type: "string", default: "red" } }, ["kind", "length"]);
const circle = mapping({ kind: { enum: ["circle"] }, radius: { type: "number" }, color: { type: "string", default: "red" } }, ["kind", "radius"]);
const given: { now: unknown } = { now: undefined };

function InSession({ schema, start }: { schema?: Schema; start: unknown }) {
  const [overrides, setOverrides] = useState<Override[]>([]);
  const base = useMemo(() => nodeOf({ m: { part: start } }), [start]);
  const session = withOverrides(base, overrides);
  const part = nodeAt(session, ["m", "part"]);
  given.now = part && plainOf(part);
  return <Form session={session} base={base} baseFile="" components={[{ instance: "m", component: "m", path: ["m"] } as SessionComponent]}
    catalog={{ components: new Map(), roles: [], sessionConfigOf: () => undefined,
      schemaOf: () => mapping(schema ? { part: schema } : {}) } as Catalog}
    problems={[]} overrides={overrides} selected={["m"]} onSelect={() => {}} onReset={() => {}}
    onOverride={(override) => setOverrides((all) => withOverride(all, override))} />;
}

function ByItself({ schema, start }: { schema?: Schema; start: unknown }) {
  const [value, setValue] = useState<unknown>(start);
  given.now = value;
  return <ValueField label="the value" name="part" schema={schema} value={value} onValue={setValue} />;
}

describe.each([["the session's form", InSession, "m.part"], ["a value given by itself", ByItself, "part"]] as const)("%s", (_, Held, at) => {
  const show = (schema: Schema | undefined, start: unknown = {}) => render(<MantineProvider><Held schema={schema} start={start} /></MantineProvider>);
  const box = (key: string) => screen.queryByRole("textbox", { name: `${at}.${key}` });
  const offered = (key: string) => box(key) ?? screen.queryByRole("combobox", { name: `${at}.${key}` }) ?? screen.queryByRole("button", { name: `+ ${key}` });
  const give = (element: HTMLElement, text: string) => {
    fireEvent.change(element, { target: { value: text } });
    fireEvent.blur(element);
  };

  test.each<[string, Schema]>([["a plain dict", { type: "object" }], ["a plain dict or null", { type: ["object", "null"] }],
    ["one class or a plain dict", { anyOf: [line, { type: "object" }] }]])("%s takes any key", (_name, schema) => {
    show(schema);
    fireEvent.change(screen.getByRole("textbox", { name: `New key in ${at}` }), { target: { value: "depth" } });
    fireEvent.change(screen.getByRole("textbox", { name: `Value for new key in ${at}` }), { target: { value: "[1, 2]" } });
    fireEvent.click(within(screen.getByLabelText(`Add key to ${at}`)).getByRole("button", { name: "Add" }));
    expect(given.now).toEqual({ depth: [1, 2] });
  });

  test.each<[string, Schema]>([["one of two classes", { anyOf: [line, circle] }], ["one of two classes or null", { anyOf: [line, circle, { type: "null" }] }],
    ["text or one of two classes", { anyOf: [{ type: "string" }, line, circle] }]])("%s offers the settings of both, then of the one that fits", async (_name, schema) => {
    show(schema);
    for (const key of ["kind", "length", "radius", "color"]) expect(offered(key), key).toBeTruthy();
    expect(screen.getByText(/one of these sets of settings: kind, length, color; or kind, radius, color/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "+ radius" }));
    give(box("radius")!, "2.5");
    expect(given.now).toEqual({ radius: 2.5 });
    expect(offered("length")).toBeNull();
    expect(screen.queryByText(/one of these sets/)).toBeNull();
    // Of the class it is, each key is what that class says: its one kind, required.
    fireEvent.click(screen.getByRole("combobox", { name: `${at}.kind` }));
    expect((await screen.findAllByRole("option", { hidden: true })).map((option) => option.textContent)).toEqual(["circle"]);
  });

  test("the class is told by the choice written too", () => {
    show({ anyOf: [line, circle] }, { kind: "line" });
    expect(offered("length")).toBeTruthy();
    expect(offered("radius")).toBeNull();
  });

  test("one that fits no class still shows what it has, and the settings of all", () => {
    show({ anyOf: [line, circle] }, { length: 1, radius: 2 });
    expect(box("length")).toBeTruthy();
    expect(box("radius")).toBeTruthy();
    expect(offered("color")).toBeTruthy();
  });

  test("one that takes nothing says so", () => {
    show(mapping({}));
    expect(screen.getByText("It takes no settings.")).toBeTruthy();
  });

  test("any is given as YAML, and back in its fields", () => {
    show(line);
    fireEvent.click(screen.getByRole("button", { name: `Edit ${at} as YAML` }));
    fireEvent.change(screen.getByRole("textbox", { name: at }), { target: { value: "{kind: line, length: 4}" } });
    expect(given.now).toEqual({ kind: "line", length: 4 });
    fireEvent.click(screen.getByRole("button", { name: `Edit ${at} as fields` }));
    expect((box("length") as HTMLInputElement).value).toBe("4");
  });
});

test("a setting its component does not declare takes any key", () => {
  render(<MantineProvider><InSession start={{}} /></MantineProvider>);
  expect(screen.getByRole("textbox", { name: "New key in m.part" })).toBeTruthy();
});

test("a value given as an empty section says it is", () => {
  render(<MantineProvider><ByItself schema={line} start={{}} /></MantineProvider>);
  expect(screen.getByText("Nothing is set in it: it is given as an empty section.")).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox", { name: "part.length" }), { target: { value: "3" } });
  fireEvent.blur(screen.getByRole("textbox", { name: "part.length" }));
  expect(screen.queryByText(/an empty section/)).toBeNull();
});
