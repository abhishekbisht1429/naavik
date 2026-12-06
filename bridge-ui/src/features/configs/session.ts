/** A session as the editor sees it: the tree the bridge sends (each
 * scalar as its text and tag, with its origin), the overrides an edit
 * makes, and the schema a component's entry has. */

import type { Model } from "../../api/models";

export type ConfigNode = Model<"ConfigView">["session"];
export type Scalar = Model<"ScalarNode">;
/** An override as the edit sends it (the bridge's answers carry every
 * field: `Override-Output`, which is one of these). */
export type Override = Model<"Override-Input">;
export type Problem = Model<"ErrorProblem">;
export type SessionComponent = Model<"SessionComponentView">;
export type Tag = Model<"ScalarValue">["tag"];

/** A place in the session: mapping keys and list positions. */
export type Path = (string | number)[];

export const TAGS: Tag[] = ["str", "int", "float", "bool", "null"];

export function nodeAt(node: ConfigNode | undefined, path: Path): ConfigNode | undefined {
  let current = node;
  for (const segment of path) {
    if (current?.kind === "mapping") current = current.entries.find((entry) => entry.key === segment)?.node;
    else if (current?.kind === "list" && typeof segment === "number") current = current.items[segment];
    else return undefined;
  }
  return current;
}

/** Every scalar under `node`, with its path. */
export function leaves(node: ConfigNode, path: Path = []): { path: Path; scalar: Scalar }[] {
  if (node.kind === "scalar") return [{ path, scalar: node }];
  if (node.kind === "mapping") return node.entries.flatMap((entry) => leaves(entry.node, [...path, entry.key]));
  return node.items.flatMap((item, index) => leaves(item, [...path, index]));
}

/** A key an override's dotted path can name: no dot, bracket or empty key. */
export function addressable(path: Path): boolean {
  return path.every((segment) => typeof segment === "number" || (segment !== "" && !/[.[\]]/.test(segment)));
}

/** A session's effective config contains its settings, even when their value needs fixing. */
export function hasSessionConfig(config: ConfigNode): boolean {
  return nodeAt(config, ["session_config"]) !== undefined;
}

/** The override's path for `path` (`optimizer.kwargs.lr`, a list position
 * as `param_groups.0`). */
export function addressOf(path: Path): string {
  return path.join(".");
}

export function startsWith(path: Path, prefix: Path): boolean {
  return prefix.length <= path.length && prefix.every((segment, index) => path[index] === segment);
}

/** What the outline says of a subtree: changed by the edit, a value from
 * a file other than `base`, a problem in it. */
export interface Marks {
  changed: boolean;
  included: boolean;
  problems: number;
}

export function marksOf(node: ConfigNode, path: Path, base: string, problems: Problem[]): Marks {
  const found = leaves(node, path);
  return {
    changed: found.some((leaf) => leaf.scalar.origin?.kind === "override"),
    included: found.some((leaf) => leaf.scalar.origin?.kind === "base" && leaf.scalar.origin.file !== base),
    problems: problems.filter((problem) => problem.location && startsWith(problem.location.path, path)).length,
  };
}

/** A node as YAML, in flow form (`{a: 1, b: [x, y]}`): what a mapping or
 * list is edited as. A string is quoted as JSON is, which YAML reads. */
export function yamlOf(node: ConfigNode): string {
  if (node.kind === "scalar") return node.tag === "str" ? JSON.stringify(node.text) : node.text;
  if (node.kind === "list") return `[${node.items.map(yamlOf).join(", ")}]`;
  return `{${node.entries.map((entry) => `${JSON.stringify(entry.key)}: ${yamlOf(entry.node)}`).join(", ")}}`;
}

/** The override's change as one line (`3e-4 (float)`, `removed`). */
export function changeText(override: Override): string {
  if (override.remove) return "removed";
  if (override.value) return `${override.value.text} (${override.value.tag})`;
  return override.value_yaml ?? "";
}

/** The edit's overrides with `override` in its path's place: one per
 * path, a new path last (an override is applied in order). */
export function withOverride(overrides: Override[], override: Override): Override[] {
  const index = overrides.findIndex((item) => item.path === override.path);
  if (index < 0) return [...overrides, override];
  return overrides.map((item, at) => (at === index ? override : item));
}

export function withoutOverride(overrides: Override[], path: string): Override[] {
  return overrides.filter((item) => item.path !== path);
}

// -- schemas -----------------------------------------------------------------------------

/** A JSON Schema (2020-12), as the catalog gives a component's config. */
export interface Schema {
  type?: string | string[];
  properties?: Record<string, Schema>;
  items?: Schema;
  enum?: unknown[];
  const?: unknown;
  anyOf?: Schema[];
  oneOf?: Schema[];
  default?: unknown;
  description?: string;
  title?: string;
  $ref?: string;
  $defs?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  "x-naavik-untyped"?: boolean;
}

function resolved(schema: Schema | undefined, root: Schema): Schema | undefined {
  if (!schema?.$ref) return schema;
  const name = schema.$ref.replace(/^#\/\$defs\//, "");
  return resolved(root.$defs?.[name], root);
}

/** The schema a value has, null allowed or not: `X | None` is X's. */
export function withoutNull(schema: Schema | undefined, root: Schema): Schema | undefined {
  const found = resolved(schema, root);
  const options = found?.anyOf ?? found?.oneOf;
  if (!options) return found;
  const kept = options.map((option) => resolved(option, root)).filter((option) => option?.type !== "null");
  return kept.length === 1 ? { ...kept[0], default: found?.default ?? kept[0]?.default, description: found?.description ?? kept[0]?.description } : found;
}

/** The schema of the value at `path` inside an entry whose schema is `root`. */
export function schemaAt(root: Schema | undefined, path: Path): Schema | undefined {
  if (!root) return undefined;
  let current: Schema | undefined = root;
  for (const segment of path) {
    current = withoutNull(current, root);
    if (typeof segment === "number") current = current?.items;
    else current = current?.properties?.[segment] ?? (typeof current?.additionalProperties === "object" ? current.additionalProperties : undefined);
    if (!current) return undefined;
  }
  return withoutNull(current, root);
}

/** The values a schema allows, when it lists them (an enum, a Literal). */
export function choicesOf(schema: Schema | undefined): unknown[] | null {
  if (schema?.enum) return schema.enum;
  const options = schema?.anyOf ?? schema?.oneOf;
  if (options?.every((option) => "const" in option)) return options.map((option) => option.const);
  return null;
}

/** The tag a value of `schema` is written with (null: the schema says no one type). */
export function tagOf(schema: Schema | undefined): Tag | null {
  const type = Array.isArray(schema?.type) ? schema?.type.filter((item) => item !== "null") : [schema?.type];
  if (type?.length !== 1) return null;
  return ({ string: "str", integer: "int", number: "float", boolean: "bool", null: "null" } as Record<string, Tag>)[type[0] ?? ""] ?? null;
}

/** The alternatives for a field, ignoring null. An untyped branch may hold any value. */
export function schemaTypes(schema: Schema | undefined, root: Schema | undefined = schema): Set<string> {
  const types = new Set<string>();
  const seen = new Set<Schema>();
  function add(option: Schema | undefined) {
    if (!option) {
      types.add("unknown");
      return;
    }
    if (seen.has(option)) return;
    seen.add(option);
    if (option.$ref) {
      add(root?.$defs?.[option.$ref.replace(/^#\/\$defs\//, "")]);
    } else if (option.type) {
      for (const type of typeof option.type === "string" ? [option.type] : option.type) {
        if (type !== "null") types.add(type);
      }
    } else {
      const variants = option.anyOf ?? option.oneOf;
      if (variants) variants.forEach(add);
      else {
        const values = option.enum ?? ("const" in option ? [option.const] : []);
        if (values.length === 0) types.add("unknown");
        for (const value of values) {
          if (value !== null) types.add(Array.isArray(value) ? "array" : typeof value);
        }
      }
    }
  }
  add(schema);
  return types;
}

/** A value from a schema (a default, a choice) as a scalar's text and tag. */
export function scalarOf(value: unknown): { text: string; tag: Tag } | null {
  if (value === null) return { text: "null", tag: "null" };
  if (typeof value === "boolean") return { text: String(value), tag: "bool" };
  if (typeof value === "number") return { text: String(value), tag: Number.isInteger(value) ? "int" : "float" };
  if (typeof value === "string") return { text: value, tag: "str" };
  return null;
}

/** Plain values (a component's default config) as the session's nodes, set
 * nowhere yet (no origin). */
export function nodeOf(value: unknown): ConfigNode {
  if (Array.isArray(value)) return { kind: "list", items: value.map(nodeOf) };
  if (typeof value === "object" && value !== null)
    return { kind: "mapping", entries: Object.entries(value).map(([key, item]) => ({ key, node: nodeOf(item) })) };
  const scalar = scalarOf(value) ?? { text: String(value), tag: "str" };
  return { kind: "scalar", ...scalar, origin: null };
}

/** `session` with `node` at `path` (a key path; mappings made on the way). */
export function withNodeAt(session: ConfigNode, path: string[], node: ConfigNode): ConfigNode {
  if (path.length === 0) return node;
  const [key, ...rest] = path as [string, ...string[]];
  const entries = session.kind === "mapping" ? session.entries : [];
  const inside = entries.find((entry) => entry.key === key)?.node ?? { kind: "mapping", entries: [] };
  const replaced = { key, node: withNodeAt(inside, rest, node) };
  return { kind: "mapping", entries: entries.some((entry) => entry.key === key)
    ? entries.map((entry) => (entry.key === key ? replaced : entry)) : [...entries, replaced] };
}

/** The component whose entry holds `path`, and the path inside its entry. */
export function componentAt(components: SessionComponent[], path: Path): { component: SessionComponent; inside: Path } | null {
  const found = components
    .filter((component) => startsWith(path, component.path))
    .sort((a, b) => b.path.length - a.path.length)[0];
  return found ? { component: found, inside: path.slice(found.path.length) } : null;
}

// -- the session as YAML -----------------------------------------------------------------

/** A key written plain: a name YAML reads as that string. */
const PLAIN_KEY = /^[A-Za-z_][A-Za-z0-9_#-]*$/;
/** Plain words YAML reads as other than a string (YAML 1.1's booleans and null). */
const NOT_A_STRING = /^(true|false|yes|no|on|off|y|n|null)$/i;

function keyYaml(key: string): string {
  return PLAIN_KEY.test(key) && !NOT_A_STRING.test(key) ? key : JSON.stringify(key);
}

/** A whole session as block YAML: each scalar as written (`3e-4` stays
 * `3e-4`), every string quoted (so none reads as another type), a list's
 * items each in flow form. What the YAML view shows; the bridge reads it
 * back into overrides. */
export function sessionYaml(node: ConfigNode, indent = ""): string {
  if (node.kind !== "mapping") return `${indent}${yamlOf(node)}\n`;
  if (node.entries.length === 0) return `${indent}{}\n`;
  return node.entries
    .map(({ key, node: value }) => {
      const head = `${indent}${keyYaml(key)}:`;
      if (value.kind === "mapping" && value.entries.length > 0) return `${head}\n${sessionYaml(value, `${indent}  `)}`;
      if (value.kind === "list" && value.items.length > 0) {
        return `${head}\n${value.items.map((item) => `${indent}  - ${yamlOf(item)}\n`).join("")}`;
      }
      return `${head} ${yamlOf(value)}\n`;
    })
    .join("");
}
