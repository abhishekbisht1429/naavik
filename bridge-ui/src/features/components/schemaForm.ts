/** A component's configuration as a form: a field per property of its
 * JSON Schema (required ones first), and the values the filled fields
 * give -- numbers and booleans as such, a list or mapping written as YAML,
 * a field left empty not given (its default applies). */

import { parse } from "yaml";

import { type Schema, withoutNull } from "../configs/session";

export type FieldType = "string" | "number" | "integer" | "boolean" | "choice" | "yaml";

export interface SchemaField {
  name: string;
  type: FieldType;
  required: boolean;
  description: string | null;
  /** Its default, as text (null: none). */
  default: string | null;
  choices: string[];
}

function typeOf(schema: Schema): FieldType {
  if (Array.isArray(schema.enum)) return "choice";
  const types = (Array.isArray(schema.type) ? schema.type : [schema.type]).filter((type) => type !== "null");
  const [only] = types;
  if (types.length === 1 && (only === "string" || only === "number" || only === "integer" || only === "boolean")) return only;
  return "yaml";
}

/** The fields of `schema` (an object's JSON Schema), the required ones first. */
export function fieldsOf(schema: Schema | undefined): SchemaField[] {
  const properties = schema?.properties ?? {};
  const required = new Set(schema?.required ?? []);
  return Object.entries(properties)
    .map(([name, written]): SchemaField => {
      // `X | None` is X's field; a $ref, what it names.
      const property = withoutNull(written, schema!) ?? written;
      return {
      name,
      type: typeOf(property),
      required: required.has(name),
      description: property.description ?? written.description ?? null,
      default: written.default === undefined ? null : typeof written.default === "string" ? written.default : JSON.stringify(written.default),
      choices: Array.isArray(property.enum) ? property.enum.map(String) : [],
      };
    })
    .sort((a, b) => Number(b.required) - Number(a.required));
}

/** The values `inputs` (field -> text, or a boolean) give, and why any cannot be read. */
export function valuesOf(fields: SchemaField[], inputs: Record<string, string | boolean>): { values: Record<string, unknown>; problems: string[] } {
  const values: Record<string, unknown> = {};
  const problems: string[] = [];
  for (const field of fields) {
    const input = inputs[field.name];
    if (input === undefined || input === "") {
      if (field.required) problems.push(`${field.name} is required`);
      continue;
    }
    if (field.type === "boolean") values[field.name] = Boolean(input);
    else if (field.type === "number" || field.type === "integer") {
      const number = Number(input);
      if (Number.isNaN(number) || (field.type === "integer" && !Number.isInteger(number))) problems.push(`${field.name} is not ${field.type === "integer" ? "an integer" : "a number"}`);
      else values[field.name] = number;
    } else if (field.type === "yaml") {
      try {
        values[field.name] = parse(String(input));
      } catch (error) {
        problems.push(`${field.name}: ${(error as Error).message}`);
      }
    } else values[field.name] = String(input);
  }
  return { values, problems };
}
