/** A session as the editor sees it: the tree the bridge sends (each
 * scalar as its text and tag, with its origin), the overrides an edit
 * makes, and the schema a component's entry has. */

import type { Model } from "../../api/models";

import { parse } from "yaml";

export type ConfigNode = Model<"ConfigView">["session"];
export type Scalar = Model<"ScalarNode">;
/** An override as the edit sends it (the bridge's answers carry every
 * field: `Override-Output`, which is one of these). */
export type Override = Model<"Override-Input">;
export type Problem = Model<"ErrorProblem">;
export type SessionComponent = Model<"SessionComponentView">;
/** The shared files giving each component of a session that has some, by its instance, as the bridge read them. */
export type SharedIn = Model<"ConfigView">["shared"];
export type Tag = Model<"ScalarValue">["tag"];

/** A place in the session: mapping keys and list positions. */
export type Path = (string | number)[];

export const TAGS: Tag[] = ["str", "int", "float", "bool", "null"];

/** What a session file writes where the value is left to whoever launches it (`naavik.session.ask_at_launch`):
 * a mission's recipe gives it by an override or a vary, a launch of the file by itself asks for it. */
export const ASK_AT_LAUNCH = "ask_at_launch";

/** Whether a value written as `text`, read as `tag`, leaves its place to the launch. */
export function isAsked(text: string | undefined, tag: string | undefined): boolean {
  return text === ASK_AT_LAUNCH && tag === "str";
}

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

/** A place an override's path can name: no empty key, none with a bracket, none with both a dot and a `=`
 * (`[a.b=c]` picks a list's item). */
export function addressable(path: Path): boolean {
  return path.every((segment) => typeof segment === "number"
    || (segment !== "" && !/[[\]]/.test(segment) && !(segment.includes(".") && segment.includes("="))));
}

/** A session's effective config contains its settings, even when their value needs fixing. */
export function hasSessionConfig(config: ConfigNode): boolean {
  return nodeAt(config, ["session_config"]) !== undefined;
}

/** The override's path for `path` (`optimizer.kwargs.lr`, a list position
 * as `param_groups.0`, a key with a dot as `layers[block.0]`); `inside` the
 * path of the place it starts from. */
export function addressOf(path: Path, inside = ""): string {
  return path.reduce<string>((text, segment) => {
    const key = String(segment);
    return key.includes(".") ? `${text}[${key}]` : text ? `${text}.${key}` : key;
  }, inside);
}

/** One step of an override's path: a key or list position, or the list item whose key has a value. */
export type Segment = string | Record<string, string>;

/** The steps of an override's path as text, as the bridge reads it: `a.b`, `a[b.c]` (a key with a dot),
 * `a[0]` (a list position), `a[name=x]` (a list's item). */
export function segmentsOf(address: string): Segment[] {
  return [...address.matchAll(/\[([^\]]*)\]|[^.[\]]+/g)].map(([text, inside]) => {
    if (inside === undefined) return text;
    const equals = inside.indexOf("=");
    return equals < 0 ? inside : { [inside.slice(0, equals).trim()]: inside.slice(equals + 1) };
  });
}

/** Whether the override path `inner` is `outer`, or a place inside it. */
export function isWithin(inner: string, outer: string): boolean {
  const [inside, around] = [segmentsOf(inner), segmentsOf(outer)];
  return around.length <= inside.length && around.every((segment, index) => JSON.stringify(segment) === JSON.stringify(inside[index]));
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
 * path, a new path last (an override is applied in order). Those inside
 * its path go: what it writes there is the whole of it. */
export function withOverride(overrides: Override[], override: Override): Override[] {
  const kept = overrides.filter((item) => item.path === override.path || !isWithin(item.path, override.path));
  const index = kept.findIndex((item) => item.path === override.path);
  if (index < 0) return [...kept, override];
  return kept.map((item, at) => (at === index ? override : item));
}

/** `session` as `overrides` make it, applied in order here (a value, YAML, or a removal at an address;
 * a list position as a number): for a draft no file holds yet (a new shared component's values), and
 * for changes inside a collection about to be written whole, which the bridge may not have drawn yet. */
export function withOverrides(session: ConfigNode, overrides: Override[]): ConfigNode {
  return overrides.reduce((at, override) => {
    const path = segmentsOf(override.path).filter((segment) => typeof segment === "string");
    return setAt(at, path, override.remove ? null : writtenBy(override));
  }, session);
}

/** What `override` writes at its path. */
function writtenBy(override: Override): ConfigNode {
  return override.value ? { kind: "scalar", ...override.value, origin: null } : nodeOf(parse(override.value_yaml ?? "null"));
}

/** The places still left to the launch, as override paths, once `overrides` are applied, in order, to a session
 * whose file leaves `written` to it: a value set there or around it gives it, and one that asks leaves it asked. */
export function stillAsked(written: string[], overrides: Override[]): string[] {
  return overrides.reduce((left, override) => {
    const kept = left.filter((place) => !isWithin(place, override.path));
    if (override.remove) return kept;
    let node: ConfigNode;
    try {
      node = writtenBy(override);
    } catch {
      return kept;      // not YAML: the preview says so
    }
    return [...kept, ...leaves(node).filter(({ scalar }) => isAsked(scalar.text, scalar.tag))
      .map(({ path }) => addressOf(path, override.path))];
  }, written);
}

function setAt(node: ConfigNode | undefined, path: string[], value: ConfigNode | null): ConfigNode {
  if (path.length === 0) return value ?? { kind: "scalar", text: "null", tag: "null", origin: null };
  const [segment, ...rest] = path as [string, ...string[]];
  if (node?.kind === "list" && /^\d+$/.test(segment)) {
    const items = [...node.items];
    const at = Number(segment);
    if (rest.length === 0 && value === null) items.splice(at, 1);
    else items[at] = setAt(items[at], rest, value);
    return { kind: "list", items };
  }
  const entries = node?.kind === "mapping" ? node.entries : [];
  const inside = entries.find((entry) => entry.key === segment);
  if (rest.length === 0 && value === null) return { kind: "mapping", entries: entries.filter((entry) => entry.key !== segment) };
  const replaced = { key: segment, node: setAt(inside?.node, rest, value) };
  return { kind: "mapping", entries: inside ? entries.map((entry) => (entry.key === segment ? replaced : entry)) : [...entries, replaced] };
}

/** A node's plain value (what a YAML reader makes of it). */
export function plainOf(node: ConfigNode): unknown {
  if (node.kind === "list") return node.items.map(plainOf);
  if (node.kind === "mapping") return Object.fromEntries(node.entries.map((entry) => [entry.key, plainOf(entry.node)]));
  if (node.tag === "int" || node.tag === "float") return Number(node.text);
  if (node.tag === "bool") return node.text.toLowerCase() === "true";
  if (node.tag === "null") return null;
  return node.text;
}

/** The edit's overrides with `path` back to what the base has: its own, and those inside it, gone. */
export function withoutOverride(overrides: Override[], path: string): Override[] {
  return overrides.filter((item) => !isWithin(item.path, path));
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
  /** Values to suggest (the names of code there is), any other still allowed. */
  examples?: unknown[];
  description?: string;
  /** The key still works, and is on its way out: offered only where it is written, with what to do instead. */
  deprecated?: boolean;
  "x-naavik-deprecation"?: string;
  title?: string;
  $ref?: string;
  $defs?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  "x-naavik-untyped"?: boolean;
  /** A string naming code to import (a dotted path, or a name the component looks up). */
  "x-naavik-code"?: boolean;
  /** A checkpoint field: a path, or a reference to a launch's checkpoint (`features/checkpoints/references.ts`). */
  "x-naavik-checkpoint"?: boolean;
  /** Of a list of mappings: the key whose value names an item. */
  "x-naavik-item-key"?: string;
  /** Of a mapping of a class's constructor arguments: each class's arguments, and the sibling key naming
   * the class. */
  "x-naavik-class-arguments"?: { named_by: string; classes: Record<string, Schema> };
}

function resolved(schema: Schema | undefined, root: Schema): Schema | undefined {
  if (!schema?.$ref) return schema;
  const name = schema.$ref.replace(/^#\/\$defs\//, "");
  return resolved(root.$defs?.[name], root);
}

/** The schema a value has, null allowed or not: `X | None` is X's, with what the field itself says of it. */
export function withoutNull(schema: Schema | undefined, root: Schema): Schema | undefined {
  const found = resolved(schema, root);
  const options = found?.anyOf ?? found?.oneOf;
  if (!options) return found;
  const kept = options.map((option) => resolved(option, root)).filter((option) => option?.type !== "null");
  if (kept.length !== 1) return found;
  const { anyOf: _anyOf, oneOf: _oneOf, ...field } = found!;
  return { ...kept[0], ...field };
}

/** The kinds of JSON value a node can be read as. */
function kindsOf(node: ConfigNode): Set<string> {
  if (node.kind === "list") return new Set(["array"]);
  if (node.kind === "mapping") return new Set(["object"]);
  return new Set(({ str: ["string"], int: ["integer", "number"], float: ["number"], bool: ["boolean"], null: [] } as Record<string, string[]>)[node.tag] ?? []);
}

/** The alternatives of a union of values of different kinds (`str | list[str]`, `bool | {...}`), null
 * left out; none for a single kind (a choice among values of one type stays one field). */
export function alternativesOf(schema: Schema | undefined, root: Schema): Schema[] {
  const options = (schema?.anyOf ?? schema?.oneOf ?? []).map((option) => resolved(option, root))
    .filter((option): option is Schema => option !== undefined && option.type !== "null");
  const kinds = new Set(options.map((option) => [...schemaTypes(option, root)].sort().join("|")));
  return kinds.size > 1 ? options : [];
}

/** Of a union of values of different kinds, the alternative the value `node` has (its description and
 * default the union's); anything else, or no value, as it is. */
export function alternativeFor(schema: Schema | undefined, root: Schema, node: ConfigNode | undefined): Schema | undefined {
  if (!node) return schema;
  const kinds = kindsOf(node);
  const chosen = alternativesOf(schema, root).find((option) => [...schemaTypes(option, root)].some((kind) => kinds.has(kind)));
  return chosen ? { ...chosen, default: schema?.default ?? chosen.default, description: schema?.description ?? chosen.description } : schema;
}

/** Of a mapping of a class's constructor arguments (`x-naavik-class-arguments`), the arguments of the
 * class its sibling names (`within`: the mapping both are in), its own description kept; as it is when
 * no class it knows is named. */
function argumentsOfNamedClass(schema: Schema | undefined, within: ConfigNode | undefined): Schema | undefined {
  const classes = schema?.["x-naavik-class-arguments"];
  if (!classes || within?.kind !== "mapping") return schema;
  const named = within.entries.find((entry) => entry.key === classes.named_by)?.node;
  const chosen = named?.kind === "scalar" ? classes.classes[named.text] : undefined;
  return chosen ? { ...chosen, description: schema?.description ?? chosen.description } : schema;
}

/** The schema of the value at `path` inside an entry whose schema is `root`; given the values on the
 * way (`valueAt(depth)`: the value at the path's first `depth` segments), a union is the alternative
 * the value there has, and a class's arguments those of the class named beside them. */
export function schemaAt(root: Schema | undefined, path: Path, valueAt?: (depth: number) => ConfigNode | undefined): Schema | undefined {
  if (!root) return undefined;
  let current: Schema | undefined = root;
  for (const [depth, segment] of path.entries()) {
    current = alternativeFor(withoutNull(current, root), root, valueAt?.(depth));
    if (typeof segment === "number") current = current?.items;
    else current = argumentsOfNamedClass(current?.properties?.[segment], valueAt?.(depth))
      ?? (typeof current?.additionalProperties === "object" ? current.additionalProperties : undefined);
    if (!current) return undefined;
  }
  return alternativeFor(withoutNull(current, root), root, valueAt?.(path.length));
}

/** The names a schema suggests for a string (its `examples`: code there is), none when it suggests none. */
export function suggestionsOf(schema: Schema | undefined): string[] | undefined {
  const names = schema?.examples?.filter((example): example is string => typeof example === "string");
  return names?.length ? names : undefined;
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
