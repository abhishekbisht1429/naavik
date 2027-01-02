/** The form of the selected part of the session: each value as a widget
 * of its type (from its component's schema, else from how it is written),
 * its base value and default, reset; nested mappings as sections; a list
 * as its items (added, moved, removed); a value of one of several kinds
 * (text or a list, say) switched between them; a value no widget fits, as
 * YAML (a list's too, on asking). */

import {
  ActionIcon,
  Anchor,
  Autocomplete,
  Badge,
  Breadcrumbs,
  Button,
  Collapse,
  Group,
  Input,
  Paper,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
  Tooltip,
} from "@mantine/core";
import { type CSSProperties, type KeyboardEvent, type ReactNode, useId, useState } from "react";
import { IconArrowDown, IconArrowUp } from "@tabler/icons-react";
import { isMap, isSeq, parseDocument } from "yaml";

import { ChooseCheckpoint, ReferenceNote } from "../checkpoints/CheckpointPicker";
import { isCheckpointField } from "../checkpoints/references";
import { type Catalog, importEntryPath, keysAt, servedImportEntry } from "./catalog";

import {
  addressable,
  addressOf,
  alternativesOf,
  choicesOf,
  type ConfigNode,
  componentAt,
  nodeAt,
  nodeOf,
  type Override,
  type Path,
  type Problem,
  type Scalar,
  type Schema,
  scalarOf,
  schemaAt,
  schemaTypes,
  type SessionComponent,
  startsWith,
  type Tag,
  ASK_AT_LAUNCH,
  isAsked,
  TAGS,
  suggestionsOf,
  tagOf,
  takesAnyKey,
  withOverrides,
  yamlOf,
} from "./session";
import { UnusedDeprecated } from "./UnusedDeprecated";
import { DependencyWiring, RoleWiring } from "./Wiring";

export interface FormProps {
  /** The session the edit makes, and the base it started from. */
  session: ConfigNode;
  base: ConfigNode;
  /** The file the edit starts from (a value from another is an include's). */
  baseFile: string;
  components: SessionComponent[];
  /** The repository's components (their schemas, dependencies) and roles. */
  catalog: Catalog;
  problems: Problem[];
  overrides: Override[];
  selected: Path;
  /** Confine this form to an entry, optionally using a schema for that entry. */
  root?: Path;
  rootSchema?: Schema;
  showDependencyWiring?: boolean;
  /** What is drawn is a value given by itself (`OneField`), in no file: nothing to reset it to, to open, or to leave to
   * the launch. */
  standalone?: boolean;
  onSelect: (path: Path) => void;
  onOverride: (override: Override) => void;
  onReset: (address: string) => void;
}

function isComponentEntry(props: FormProps, path: Path): boolean {
  return props.components.some((component) => component.path.join(".") === path.join("."));
}

function schemaRootAndPath(props: FormProps, path: Path): [Schema | undefined, Path] {
  if (props.rootSchema && props.root && startsWith(path, props.root))
    return [props.rootSchema, path.slice(props.root.length)];
  const found = componentAt(props.components, path);
  if (found) return [props.catalog.schemaOf(found.component.component), found.inside];
  if (path[0] === "session_config") return [props.catalog.sessionConfigOf(keysAt(props.session, ["session_config"])), path.slice(1)];
  const entry = importEntryPath(props.session, path);
  const served = entry && servedImportEntry(props.catalog, entry);
  if (served) return [served, path.slice(entry.length)];
  return [undefined, path];
}

/** The schema of the value at `path`: a union of different kinds narrowed to the one the value has
 * (`narrowed: false`, at `path` itself the union, as written). */
function schemaFor(props: FormProps, path: Path, narrowed = true) {
  const [root, inside] = schemaRootAndPath(props, path);
  if (inside.length === 0) return root;
  const prefix = path.slice(0, path.length - inside.length);
  return schemaAt(root, inside, (depth) =>
    depth < inside.length || narrowed ? nodeAt(props.session, [...prefix, ...inside.slice(0, depth)]) : undefined);
}

/** The kinds of value a field may be, when it may be several (`str | list[str]`): none otherwise. */
function alternativesAt(props: FormProps, path: Path): Schema[] {
  const [root] = schemaRootAndPath(props, path);
  return root ? alternativesOf(schemaFor(props, path, false), root) : [];
}

/** Keep named mapping fields, but use the YAML editor when the whole field can be a list or change shape. */
function formatOf(props: FormProps, path: Path, schema = schemaFor(props, path)) {
  const [root] = schemaRootAndPath(props, path);
  const types = schemaTypes(schema, root);
  if (types.size === 1 && types.has("array")) return "list";
  if (types.size === 1 && types.has("object")) return "mapping";
  if (types.has("array") || types.has("object")) return "yaml";
  return null;
}

function collectionIn(text: string) {
  const document = parseDocument(text);
  if (document.errors.length > 0) return null;
  if (isSeq(document.contents)) return "list";
  if (isMap(document.contents)) return "mapping";
  return null;
}

function problemsAt(problems: Problem[], path: Path): Problem[] {
  return problems.filter((problem) => problem.location && problem.location.path.join(".") === path.join("."));
}

function Meta({ props, path, scalar, schema }: { props: FormProps; path: Path; scalar?: Scalar; schema?: Schema }) {
  const base = nodeAt(props.base, path);
  const overridden = props.overrides.find((item) => item.path === addressOf(path));
  const from = scalar?.origin?.kind === "base" && scalar.origin.file !== props.baseFile ? scalar.origin.file : null;
  const defaultText = schema && "default" in schema ? scalarOf(schema.default)?.text ?? JSON.stringify(schema.default) : null;
  return (
    <Group gap={6}>
      {overridden && !props.standalone && (
        <Text size="xs" c="dimmed">
          base: {base ? (base.kind === "scalar" ? base.text : yamlOf(base)) : "not set"}
        </Text>
      )}
      {defaultText !== null && (
        <Text size="xs" c="dimmed">
          default: {defaultText}
        </Text>
      )}
      {from && (
        <Badge size="xs" color="grape" variant="light" tt="none">
          from {from}
        </Badge>
      )}
    </Group>
  );
}

/** What a field means (its schema's `description`), where no input carries it. */
function FieldHelp({ text, id }: { text?: string; id?: string }) {
  return text ? <Text size="xs" c="dimmed" id={id}>{text}</Text> : null;
}

/** A deprecated key that is set, as a field: what to do instead above it, both within an edge that says whose it is. */
function DeprecatedField({ address, text, children }: { address: string; text?: string; children: ReactNode }) {
  return (
    <Stack gap={2} pl={8} role="group" aria-label={`${address} is deprecated`}
      style={{ borderLeft: "3px solid var(--mantine-color-orange-6)" }}>
      <Group gap={6} wrap="nowrap" align="flex-start">
        <Badge size="xs" color="orange" variant="light" tt="none" style={{ flex: "none" }}>deprecated</Badge>
        {text && <Text size="xs">{text}</Text>}
      </Group>
      {children}
    </Stack>
  );
}

/** Leaves the value at `address` to whoever launches the session (`ASK_AT_LAUNCH`). */
export function AskAtLaunch({ address, onAsk }: { address: string; onAsk: () => void }) {
  return (
    <Tooltip label="ask at launch: leave the value to whoever launches it (a mission's override or vary, or the launch box)">
      <ActionIcon variant="subtle" size="sm" color="cyan" aria-label={`ask ${address} at launch`} onClick={onAsk}>
        ?
      </ActionIcon>
    </Tooltip>
  );
}

/** The button that leaves the value at `path` to the launch: none for a value given by itself. */
function Ask({ props, path }: { props: FormProps; path: Path }) {
  const address = addressOf(path);
  if (props.standalone) return null;
  return <AskAtLaunch address={address} onAsk={() => props.onOverride({ path: address, value: { text: ASK_AT_LAUNCH, tag: "str" } })} />;
}

/** Whether a mapping or list at `path` can be left to the launch: a setting of a component, not the component itself
 * nor what the session is made of. */
const isSetting = (props: FormProps, path: Path) =>
  !props.standalone && (componentAt(props.components, path)?.inside.length ?? 0) > 0;

/** Whether the value at `path`, written as `node`, is left to the launch. */
function askedAt(props: FormProps, path: Path, node: ConfigNode | undefined): boolean {
  const written = props.overrides.find((item) => item.path === addressOf(path))?.value ?? (node?.kind === "scalar" ? node : undefined);
  return isAsked(written?.text, written?.tag);
}

/** In the empty field of a value that is left to the launch. */
const GIVE_HERE = "or give it here";

/** Said in the place of a value that is left to the launch. */
function AskedNote({ address }: { address: string }) {
  return (
    <Group gap={6} role="note" aria-label={`${address} is asked at launch`}>
      <Badge size="xs" color="cyan" variant="light" tt="none">asked at launch</Badge>
      <Text size="xs" c="dimmed">no value here: a mission's override or vary gives it, or the launch box asks for it</Text>
    </Group>
  );
}

function Controls({ props, path, askable = false }: {
  props: FormProps; path: Path;
  /** A value not asked yet: it can be left to the launch. */
  askable?: boolean;
}) {
  const address = addressOf(path);
  const overridden = props.overrides.some((item) => item.path === address);
  return (
    <Group gap={2} wrap="nowrap">
      {askable && <Ask props={props} path={path} />}
      {overridden && !props.standalone && (
        <Tooltip label="reset to the base">
          <ActionIcon variant="subtle" size="sm" aria-label={`reset ${address}`} onClick={() => props.onReset(address)}>
            ↺
          </ActionIcon>
        </Tooltip>
      )}
      <Tooltip label="remove it">
        <ActionIcon
          variant="subtle"
          size="sm"
          color="red"
          aria-label={`remove ${address}`}
          onClick={() => props.onOverride({ path: address, remove: true })}
        >
          ×
        </ActionIcon>
      </Tooltip>
    </Group>
  );
}

/** A text field; given `suggestions` (the names of code there is), one that suggests them as one
 * types, picked with the arrow keys and Enter or a click, any other text still taken. `onText` on each
 * change, `onPick` when a suggestion is picked: Enter on a suggestion the arrow keys reached
 * (`aria-activedescendant`) is the pick's, not `onKeyDown`'s. */
export function TextField({ suggestions, onText, onPick, ...field }: {
  "aria-label": string; value: string; description?: ReactNode; placeholder?: string; error?: ReactNode;
  autoFocus?: boolean; style?: CSSProperties; onBlur?: () => void;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  suggestions?: string[]; onText: (text: string) => void; onPick?: (text: string) => void;
}) {
  if (!suggestions) return <TextInput size="xs" ff="monospace" {...field} onChange={(event) => onText(event.currentTarget.value)} />;
  return (
    <Autocomplete size="xs" ff="monospace" {...field} data={suggestions} limit={50} maxDropdownHeight={280}
      onChange={onText} onOptionSubmit={onPick}
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.currentTarget.getAttribute("aria-activedescendant")) return;
        field.onKeyDown?.(event);
      }} />
  );
}

function ScalarField({ props, path, scalar, onYaml, bare = false }: {
  props: FormProps; path: Path; scalar: Scalar; onYaml: () => void;
  /** Without its name and controls (a list's item, a kind already switched to). */
  bare?: boolean;
}) {
  const address = addressOf(path);
  const schema = schemaFor(props, path);
  const override = props.overrides.find((item) => item.path === address);
  const text = override?.value?.text ?? scalar.text;
  const schemaTag = tagOf(schema);
  const tag: Tag = override?.value?.tag ?? (scalar.tag as Tag);
  // Left to the launch: typed over, it is a value of the field's own kind again.
  const asked = isAsked(text, tag);
  // A whole number is one of a field of numbers: what is typed over it need not be whole.
  const whole = schemaTag === "float" && tag === "int";
  const set = (next: string, nextTag: Tag = (asked || whole) && schemaTag ? schemaTag : tag) =>
    props.onOverride({ path: address, value: { text: next, tag: nextTag } });
  const errors = problemsAt(props.problems, path);
  const error = errors.length ? errors.map((problem) => problem.message).join("; ") : undefined;
  const choices = choicesOf(schema) ?? (asked && schemaTag === "bool" ? [true, false] : null);
  const name = String(path[path.length - 1]);
  const help = schema?.description;
  let widget;
  if (choices) {
    const options = choices.map((choice) => scalarOf(choice)).filter((option) => option !== null);
    widget = (
      <Select
        size="xs"
        aria-label={address}
        description={help}
        searchable
        selectFirstOptionOnChange
        data={options.map((option) => option.text)}
        value={asked ? null : text}
        placeholder={asked ? GIVE_HERE : undefined}
        error={error}
        onChange={(value) => {
          const chosen = options.find((option) => option.text === value);
          if (chosen) set(chosen.text, chosen.tag);
        }}
      />
    );
  } else if (tag === "bool" && (schemaTag === "bool" || schemaTag === null)) {
    widget = (
      <Switch
        aria-label={address}
        description={help}
        checked={text.toLowerCase() === "true"}
        error={error}
        onChange={(event) => set(String(event.currentTarget.checked), "bool")}
      />
    );
  } else {
    widget = (
      <Group gap={4} wrap="nowrap" align="flex-start">
        <TextField
          aria-label={address}
          description={help}
          value={asked ? "" : text}
          placeholder={asked ? GIVE_HERE : undefined}
          error={error}
          style={{ flex: 1 }}
          suggestions={tag === "str" ? suggestionsOf(schema) : undefined}
          onText={(next) => set(next)}
        />
        {isCheckpointField(schema) && (
          <ChooseCheckpoint address={address} current={asked ? "" : text} onPick={([picked]) => picked && set(picked, "str")} />
        )}
        {schemaTag ? (
          <Tooltip label="the schema's type: the value is read as it">
            <Badge size="lg" variant="default" tt="none" radius="sm" aria-label={`${address} is read as ${schemaTag}`}>
              {schemaTag}
            </Badge>
          </Tooltip>
        ) : (
          <Select
            size="xs"
            w={80}
            aria-label={`${address} is read as`}
            data={[...TAGS, { value: "yaml", label: "YAML" }]}
            value={tag}
            allowDeselect={false}
            onChange={(value) => {
              if (value === "yaml") onYaml();
              else if (value) set(text, value as Tag);
            }}
          />
        )}
      </Group>
    );
  }
  return (
    <Stack gap={2}>
      {!bare && (
        <Group justify="space-between" wrap="nowrap">
          <Text size="sm" ff="monospace" fw={override ? 700 : 400}>
            {name}
          </Text>
          <Controls props={props} path={path} askable={!asked} />
        </Group>
      )}
      {asked ? (
        <AskedNote address={address} />
      ) : schemaTag && schemaTag !== tag && !whole && !choices && (
        <Text size="xs" c="yellow">
          written as {tag}; the schema says {schemaTag}
        </Text>
      )}
      {widget}
      {isCheckpointField(schema) && !asked && <ReferenceNote text={text} />}
      {!bare && <Meta props={props} path={path} scalar={scalar} schema={schema} />}
    </Stack>
  );
}

function YamlField({ props, path, node, controls = true, list = false, bare = false, onFields }: {
  props: FormProps; path: Path; node: ConfigNode;
  /** Reset and remove it (not for a whole component's entry, edited as YAML). */
  controls?: boolean;
  list?: boolean;
  /** Without its name and controls. */
  bare?: boolean;
  /** Back to its fields (it was asked to be YAML). */
  onFields?: () => void;
}) {
  const address = addressOf(path);
  const override = props.overrides.find((item) => item.path === address);
  const errors = problemsAt(props.problems, path);
  const scalar = override?.value ?? (node.kind === "scalar" ? node : null);
  const recoverable = controls && override?.value_yaml == null && scalar?.tag === "str" ? collectionIn(scalar.text) : null;
  const conversion = list && recoverable !== "list" ? null : recoverable;
  const asked = askedAt(props, path, node);
  const apply = (value_yaml: string) => props.onOverride({ path: address, value_yaml });
  return (
    <Stack gap={2}>
      {!bare && (
        <Group justify="space-between" wrap="nowrap">
          <Text size="sm" ff="monospace" fw={override ? 700 : 400}>
            {String(path[path.length - 1])} <Text span size="xs" c="dimmed">({list ? "YAML list" : "YAML"})</Text>
          </Text>
          <Group gap={2} wrap="nowrap">
            {onFields && <Button size="compact-xs" variant="subtle" aria-label={`Edit ${address} as fields`} onClick={onFields}>Fields</Button>}
            {controls && <Controls props={props} path={path} askable={!asked && isSetting(props, path)} />}
          </Group>
        </Group>
      )}
      {asked && <AskedNote address={address} />}
      <Textarea
        size="xs"
        ff="monospace"
        autosize
        minRows={1}
        aria-label={address}
        description={schemaFor(props, path)?.description}
        value={override?.value_yaml ?? yamlOf(scalar ? { kind: "scalar", ...scalar, origin: null } : node)}
        error={errors.length ? errors.map((problem) => problem.message).join("; ") : undefined}
        onChange={(event) => apply(event.currentTarget.value)}
      />
      {conversion && scalar && (
        <Button size="compact-xs" variant="light" w="fit-content" onClick={() => apply(scalar.text)}>
          Use as {conversion}
        </Button>
      )}
      {bare && onFields && <Button size="compact-xs" variant="subtle" w="fit-content" aria-label={`Edit ${address} as fields`} onClick={onFields}>Fields</Button>}
      {!bare && <Meta props={props} path={path} schema={schemaFor(props, path)} />}
    </Stack>
  );
}

/** What kind of value a field's alternative is, as the switch between them names it. */
function kindOf(option: Schema, root: Schema | undefined): string {
  const types = schemaTypes(option, root);
  if (types.has("array")) return "list";
  if (types.has("object")) return option.properties ? "fields" : "mapping";
  if (choicesOf(option)) return "choice";
  if (types.has("boolean")) return "yes/no";
  if (types.has("integer")) return "whole number";
  if (types.has("number")) return "number";
  return "text";
}

/** The value a field switched to `option` starts as: what it held, where that fits (`a` becomes `[a]`,
 * a list's first item the value), else an empty one of its kind. */
function switchedTo(path: Path, option: Schema, root: Schema | undefined, from: ConfigNode | undefined): Override {
  const address = addressOf(path);
  const kind = kindOf(option, root);
  const first = from?.kind === "list" ? from.items[0] : from;
  const scalar = first?.kind === "scalar" && first.tag !== "null" ? first : undefined;
  if (kind === "list") return { path: address, value_yaml: scalar ? `[${yamlOf(scalar)}]` : "[]" };
  if (kind === "fields" || kind === "mapping") return { path: address, value_yaml: "{}" };
  if (kind === "yes/no") return { path: address, value: { text: "true", tag: "bool" } };
  const choice = kind === "choice" ? scalarOf(choicesOf(option)?.[0]) : null;
  if (choice) return { path: address, value: choice };
  const tag: Tag = kind === "whole number" ? "int" : kind === "number" ? "float" : "str";
  return { path: address, value: { text: scalar?.text ?? (tag === "str" ? "" : "0"), tag } };
}

/** A field that may be one of several kinds of value: a switch between them, and the field of the kind it
 * is (nothing while it is not set). */
function Alternatives({ props, path, node, options, bare = false, unset }: {
  props: FormProps; path: Path; node?: ConfigNode; options: Schema[]; bare?: boolean;
  /** Not set yet: required or not. */
  unset?: { required: boolean };
}) {
  const address = addressOf(path);
  const [root] = schemaRootAndPath(props, path);
  const kinds = options.map((option) => kindOf(option, root));
  const asked = askedAt(props, path, node);
  const set = node !== undefined && !asked && !(node.kind === "scalar" && node.tag === "null");
  const narrowed = set ? schemaFor(props, path) : undefined;
  const current = narrowed && narrowed !== schemaFor(props, path, false) ? kindOf(narrowed, root) : null;
  const override = props.overrides.some((item) => item.path === address);
  return (
    <Stack gap={4} role="group" aria-label={address}>
      <Group justify="space-between" wrap="nowrap">
        <Group gap={6} wrap="nowrap">
          {!bare && <Text size="sm" ff="monospace" fw={override ? 700 : 600}>{String(path[path.length - 1])}</Text>}
          <SegmentedControl size="xs" aria-label={`${address} is`} data={[...new Set(kinds)]} value={current ?? ""}
            onChange={(kind) => props.onOverride(switchedTo(path, options[kinds.indexOf(kind)]!, root, set ? node : undefined))} />
        </Group>
        {!bare && (unset ? <Ask props={props} path={path} /> : <Controls props={props} path={path} askable={!asked && isSetting(props, path)} />)}
      </Group>
      {asked && <AskedNote address={address} />}
      {!bare && <FieldHelp text={schemaFor(props, path, false)?.description} />}
      {set && node && (current !== null
        ? <Field props={props} path={path} node={node} bare switched />
        : <YamlField props={props} path={path} node={node} bare />)}
      {unset?.required && <Input.Error>required</Input.Error>}
    </Stack>
  );
}

/** The list at `path` as the edit has it now: its changes inside folded in (the bridge may not have drawn
 * them yet), to be written whole; `fallback` where it is not a list (not set yet). */
function listNow(props: FormProps, path: Path, fallback: ConfigNode[]): ConfigNode[] {
  const address = addressOf(path);
  const inside = props.overrides.filter((item) => item.path.startsWith(`${address}.`));
  const node = nodeAt(inside.length ? withOverrides(props.session, inside) : props.session, path);
  return node?.kind === "list" ? node.items : fallback;
}

/** A list as its items, each a field of the items' type (a mapping's fields in a card of its own),
 * added, moved and removed here, the list then written whole; or as YAML, on asking. */
function ListField({ props, path, items, bare = false, unset }: {
  props: FormProps; path: Path; items: ConfigNode[]; bare?: boolean;
  /** Not set yet: required or not, and its default (a list not empty is changed from it, whole). */
  unset?: { required: boolean; default?: unknown };
}) {
  const address = addressOf(path);
  const [asYaml, setAsYaml] = useState(false);
  const helpId = useId();
  const schema = schemaFor(props, path);
  const errors = problemsAt(props.problems, path);
  const override = props.overrides.some((item) => item.path === address);
  const write = (next: ConfigNode[]) => props.onOverride({ path: address, value_yaml: yamlOf({ kind: "list", items: next }) });
  const now = () => listNow(props, path, items);
  const defaults = unset && Array.isArray(unset.default) && unset.default.length > 0 ? unset.default : null;
  if (asYaml) {
    return <YamlField props={props} path={path} node={{ kind: "list", items }} list controls={!unset} onFields={() => setAsYaml(false)} />;
  }
  return (
    <Paper withBorder p="xs" role="group" aria-label={address} aria-describedby={!bare && schema?.description ? helpId : undefined}>
      <Stack gap={6}>
        {!bare && (
          <Group justify="space-between" wrap="nowrap">
            <Text size="sm" ff="monospace" fw={override ? 700 : 600}>
              {String(path[path.length - 1])}{" "}
              <Text span size="xs" c="dimmed">list · {items.length} {items.length === 1 ? "item" : "items"}</Text>
            </Text>
            <Group gap={2} wrap="nowrap">
              <Button size="compact-xs" variant="subtle" aria-label={`Edit ${address} as YAML`} onClick={() => setAsYaml(true)}>YAML</Button>
              {unset ? <Ask props={props} path={path} /> : <Controls props={props} path={path} askable={isSetting(props, path)} />}
            </Group>
          </Group>
        )}
        {!bare && <FieldHelp text={schema?.description} id={helpId} />}
        {items.map((item, index) => (
          <ListItem key={index} props={props} path={[...path, index]} node={item} first={index === 0} last={index === items.length - 1}
            onMove={(by) => {
              const all = [...now()];
              const [moved] = all.splice(index, 1);
              all.splice(index + by, 0, moved!);
              write(all);
            }}
            onRemove={() => write(now().filter((_, at) => at !== index))} />
        ))}
        {defaults ? (
          <Group gap="xs">
            <Text size="xs" c="dimmed" ff="monospace">default: {yamlOf(nodeOf(defaults))}</Text>
            <Button size="compact-xs" variant="light" aria-label={`Change ${address}`} onClick={() => write(defaults.map(nodeOf))}>
              Change it
            </Button>
          </Group>
        ) : (
          <ItemAdder props={props} path={path} next={items.length} onAdd={(item) => write([...now(), item])} />
        )}
        {unset?.required && <Input.Error>required</Input.Error>}
        {errors.length > 0 && <Input.Error>{errors.map((problem) => problem.message).join("; ")}</Input.Error>}
        {!bare && !unset && <Meta props={props} path={path} schema={schema} />}
      </Stack>
    </Paper>
  );
}

/** One item of a list: its number (and the key that names it, where the list has one), moved and removed;
 * a mapping as its fields, anything else as the field of its type. */
function ListItem({ props, path, node, first, last, onMove, onRemove }: {
  props: FormProps; path: Path; node: ConfigNode; first: boolean; last: boolean;
  onMove: (by: -1 | 1) => void; onRemove: () => void;
}) {
  const address = addressOf(path);
  const index = Number(path[path.length - 1]);
  const fields = node.kind === "mapping" || (node.kind === "scalar" && node.tag === "null" && formatOf(props, path) === "mapping");
  const itemKey = schemaFor(props, path.slice(0, -1))?.["x-naavik-item-key"];
  const named = itemKey && node.kind === "mapping" ? node.entries.find((entry) => entry.key === itemKey)?.node : undefined;
  const buttons = (
    <Group gap={0} wrap="nowrap">
      <ActionIcon size="sm" variant="subtle" aria-label={`Move ${address} up`} disabled={first} onClick={() => onMove(-1)}>
        <IconArrowUp size={14} />
      </ActionIcon>
      <ActionIcon size="sm" variant="subtle" aria-label={`Move ${address} down`} disabled={last} onClick={() => onMove(1)}>
        <IconArrowDown size={14} />
      </ActionIcon>
      <ActionIcon size="sm" variant="subtle" color="red" aria-label={`Remove ${address}`} onClick={onRemove}>×</ActionIcon>
    </Group>
  );
  if (fields) {
    return (
      <Paper withBorder p={6} role="group" aria-label={address}>
        <Group justify="space-between" wrap="nowrap">
          <Text size="xs" ff="monospace" c="dimmed">{index + 1}{named ? ` · ${yamlOf(named)}` : ""}</Text>
          {buttons}
        </Group>
        <Fields props={props} path={path} node={node.kind === "mapping" ? node : { kind: "mapping", entries: [] }} />
      </Paper>
    );
  }
  return (
    <Group gap={6} wrap="nowrap" align="flex-start" role="group" aria-label={address}>
      <Text size="xs" ff="monospace" c="dimmed" w={18} pt={6}>{index + 1}</Text>
      <div style={{ flex: 1, minWidth: 0 }}><Field props={props} path={path} node={node} bare /></div>
      {buttons}
    </Group>
  );
}

/** A new item for the list at `path` (`next`: the place it takes): a mapping or list added empty, to fill
 * in; a choice picked; a value typed (of the items' type; YAML where they may be several kinds). */
function ItemAdder({ props, path, next, onAdd }: { props: FormProps; path: Path; next: number; onAdd: (item: ConfigNode) => void }) {
  const [text, setText] = useState("");
  const address = addressOf(path);
  const at = [...path, next];
  const schema = schemaFor(props, at);
  const format = formatOf(props, at, schema);
  const tag = tagOf(schema);
  if (format === "mapping" || format === "list") {
    return (
      <Button size="compact-xs" variant="light" w="fit-content" aria-label={`Add an item to ${address}`}
        onClick={() => onAdd(format === "list" ? { kind: "list", items: [] } : { kind: "mapping", entries: [] })}>
        + item
      </Button>
    );
  }
  const choices = choicesOf(schema)?.map((choice) => scalarOf(choice)).filter((option) => option !== null)
    ?? (tag === "bool" ? [{ text: "true", tag: "bool" as Tag }, { text: "false", tag: "bool" as Tag }] : null);
  if (choices) {
    return (
      <Select size="xs" w={220} aria-label={`Add an item to ${address}`} placeholder="+ item" value={null}
        searchable selectFirstOptionOnChange data={choices.map((option) => option.text)}
        onChange={(value) => {
          const chosen = choices.find((option) => option.text === value);
          if (chosen) onAdd({ kind: "scalar", ...chosen, origin: null });
        }} />
    );
  }
  const read = (): ConfigNode | null => {
    if (!text.trim()) return null;
    if (tag) return { kind: "scalar", text, tag, origin: null };
    const document = parseDocument(text);
    return document.errors.length ? null : nodeOf(document.toJS());
  };
  const item = read();
  const add = () => {
    if (!item) return;
    onAdd(item);
    setText("");
  };
  return (
    <Group gap={4} wrap="nowrap" align="flex-start">
      <TextField style={{ flex: 1 }} aria-label={`New item of ${address}`} value={text}
        placeholder={tag ? `a new ${tag} item` : "a new item (YAML: [a, b] is a list, quote text)"}
        error={text.trim() && !item ? "not YAML" : undefined}
        suggestions={tag === "str" ? suggestionsOf(schema) : undefined}
        onText={setText}
        onPick={(picked) => {
          onAdd({ kind: "scalar", text: picked, tag: "str", origin: null });
          setText("");
        }}
        onKeyDown={(event) => event.key === "Enter" && add()} />
      <Button size="compact-xs" mt={4} aria-label={`Add to ${address}`} disabled={!item} onClick={add}>Add</Button>
    </Group>
  );
}

interface FieldProps {
  props: FormProps; path: Path; node: ConfigNode;
  /** Without its name and controls (a list's item, a kind already switched to). */
  bare?: boolean;
  /** Its kind chosen already: no switch between the kinds it may be. */
  switched?: boolean;
}

/** A field that is set, as the kind of value it is (`FieldOfKind`), and said to be deprecated where its key is. */
function Field(field: FieldProps) {
  const schema = field.bare ? undefined : schemaFor(field.props, field.path, false);
  if (!schema?.deprecated) return <FieldOfKind {...field} />;
  return (
    <DeprecatedField address={addressOf(field.path)} text={schema["x-naavik-deprecation"]}>
      <FieldOfKind {...field} />
    </DeprecatedField>
  );
}

function FieldOfKind({ props, path, node, bare = false, switched = false }: FieldProps) {
  const [yamlAt, setYamlAt] = useState<string | null>(null);
  if (!addressable(path)) {
    return (
      <Text size="xs" c="dimmed">
        {path.join(" › ")}: a key with a bracket cannot be edited here (edit the file)
      </Text>
    );
  }
  const schema = schemaFor(props, path);
  const format = formatOf(props, path, schema);
  const address = addressOf(path);
  const override = props.overrides.find((item) => item.path === address);
  const options = switched || yamlAt === address ? [] : alternativesAt(props, path);
  if (options.length > 1) return <Alternatives props={props} path={path} node={node} options={options} bare={bare} />;
  const empty = node.kind === "scalar" && node.tag === "null";
  if ((format === "mapping" || format === "list") && yamlAt !== address && askedAt(props, path, node)) {
    return (
      <Stack gap={4} role="group" aria-label={address}>
        {!bare && (
          <Group justify="space-between" wrap="nowrap">
            <Text size="sm" ff="monospace" fw={600}>{String(path[path.length - 1])}</Text>
            <Controls props={props} path={path} />
          </Group>
        )}
        <FieldHelp text={schema?.description} />
        <AskedNote address={address} />
        <Button size="compact-xs" variant="light" w="fit-content" aria-label={`Give ${address} here`}
          onClick={() => props.onOverride({ path: address, value_yaml: format === "list" ? "[]" : "{}" })}>
          {format === "list" ? "Give its items here" : "Give its settings here"}
        </Button>
      </Stack>
    );
  }
  if (yamlAt !== address && (node.kind === "list" || (format === "list" && empty))) {
    return <ListField props={props} path={path} items={node.kind === "list" ? node.items : []} bare={bare} />;
  }
  if (format === "list" || format === "yaml" || yamlAt === address ||
      (format !== "mapping" && override?.value_yaml != null && node.kind === "scalar")) {
    return <YamlField props={props} path={path} node={node} list={format === "list"} bare={bare}
      onFields={yamlAt === address ? () => setYamlAt(null) : undefined} />;
  }
  if (node.kind !== "mapping" && format === "mapping") {
    const empty = node.kind === "scalar" && node.tag === "null";
    const mappingText = node.kind === "scalar" && node.tag === "str" && collectionIn(node.text) === "mapping" ? node.text : null;
    return (
      <Paper withBorder p="xs">
        <Stack gap={4}>
          <Text size="sm" ff="monospace" fw={600}>{String(path[path.length - 1])}</Text>
          <FieldHelp text={schema?.description} />
          <Text size="xs" c="dimmed">
            {empty ? "No settings added yet." : `This value is ${yamlOf(node)}; its settings need named fields.`}
          </Text>
          <Group gap="xs">
            {mappingText && <Button size="compact-xs" variant="light"
              onClick={() => props.onOverride({ path: address, value_yaml: mappingText })}>Use as mapping</Button>}
            <Button size="compact-xs" onClick={() => props.onOverride({ path: address, value_yaml: "{}" })}>
              {empty ? "Add fields" : "Replace with fields"}
            </Button>
            {!empty && <Text size="xs" c="dimmed">Replaces the current value with an empty mapping.</Text>}
          </Group>
        </Stack>
      </Paper>
    );
  }
  if (node.kind === "scalar") return <ScalarField props={props} path={path} scalar={node} bare={bare} onYaml={() => setYamlAt(address)} />;
  if (node.kind === "list") return <YamlField props={props} path={path} node={node} bare={bare} />;
  return bare ? <Fields props={props} path={path} node={node} /> : (
    <Section props={props} path={path} node={node}
      onYaml={props.standalone || isSetting(props, path) ? () => setYamlAt(address) : undefined} />
  );
}

/** A field the schema has and `node` does not set, shown as a field: its
 * default greyed out (the value it gets as it is), or marked required.
 * What is typed is set once done (Enter, or leaving it): set, it is a field
 * like any other. */
function UnsetField({ props, path, field, required, focus = false }: {
  props: FormProps; path: Path; field: Schema; required: boolean;
  /** Just asked for (its `+`): the cursor in it. */
  focus?: boolean;
}) {
  const [text, setText] = useState("");
  const errorId = useId();
  const address = addressOf(path);
  const name = String(path[path.length - 1]);
  const resolvedField = schemaFor(props, path) ?? field;
  const tag = tagOf(resolvedField);
  const format = formatOf(props, path, resolvedField);
  const structured = format !== null || "properties" in field || (field.default !== undefined && scalarOf(field.default) === null);
  const shown = field.default === undefined ? (format === "list" ? "[]" : "") : scalarOf(field.default)?.text ?? JSON.stringify(field.default);
  const error = required ? "required" : undefined;
  const help = resolvedField.description ?? field.description;
  const options = alternativesAt(props, path);
  const label = (
    <Group gap={6}>
      <Text size="xs" ff="monospace" fw={600}>{name}{format === "yaml" ? " (YAML)" : ""}</Text>
      {field.default !== undefined && <Text size="xs" c="dimmed">default</Text>}
      <Ask props={props} path={path} />
    </Group>
  );
  if (options.length > 1) return <Alternatives props={props} path={path} options={options} unset={{ required }} />;
  if (format === "list") return <ListField props={props} path={path} items={[]} unset={{ required, default: field.default }} />;
  const setScalar = (value: string, valueTag: Tag) => props.onOverride({ path: address, value: { text: value, tag: valueTag } });
  if (format === "mapping") return (
    <Stack gap={2}>
      {label}
      <Button size="compact-xs" variant="light" aria-label={`Add fields for ${address}`}
        aria-describedby={error ? errorId : undefined} color={error ? "red" : undefined}
        onClick={() => props.onOverride({ path: address, value_yaml: "{}" })}>
        Add fields
      </Button>
      {error && <Input.Error id={errorId}>{error}</Input.Error>}
      <FieldHelp text={help} />
    </Stack>
  );
  const choices = structured ? null : choicesOf(field)?.map((choice) => scalarOf(choice)).filter((option) => option !== null)
    ?? (tag === "bool" ? [{ text: "true", tag: "bool" as Tag }, { text: "false", tag: "bool" as Tag }] : null);
  if (choices) {
    return (
      <Stack gap={2}>
        {label}
        <Select size="xs" aria-label={address} description={help} data={choices.map((option) => option.text)} value={null}
          searchable selectFirstOptionOnChange
          placeholder={shown} error={error} autoFocus={focus}
          onChange={(value) => {
            const chosen = choices.find((option) => option.text === value);
            if (chosen) setScalar(chosen.text, chosen.tag as Tag);
          }} />
      </Stack>
    );
  }
  const done = () => {
    if (!text.trim()) return;
    if (structured || tag === null) props.onOverride({ path: address, value_yaml: text });
    else setScalar(text, tag);
  };
  const keys = { onBlur: done, onKeyDown: (event: { key: string }) => event.key === "Enter" && !structured && done() };
  return (
    <Stack gap={2}>
      {label}
      {structured ? (
        <Textarea size="xs" ff="monospace" autosize minRows={1} aria-label={address} description={help} value={text}
          placeholder={shown} error={error}
          autoFocus={focus}
          onChange={(event) => setText(event.currentTarget.value)} {...keys} />
      ) : (
        <Group gap={4} wrap="nowrap" align="flex-start">
          <TextField aria-label={address} description={help} value={text} placeholder={shown} error={error}
            autoFocus={focus} suggestions={tag === null || tag === "str" ? suggestionsOf(resolvedField) : undefined}
            style={{ flex: 1 }} onText={setText} onPick={(picked) => setScalar(picked, "str")} {...keys} />
          {isCheckpointField(resolvedField) && (
            <ChooseCheckpoint address={address} current={text} onPick={([picked]) => picked && setScalar(picked, "str")} />
          )}
        </Group>
      )}
      {isCheckpointField(resolvedField) && <ReferenceNote text={text} />}
    </Stack>
  );
}

/** The schema's fields not set in `node`: the required ones and those with a
 * default as fields (`UnsetField`); the other optional ones offered to add. A
 * deprecated one is left out: nobody should start to write it (`UnusedDeprecated` tells of it). */
function Unset({ props, path, node }: { props: FormProps; path: Path; node: ConfigNode }) {
  const schema = schemaFor(props, path);
  const keys = node.kind === "mapping" ? new Set(node.entries.map((entry) => entry.key)) : new Set<string>();
  const missing = Object.entries(schema?.properties ?? {}).filter(([key, field]) => !keys.has(key) && !field.deprecated);
  const required = new Set(schema?.required ?? []);
  const shown = missing.filter(([key, field]) => required.has(key) || field.default !== undefined)
    .sort(([a], [b]) => Number(required.has(b)) - Number(required.has(a)));
  // An optional one with no default asked for: an empty field, nothing written until typed.
  const [asked, setAsked] = useState<string[]>([]);
  const offered = missing.filter(([key, field]) => !required.has(key) && field.default === undefined && !asked.includes(key));
  const opened = missing.filter(([key]) => asked.includes(key));
  if (missing.length === 0) return null;
  return (
    <Stack gap="sm">
      {shown.map(([key, field]) => (
        <UnsetField key={key} props={props} path={[...path, key]} field={field} required={required.has(key)} />
      ))}
      {opened.map(([key, field]) => (
        <UnsetField key={key} props={props} path={[...path, key]} field={field} required={false} focus />
      ))}
      {offered.length > 0 && (
        <Stack gap={4}>
          <Text size="xs" c="dimmed">
            not set (no default):
          </Text>
          <Group gap={6}>
            {offered.map(([key, field]) => {
              const target = [...path, key];
              const add = (
                <Button
                  key={key}
                  size="compact-xs"
                  variant="default"
                  ff="monospace"
                  aria-description={field.description}
                  onClick={() =>
                    "properties" in field
                      ? props.onOverride({ path: addressOf(target), value_yaml: "{}" })
                      : setAsked((keys) => [...keys, key])
                  }
                >
                  + {key}
                </Button>
              );
              return field.description
                ? <Tooltip key={key} label={field.description} multiline w={280} openDelay={150}>{add}</Tooltip>
                : add;
            })}
          </Group>
        </Stack>
      )}
    </Stack>
  );
}

/** Add a named entry to an open mapping, such as optimizer.kwargs. */
function AdditionalField({ props, path, node }: { props: FormProps; path: Path; node: ConfigNode & { kind: "mapping" } }) {
  const schema = schemaFor(props, path);
  // A setting nothing is known of may have any key; what is no setting (the session's own parts) takes none here.
  const open = schema ? takesAnyKey(schema) : props.standalone || isSetting(props, path);
  return open ? <AdditionalFieldControls props={props} path={path} node={node} schema={schema ?? {}} /> : null;
}

function AdditionalFieldControls({ props, path, node, schema }: {
  props: FormProps; path: Path; node: ConfigNode & { kind: "mapping" }; schema: Schema;
}) {
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [mode, setMode] = useState<"yaml" | Tag>("yaml");
  const key = name.trim();
  const target = [...path, key];
  const additional = typeof schema.additionalProperties === "object" ? schemaFor(props, target) : undefined;
  const fixed = tagOf(additional);
  const format = additional ? formatOf(props, target, additional) : null;
  const canChoose = !fixed && format !== "list" && format !== "mapping";
  const valid = key.length > 0 && addressable(target) && !node.entries.some((entry) => entry.key === key) && value.trim().length > 0;
  const add = () => {
    if (!valid) return;
    props.onOverride(fixed || (canChoose && mode !== "yaml")
      ? { path: addressOf(target), value: { text: value, tag: fixed ?? mode as Tag } }
      : { path: addressOf(target), value_yaml: value });
    setName("");
    setValue("");
  };
  return (
    <Stack gap={4} aria-label={`Add key to ${addressOf(path)}`}>
      <Text size="xs" fw={600}>Add a key</Text>
      <Group gap={4} align="flex-end" wrap="nowrap">
        <TextInput size="xs" label="Key" aria-label={`New key in ${addressOf(path)}`} value={name}
          onChange={(event) => setName(event.currentTarget.value)} style={{ flex: 1 }} />
        <TextInput size="xs" label="Value" aria-label={`Value for new key in ${addressOf(path)}`} value={value}
          placeholder={format === "list" ? "[]" : format === "mapping" ? "{}" : fixed ? undefined : '0.001 or "text"'}
          onChange={(event) => setValue(event.currentTarget.value)} onKeyDown={(event) => event.key === "Enter" && add()}
          style={{ flex: 1 }} />
        {canChoose && <Select size="xs" w={92} label="Type" aria-label={`Type for new key in ${addressOf(path)}`}
          data={["yaml", ...TAGS]} value={mode} allowDeselect={false}
          onChange={(next) => next && setMode(next as "yaml" | Tag)} />}
        <Button size="compact-xs" onClick={add} disabled={!valid}>Add</Button>
      </Group>
      {!fixed && <Text size="xs" c="dimmed">YAML reads numbers and booleans automatically; quote text.</Text>}
      {key && !addressable(target) && <Text size="xs" c="red">Keys with brackets need the YAML editor.</Text>}
      {key && node.entries.some((entry) => entry.key === key) && <Text size="xs" c="red">This key exists already.</Text>}
    </Stack>
  );
}

function Section({ props, path, node, onYaml }: {
  props: FormProps; path: Path; node: ConfigNode & { kind: "mapping" };
  /** Edit it as YAML instead. */
  onYaml?: () => void;
}) {
  const [open, setOpen] = useState(true);
  return (
    <Paper withBorder p="xs">
      <Group justify="space-between" wrap="nowrap">
        <Anchor component="button" size="sm" ff="monospace" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "▾" : "▸"} {String(path[path.length - 1])}
        </Anchor>
        <Group gap={2} wrap="nowrap">
          {onYaml && <Button size="compact-xs" variant="subtle" aria-label={`Edit ${addressOf(path)} as YAML`} onClick={onYaml}>YAML</Button>}
          {!props.standalone && (
            <Anchor component="button" size="xs" onClick={() => props.onSelect(path)}>
              open
            </Anchor>
          )}
          <Controls props={props} path={path} askable={isSetting(props, path)} />
        </Group>
      </Group>
      <FieldHelp text={schemaFor(props, path)?.description} />
      <Collapse expanded={open}>
        <Fields props={props} path={path} node={node} />
      </Collapse>
    </Paper>
  );
}

function Fields({ props, path, node }: { props: FormProps; path: Path; node: ConfigNode & { kind: "mapping" } }) {
  const schema = schemaFor(props, path);
  const closed = schema?.additionalProperties === false && Object.keys(schema.properties ?? {}).length === 0;
  const variants = schema?.variants?.filter((keys) => keys.length > 0) ?? [];
  return (
    <Stack gap="sm" mt="xs">
      {closed && node.entries.length === 0 && <Text size="xs" c="dimmed">It takes no settings.</Text>}
      {variants.length > 1 && (
        <Text size="xs" c="dimmed" role="note">
          It takes one of these sets of settings: {variants.map((keys) => keys.join(", ")).join("; or ")}. Once what is given fits only one, only its settings are offered.
        </Text>
      )}
      {node.entries.map((entry) => (
        <Field key={entry.key} props={props} path={[...path, entry.key]} node={entry.node} />
      ))}
      <Unset props={props} path={path} node={node} />
      <AdditionalField props={props} path={path} node={node} />
    </Stack>
  );
}

/** A component that declares no fields (no `config_schema`): it gets its
 * mapping as written, so any key can be added, or the whole entry edited as YAML. */
function Untyped({ asYaml, onAsYaml }: { asYaml: boolean; onAsYaml: (on: boolean) => void }) {
  return (
    <Paper withBorder p="xs" aria-label="No declared fields">
      <Stack gap={6}>
        <Text size="xs" c="dimmed">
          This component declares no fields (no config_schema): it is handed its settings as written, so the editor
          cannot know which keys it needs, their types, defaults or what they mean.
        </Text>
        <Switch size="xs" label="Edit as YAML" checked={asYaml} onChange={(event) => onAsYaml(event.currentTarget.checked)} />
      </Stack>
    </Paper>
  );
}

/** The one field at `props.selected`, set or not, without the entry it is in: a value given by itself (`standalone`). */
export function OneField(props: FormProps) {
  const node = nodeAt(props.session, props.selected);
  return node ? <Field props={props} path={props.selected} node={node} />
    : <UnsetField props={props} path={props.selected} field={schemaFor(props, props.selected) ?? {}} required />;
}

export function Form(props: FormProps) {
  const path = props.selected;
  const node = nodeAt(props.session, path);
  const format = formatOf(props, path);
  const root = props.root ?? [];
  const crumbs = root.length ? [
    <Anchor key="root" component="button" size="sm" ff="monospace" onClick={() => props.onSelect(root)}>
      {addressOf(root)}
    </Anchor>,
  ] : [
    <Anchor key="session" component="button" size="sm" onClick={() => props.onSelect([])}>
      session
    </Anchor>,
  ];
  for (const [index, segment] of path.slice(root.length).entries()) {
    crumbs.push(
      <Anchor key={index} component="button" size="sm" ff="monospace"
        onClick={() => props.onSelect(path.slice(0, root.length + index + 1))}>
        {String(segment)}
      </Anchor>,
    );
  }
  const entry = props.components.find((component) => component.path.join(".") === path.join("."));
  const untyped = entry !== undefined && schemaFor(props, path)?.["x-naavik-untyped"] === true;
  // The whole entry edited as YAML (a component with no declared fields), by its address.
  const [yamlAt, setYamlAt] = useState<string | null>(null);
  const asYaml = untyped && node !== undefined && yamlAt === addressOf(path);
  const fields = node?.kind === "mapping" && format !== "yaml" && format !== "list" ? node
    // An entry written empty (`optimizer:`): its fields are set under it.
    : node?.kind === "scalar" && node.tag === "null" && isComponentEntry(props, path) ? { kind: "mapping" as const, entries: [] }
      : undefined;
  return (
    <Stack aria-label="Form">
      <Breadcrumbs separator="›">{crumbs}</Breadcrumbs>
      {path.length === 0 && <RoleWiring props={props} />}
      {entry && props.showDependencyWiring !== false && <DependencyWiring props={props} entry={entry} />}
      {untyped && (
        <Untyped asYaml={asYaml} onAsYaml={(on) => setYamlAt(on ? addressOf(path) : null)} />
      )}
      {asYaml ? (
        <YamlField props={props} path={path} node={node!} controls={false} />
      ) : node === undefined ? (
        <Text size="sm" c="dimmed">
          {path.join(".")} is not in the session (removed by the edit?)
        </Text>
      ) : fields ? (
        <>
          <Fields props={props} path={path} node={fields} />
          <UnusedDeprecated schema={schemaFor(props, path)} set={(key) => fields.entries.some((item) => item.key === key)} />
        </>
      ) : (
        <Field props={props} path={path} node={node} />
      )}
      {props.problems
        .filter((problem) => problem.location && startsWith(problem.location.path, path) && problem.location.path.length > path.length && !nodeAt(props.session, problem.location.path))
        .map((problem, index) => (
          <Text key={index} size="xs" c="red">
            {problem.location?.path.join(".")}: {problem.message}
          </Text>
        ))}
    </Stack>
  );
}
