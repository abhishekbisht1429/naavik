/** The form of the selected part of the session: each value as a widget
 * of its type (from its component's schema, else from how it is written),
 * its base value and default, reset; nested mappings as sections; a list,
 * or a value no widget fits, as YAML. */

import {
  ActionIcon,
  Anchor,
  Badge,
  Breadcrumbs,
  Button,
  Collapse,
  Group,
  Paper,
  Select,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
  Tooltip,
} from "@mantine/core";
import { useState } from "react";

import type { Catalog } from "./catalog";

import {
  addressable,
  addressOf,
  choicesOf,
  type ConfigNode,
  componentAt,
  nodeAt,
  type Override,
  type Path,
  type Problem,
  type Scalar,
  type Schema,
  scalarOf,
  schemaAt,
  type SessionComponent,
  startsWith,
  type Tag,
  TAGS,
  tagOf,
  yamlOf,
} from "./session";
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
  onSelect: (path: Path) => void;
  onOverride: (override: Override) => void;
  onReset: (address: string) => void;
}

function isComponentEntry(props: FormProps, path: Path): boolean {
  return props.components.some((component) => component.path.join(".") === path.join("."));
}

function schemaFor(props: FormProps, path: Path) {
  const found = componentAt(props.components, path);
  if (!found) return path[0] === "session_config" ? schemaAt(props.catalog.sessionConfig, path.slice(1)) : undefined;
  const root = props.catalog.schemaOf(found.component.component);
  return found.inside.length === 0 ? root : schemaAt(root, found.inside);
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
      {overridden && (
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
function FieldHelp({ text }: { text?: string }) {
  return text ? <Text size="xs" c="dimmed">{text}</Text> : null;
}

function Controls({ props, path }: { props: FormProps; path: Path }) {
  const address = addressOf(path);
  const overridden = props.overrides.some((item) => item.path === address);
  return (
    <Group gap={2} wrap="nowrap">
      {overridden && (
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

function ScalarField({ props, path, scalar }: { props: FormProps; path: Path; scalar: Scalar }) {
  const address = addressOf(path);
  const schema = schemaFor(props, path);
  const override = props.overrides.find((item) => item.path === address);
  const text = override?.value?.text ?? scalar.text;
  const schemaTag = tagOf(schema);
  const tag: Tag = override?.value?.tag ?? (scalar.tag as Tag);
  const set = (next: string, nextTag: Tag = tag) => props.onOverride({ path: address, value: { text: next, tag: nextTag } });
  const errors = problemsAt(props.problems, path);
  const error = errors.length ? errors.map((problem) => problem.message).join("; ") : undefined;
  const choices = choicesOf(schema);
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
        data={options.map((option) => option.text)}
        value={text}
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
        <TextInput
          size="xs"
          ff="monospace"
          aria-label={address}
          description={help}
          value={text}
          error={error}
          style={{ flex: 1 }}
          onChange={(event) => set(event.currentTarget.value)}
        />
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
            data={TAGS}
            value={tag}
            allowDeselect={false}
            onChange={(value) => value && set(text, value as Tag)}
          />
        )}
      </Group>
    );
  }
  return (
    <Stack gap={2}>
      <Group justify="space-between" wrap="nowrap">
        <Text size="sm" ff="monospace" fw={override ? 700 : 400}>
          {name}
        </Text>
        <Controls props={props} path={path} />
      </Group>
      {schemaTag && schemaTag !== tag && !choices && (
        <Text size="xs" c="yellow">
          written as {tag}; the schema says {schemaTag}
        </Text>
      )}
      {widget}
      <Meta props={props} path={path} scalar={scalar} schema={schema} />
    </Stack>
  );
}

function YamlField({ props, path, node, controls = true }: {
  props: FormProps; path: Path; node: ConfigNode;
  /** Reset and remove it (not for a whole component's entry, edited as YAML). */
  controls?: boolean;
}) {
  const address = addressOf(path);
  const override = props.overrides.find((item) => item.path === address);
  const errors = problemsAt(props.problems, path);
  return (
    <Stack gap={2}>
      <Group justify="space-between" wrap="nowrap">
        <Text size="sm" ff="monospace" fw={override ? 700 : 400}>
          {String(path[path.length - 1])} <Text span size="xs" c="dimmed">(YAML)</Text>
        </Text>
        {controls && <Controls props={props} path={path} />}
      </Group>
      <Textarea
        size="xs"
        ff="monospace"
        autosize
        minRows={1}
        aria-label={address}
        description={schemaFor(props, path)?.description}
        value={override?.value_yaml ?? yamlOf(node)}
        error={errors.length ? errors.map((problem) => problem.message).join("; ") : undefined}
        onChange={(event) => props.onOverride({ path: address, value_yaml: event.currentTarget.value })}
      />
      <Meta props={props} path={path} schema={schemaFor(props, path)} />
    </Stack>
  );
}

function Field({ props, path, node }: { props: FormProps; path: Path; node: ConfigNode }) {
  if (!addressable(path)) {
    return (
      <Text size="xs" c="dimmed">
        {path.join(" › ")}: a key with a dot or bracket cannot be edited here (edit the file)
      </Text>
    );
  }
  const schema = schemaFor(props, path);
  if (node.kind === "scalar" && schema?.type === "object") {
    const address = addressOf(path);
    const empty = node.tag === "null";
    return (
      <Paper withBorder p="xs">
        <Stack gap={4}>
          <Text size="sm" ff="monospace" fw={600}>{String(path[path.length - 1])}</Text>
          <FieldHelp text={schema.description} />
          <Text size="xs" c="dimmed">
            {empty ? "No settings added yet." : `This value is ${yamlOf(node)}; its settings need named fields.`}
          </Text>
          <Group gap="xs">
            <Button size="compact-xs" onClick={() => props.onOverride({ path: address, value_yaml: "{}" })}>
              {empty ? "Add fields" : "Replace with fields"}
            </Button>
            {!empty && <Text size="xs" c="dimmed">Replaces the current value with an empty mapping.</Text>}
          </Group>
        </Stack>
      </Paper>
    );
  }
  if (node.kind === "scalar") return <ScalarField props={props} path={path} scalar={node} />;
  if (node.kind === "list") return <YamlField props={props} path={path} node={node} />;
  return <Section props={props} path={path} node={node} />;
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
  const address = addressOf(path);
  const name = String(path[path.length - 1]);
  const resolvedField = schemaFor(props, path) ?? field;
  const tag = tagOf(resolvedField);
  const object = resolvedField.type === "object";
  const structured = "properties" in field || (field.default !== undefined && scalarOf(field.default) === null);
  const shown = field.default === undefined ? "" : scalarOf(field.default)?.text ?? JSON.stringify(field.default);
  const error = required ? "required" : undefined;
  const help = resolvedField.description ?? field.description;
  const label = (
    <Group gap={6}>
      <Text size="xs" ff="monospace" fw={600}>{name}</Text>
      {field.default !== undefined && <Text size="xs" c="dimmed">default</Text>}
    </Group>
  );
  const setScalar = (value: string, valueTag: Tag) => props.onOverride({ path: address, value: { text: value, tag: valueTag } });
  if (object) return (
    <Stack gap={2}>
      {label}
      <Button size="compact-xs" variant="light" aria-label={`Add fields for ${address}`}
        onClick={() => props.onOverride({ path: address, value_yaml: "{}" })}>
        Add fields
      </Button>
      <FieldHelp text={help} />
    </Stack>
  );
  const choices = choicesOf(field)?.map((choice) => scalarOf(choice)).filter((option) => option !== null)
    ?? (tag === "bool" ? [{ text: "true", tag: "bool" as Tag }, { text: "false", tag: "bool" as Tag }] : null);
  if (choices) {
    return (
      <Stack gap={2}>
        {label}
        <Select size="xs" aria-label={address} description={help} data={choices.map((option) => option.text)} value={null}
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
        <TextInput size="xs" ff="monospace" aria-label={address} description={help} value={text}
          placeholder={shown} error={error}
          autoFocus={focus}
          onChange={(event) => setText(event.currentTarget.value)} {...keys} />
      )}
    </Stack>
  );
}

/** The schema's fields not set in `node`: the required ones and those with a
 * default as fields (`UnsetField`); the other optional ones offered to add. */
function Unset({ props, path, node }: { props: FormProps; path: Path; node: ConfigNode }) {
  const schema = schemaFor(props, path);
  const keys = node.kind === "mapping" ? new Set(node.entries.map((entry) => entry.key)) : new Set<string>();
  const missing = Object.entries(schema?.properties ?? {}).filter(([key]) => !keys.has(key));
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
  if (!schema?.additionalProperties && !schema?.["x-naavik-untyped"]) return null;
  return <AdditionalFieldControls props={props} path={path} node={node} schema={schema} />;
}

function AdditionalFieldControls({ props, path, node, schema }: {
  props: FormProps; path: Path; node: ConfigNode & { kind: "mapping" }; schema: Schema;
}) {
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [mode, setMode] = useState<"yaml" | Tag>("yaml");
  const fixed = typeof schema.additionalProperties === "object" ? tagOf(schema.additionalProperties) : null;
  const key = name.trim();
  const target = [...path, key];
  const valid = key.length > 0 && addressable(target) && !node.entries.some((entry) => entry.key === key) && value.trim().length > 0;
  const add = () => {
    if (!valid) return;
    props.onOverride(fixed || mode !== "yaml"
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
          placeholder={fixed ? undefined : '0.001 or "text"'}
          onChange={(event) => setValue(event.currentTarget.value)} onKeyDown={(event) => event.key === "Enter" && add()}
          style={{ flex: 1 }} />
        {!fixed && <Select size="xs" w={92} label="Type" aria-label={`Type for new key in ${addressOf(path)}`}
          data={["yaml", ...TAGS]} value={mode} allowDeselect={false}
          onChange={(next) => next && setMode(next as "yaml" | Tag)} />}
        <Button size="compact-xs" onClick={add} disabled={!valid}>Add</Button>
      </Group>
      {!fixed && <Text size="xs" c="dimmed">YAML reads numbers and booleans automatically; quote text.</Text>}
      {key && !addressable(target) && <Text size="xs" c="red">Keys with dots or brackets need the YAML editor.</Text>}
      {key && node.entries.some((entry) => entry.key === key) && <Text size="xs" c="red">This key exists already.</Text>}
    </Stack>
  );
}

function Section({ props, path, node }: { props: FormProps; path: Path; node: ConfigNode & { kind: "mapping" } }) {
  const [open, setOpen] = useState(true);
  return (
    <Paper withBorder p="xs">
      <Group justify="space-between" wrap="nowrap">
        <Anchor component="button" size="sm" ff="monospace" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "▾" : "▸"} {String(path[path.length - 1])}
        </Anchor>
        <Group gap={2} wrap="nowrap">
          <Anchor component="button" size="xs" onClick={() => props.onSelect(path)}>
            open
          </Anchor>
          <Controls props={props} path={path} />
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
  return (
    <Stack gap="sm" mt="xs">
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

export function Form(props: FormProps) {
  const path = props.selected;
  const node = nodeAt(props.session, path);
  const crumbs = [
    <Anchor key="session" component="button" size="sm" onClick={() => props.onSelect([])}>
      session
    </Anchor>,
    ...path.map((segment, index) => (
      <Anchor key={index} component="button" size="sm" ff="monospace" onClick={() => props.onSelect(path.slice(0, index + 1))}>
        {String(segment)}
      </Anchor>
    )),
  ];
  const entry = props.components.find((component) => component.path.join(".") === path.join("."));
  const untyped = entry !== undefined && schemaFor(props, path)?.["x-naavik-untyped"] === true;
  // The whole entry edited as YAML (a component with no declared fields), by its address.
  const [yamlAt, setYamlAt] = useState<string | null>(null);
  const asYaml = untyped && node !== undefined && yamlAt === addressOf(path);
  return (
    <Stack aria-label="Form">
      <Breadcrumbs separator="›">{crumbs}</Breadcrumbs>
      {path.length === 0 && <RoleWiring props={props} />}
      {entry && <DependencyWiring props={props} entry={entry} />}
      {untyped && (
        <Untyped asYaml={asYaml} onAsYaml={(on) => setYamlAt(on ? addressOf(path) : null)} />
      )}
      {asYaml ? (
        <YamlField props={props} path={path} node={node!} controls={false} />
      ) : node === undefined ? (
        <Text size="sm" c="dimmed">
          {path.join(".")} is not in the session (removed by the edit?)
        </Text>
      ) : node.kind === "mapping" ? (
        <Fields props={props} path={path} node={node} />
      ) : node.kind === "scalar" && node.tag === "null" && isComponentEntry(props, path) ? (
        // An entry written empty (`optimizer:`): its fields are set under it.
        <Fields props={props} path={path} node={{ kind: "mapping", entries: [] }} />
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
