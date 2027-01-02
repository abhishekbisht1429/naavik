/** A value given by itself (an override, the values a recipe varies, what a session asks at launch) as the text it is
 * typed as: read as YAML, or as the kind its field is where its schema says one. What cannot be read is no value, and
 * why is said: never the text in its place. */

import { type Document, isMap, isScalar, isSeq, parseDocument, visit } from "yaml";

import { choicesOf, scalarOf, type Schema, schemaTypes, type Tag, tagOf, withoutNull } from "./session";

/** What was typed: its value (none while nothing is typed, or it cannot be read), or why it cannot be read. */
export interface Typed<T = unknown> { value?: T; problem?: string }

/** A field as a value given by itself is entered: null allowed or not, and the schema without it. */
export interface Kind {
  schema: Schema | undefined;
  nullable: boolean;
  /** The one kind its text is read as; null: as YAML reads it. */
  tag: Tag | null;
  /** The values it may have, when they are listed (yes and no of a bool). */
  choices: unknown[] | null;
  /** It may be a mapping or a list: entered in fields of its own, not in one line. */
  fields: boolean;
}

export function kindOfField(field: Schema | undefined): Kind {
  const schema = field && withoutNull(field, field);
  const options = field?.anyOf ?? field?.oneOf ?? [];
  const types = schema ? schemaTypes(schema, field) : new Set<string>();
  const listed = choicesOf(schema);
  const tag = tagOf(schema);
  return {
    schema, tag,
    nullable: field?.type === "null" || (Array.isArray(field?.type) && field.type.includes("null"))
      || options.some((option) => option.type === "null") || (listed?.includes(null) ?? false),
    choices: listed?.filter((choice) => choice !== null) ?? (tag === "bool" ? [true, false] : null),
    fields: types.has("object") || types.has("array"),
  };
}

const NOT: Partial<Record<Tag, string>> = { int: "not a whole number", float: "not a number", bool: "not true or false" };
/** A number YAML has and JSON has not. */
export const ENDLESS = /^[-+]?\.(inf|nan)$/i;
const QUOTE = "it cannot be read: write text that has : # [ ] { } or a comma in quotes";

/** Why a scalar written as `text` is not of the kind `tag` (a number that is none): null when it is. */
export function notOfKind(text: string, tag: string): string | null {
  if (tag === "int") return /^[-+]?\d+$/.test(text.trim()) ? null : NOT.int!;
  if (tag === "float") return text.trim() !== "" && Number.isFinite(Number(text)) ? null : NOT.float!;
  return null;
}

/** Why what was typed as YAML cannot be given as it is, or null: it is not YAML, or has a key that is no text (`{3: x}`),
 * which would be given as one. */
export function notYaml(document: Document): string | null {
  if (document.errors.length) return QUOTE;
  let key: unknown;
  visit(document, { Pair(_, pair) {
    if (isScalar(pair.key) && typeof pair.key.value !== "string") key = pair.key.value;
  } });
  return key === undefined ? null : `the key ${String(key)} is not text: put it in quotes if it is, or write it in the session file`;
}

/** A comment in what was typed would be dropped unsaid. */
const hasComment = (text: string) => /(^|\s)#/.test(text.replace(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'/g, '""'));

/** `value` as one of the kind `tag`, or why it is none. */
function ofKind(value: unknown, { tag, nullable }: Kind): Typed {
  if (value === null) return nullable || tag === null || tag === "str" ? { value } : { problem: NOT[tag] ?? QUOTE };
  if (tag === "int" && !Number.isInteger(value)) return { problem: NOT.int };
  if (tag === "float" && typeof value !== "number") return { problem: NOT.float };
  if (tag === "bool" && typeof value !== "boolean") return { problem: NOT.bool };
  return { value };
}

/** Every number in `value` is one a mission file can hold (neither endless nor none). */
function finite(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  return typeof value !== "object" || value === null || Object.values(value).every(finite);
}

/** One value from what was typed. */
export function readTyped(text: string, kind: Kind): Typed {
  const typed = text.trim();
  if (typed === "") return {};
  if (kind.tag === "str") {
    if (kind.nullable && typed === "null") return { value: null };
    if (/^".*"$/.test(typed)) {
      try {
        return { value: JSON.parse(typed) };
      } catch { /* a text that only begins and ends so */ }
    }
    return { value: typed };
  }
  // No JSON number: given as its text, which whoever can hold one reads.
  if (kind.tag === "float" && ENDLESS.test(typed)) return { value: typed };
  if (hasComment(typed)) return { problem: QUOTE };
  const document = parseDocument(typed);
  const problem = notYaml(document);
  if (problem) return { problem };
  const value = document.toJS() as unknown;
  return finite(value) ? ofKind(value, kind) : { problem: NOT.float };
}

/** The values a recipe varies from what was typed: separated by commas (`1, 2`), or as one list (`[1, 2]`); a comma
 * inside brackets or quotes separates nothing of them. */
export function readTypedValues(text: string, kind: Kind): Typed<unknown[]> {
  const typed = text.trim();
  if (typed === "") return {};
  if (hasComment(typed)) return { problem: QUOTE };
  const source = `[${typed}\n]`;
  const document = parseDocument(source);
  const problem = notYaml(document);
  if (problem || !isSeq(document.contents)) return { problem: problem ?? QUOTE };
  const only = document.contents.items.length === 1 ? document.contents.items[0] : undefined;
  const list = isSeq(only) ? only : document.contents;      // the list itself was typed
  const values: unknown[] = [];
  for (const item of list.items) {
    let read: Typed;
    if (kind.tag === "str") {
      if (!isScalar(item) || !item.range) return { problem: QUOTE };
      read = item.type === "PLAIN" ? readTyped(source.slice(item.range[0], item.range[1]), kind) : { value: item.value };
    } else {
      const value = isScalar(item) ? item.value : isSeq(item) || isMap(item) ? item.toJS(document) as unknown : undefined;
      if (value === undefined) return { problem: QUOTE };
      read = finite(value) ? ofKind(value, kind) : { problem: NOT.float };
    }
    if (read.problem) return { problem: list.items.length > 1 ? `value ${values.length + 1} is ${read.problem}` : read.problem };
    values.push(read.value);
  }
  return values.length ? { value: values } : {};
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** `value` as the text it is typed as: a string bare where it reads as itself, else in quotes. */
export function typedText(value: unknown, kind: Kind): string {
  if (value === undefined) return "";
  return typeof value === "string" && same(readTyped(value, kind).value, value) ? value : JSON.stringify(value);
}

/** The values a recipe varies as the text they are typed as: read again, they are the same values. */
export function typedValuesText(values: unknown, kind: Kind): string {
  if (values === undefined) return "";
  if (!Array.isArray(values)) return typedText(values, kind);
  const bare = values.map((value: unknown) =>
    typeof value === "string" && same(readTypedValues(value, kind).value, [value]) ? value : JSON.stringify(value)).join(", ");
  return same(readTypedValues(bare, kind).value ?? [], values) ? bare : JSON.stringify(values);
}

/** A choice as a select names it. */
export const choiceText = (value: unknown): string => scalarOf(value)?.text ?? JSON.stringify(value);
