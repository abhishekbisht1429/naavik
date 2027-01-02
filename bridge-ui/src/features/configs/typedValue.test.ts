/** A value given by itself as it is typed: what it is read as, what cannot be read, and that what is shown of a value
 * is read as that value again. */
import { expect, test } from "vitest";

import type { Schema } from "./session";
import { kindOfField, readTyped, readTypedValues, typedText, typedValuesText } from "./typedValue";

const kinds = Object.fromEntries(Object.entries({
  any: undefined, text: { type: "string" }, maybeText: { anyOf: [{ type: "string" }, { type: "null" }] },
  whole: { type: "integer" }, number: { type: "number" }, maybeNumber: { type: ["number", "null"] },
} satisfies Record<string, Schema | undefined>).map(([name, schema]) => [name, kindOfField(schema as Schema | undefined)]));
const one = (kind: string, text: string) => readTyped(text, kinds[kind]!);
const many = (kind: string, text: string) => readTypedValues(text, kinds[kind]!);

test("where no schema says a kind, text is read as YAML: a mapping or a list is one", () => {
  for (const [text, value] of [["2", 2], ["3e-4", 0.0003], ["true", true], ["null", null], ["relu", "relu"], ['"2"', "2"],
    ["{a: 1, b: [x, 2]}", { a: 1, b: ["x", 2] }], ["[1, 2]", [1, 2]], ["launch:run-1/base@latest", "launch:run-1/base@latest"]] as const) {
    expect(one("any", text)).toEqual({ value });
  }
});

test("nothing typed is no value, and what cannot be read is none either, saying why", () => {
  for (const kind of Object.keys(kinds)) {
    expect(one(kind, "  ")).toEqual({});
    expect(many(kind, "")).toEqual({});
  }
  for (const [kind, text] of [["any", "{a: 1"], ["any", "[1, 2"], ["any", "a # b"], ["whole", "1.5"], ["whole", "null"], ["number", "fast"],
    ["any", ".inf"], ["any", "{a: .nan}"], ["any", "{3: x}"], ["any", "{a: [{true: 1}]}"]] as const) {
    expect(one(kind, text).problem, text).toBeTruthy();
    expect("value" in one(kind, text), text).toBe(false);
  }
  expect(one("any", '{"3": x}')).toEqual({ value: { 3: "x" } });
  expect(many("whole", "1, x").problem).toBe("value 2 is not a whole number");
  expect(many("any", "1, {a: 1").problem).toBeTruthy();
});

test("a text field's text is its value as typed, whatever it looks like", () => {
  expect(one("text", "007")).toEqual({ value: "007" });
  expect(one("text", "{not: yaml")).toEqual({ value: "{not: yaml" });
  expect(one("text", "null")).toEqual({ value: "null" });
  expect(one("maybeText", "null")).toEqual({ value: null });
  expect(one("maybeText", '"null"')).toEqual({ value: "null" });
  expect(many("text", "1, 2")).toEqual({ value: ["1", "2"] });
  expect(one("maybeNumber", "null")).toEqual({ value: null });
  expect(one("number", ".inf")).toEqual({ value: ".inf" });
});

test("values are separated by commas, not by those inside brackets or quotes", () => {
  expect(many("any", '{"a": 1, "b": 2}')).toEqual({ value: [{ a: 1, b: 2 }] });
  expect(many("any", "[1, 2], [3, 4]")).toEqual({ value: [[1, 2], [3, 4]] });
  expect(many("any", '"a, b", c')).toEqual({ value: ["a, b", "c"] });
  expect(many("any", "[1, 2]")).toEqual({ value: [1, 2] });       // one list: the values themselves
});

test("what is shown of a value is read as that value again", () => {
  for (const value of [1, 0.5, true, null, "relu", "2", "null", "a, b", "a # b", "{x", "", { a: [1] }, [1, 2], 'say "hi"']) {
    expect(readTyped(typedText(value, kinds.any!), kinds.any!), JSON.stringify(value)).toEqual({ value });
    expect(readTypedValues(typedValuesText([value], kinds.any!), kinds.any!), JSON.stringify(value)).toEqual({ value: [value] });
    expect(readTypedValues(typedValuesText([value, 7], kinds.any!), kinds.any!), JSON.stringify(value)).toEqual({ value: [value, 7] });
  }
  for (const value of ["007", "a, b", "null", "", '"quoted"', "{x"]) {
    expect(readTyped(typedText(value, kinds.maybeText!), kinds.maybeText!), value).toEqual({ value });
    expect(readTypedValues(typedValuesText([value, "z"], kinds.maybeText!), kinds.maybeText!), value).toEqual({ value: [value, "z"] });
  }
  expect(typedValuesText([1, 2, "relu"], kinds.any!)).toBe("1, 2, relu");
});
