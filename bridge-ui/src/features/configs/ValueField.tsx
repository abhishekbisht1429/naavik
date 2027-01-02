/** A value given by itself, outside the session it goes in: a mission's override, each value a recipe varies, what
 * a session asks at launch. Entered as its field is in the session's form: a choice picked, a text or a number typed,
 * a mapping or a list in its own fields. Nothing given, or nothing that can be read, is no value (`undefined`). */

import { ActionIcon, Button, Group, Input, MultiSelect, Paper, Select, Stack, Text } from "@mantine/core";
import { useMemo, useState } from "react";
import { parseDocument } from "yaml";

import { ChooseCheckpoint } from "../checkpoints/CheckpointPicker";
import { isCheckpointField } from "../checkpoints/references";
import type { Catalog } from "./catalog";
import { OneField, TextField } from "./Form";
import {
  addressable, type ConfigNode, leaves, nodeAt, nodeOf, type Override, plainOf, type Problem, type Schema, segmentsOf, suggestionsOf,
  withOverride, withOverrides,
} from "./session";
import { choiceText, type Kind, kindOfField, notOfKind, notYaml, readTyped, readTypedValues, type Typed, typedText, typedValuesText } from "./typedValue";

interface FieldOf<T> {
  /** What is given, as a screen reader says it. */
  label: string;
  /** The schema of its field; none: any value, as YAML. */
  schema: Schema | undefined;
  value: T | undefined;
  onValue: (value: T | undefined) => void;
  /** The campaign whose launches are offered first where a checkpoint is chosen. */
  campaign?: string | null;
}

/** What is being entered for `value`: kept as it is typed (`1.` is not yet `1.0`) until the value is changed from
 * outside, when it starts again from that. */
function useEntered<Entered>(value: unknown, start: () => Entered): [Entered, (entered: Entered, value: unknown) => void] {
  const key = JSON.stringify(value);
  const [held, setHeld] = useState(() => ({ key, entered: start() }));
  const entered = held.key === key ? held.entered : start();
  return [entered, (next, given) => setHeld({ key: JSON.stringify(given), entered: next })];
}

/** One line of text, read as `read` does. */
function TypedText<T>({ label, kind, value, onValue, text, read, several, campaign }: FieldOf<T> & {
  kind: Kind; text: (value: unknown, kind: Kind) => string; read: (text: string, kind: Kind) => Typed<T>; several: boolean;
}) {
  const [typed, setTyped] = useEntered(value, () => text(value, kind));
  const give = (next: string) => {
    const given = read(next, kind).value;
    setTyped(next, given);
    onValue(given);
  };
  const wants = { str: "text", int: "a whole number", float: "a number", bool: "", null: "" }[kind.tag ?? "null"] || "a value";
  return (
    <Group gap={4} wrap="nowrap" align="flex-start" style={{ flex: 1 }}>
      <TextField aria-label={label} value={typed} style={{ flex: 1 }} onText={give} error={read(typed, kind).problem}
        placeholder={several ? "1, 2, 3" : kind.nullable ? `${wants}, or null` : wants}
        suggestions={several ? undefined : suggestionsOf(kind.schema)} />
      {isCheckpointField(kind.schema) && (
        <ChooseCheckpoint address={label} current={several ? "" : typed} several={several} campaign={campaign ?? null}
          onPick={(picked) => picked.length && give(several ? typedValuesText(picked, kind) : typedText(picked[0], kind))} />
      )}
    </Group>
  );
}

/** What a select offers: the choices, null where it is one, and a value it has that is none of them. */
function optionsOf(kind: Kind, held: unknown[]) {
  const listed = [...kind.choices!, ...(kind.nullable ? [null] : [])];
  const known = new Set(listed.map(choiceText));
  const values = new Map([...listed, ...held.filter((value) => !known.has(choiceText(value)))].map((value) => [choiceText(value), value]));
  return { values, data: [...values].map(([value, of]) => ({ value, label: of === null ? "null (no value)" : value })) };
}

/** The name a value's own fields are under: its key in the session, or what it is where that is a position. */
const nameOf = (name: string | undefined) => (name && !/^\d+$/.test(name) && addressable([name]) ? name : "value");

/** A mapping, a list, or a value of several kinds, in the fields the session's form has for it. */
function ValueFields({ label, name, schema, value, onValue }: FieldOf<unknown> & { name?: string }) {
  const key = nameOf(name);
  const kind = useMemo(() => kindOfField(schema), [schema]);
  const [entered, setEntered] = useEntered(value, () => ({
    base: nodeOf(value === undefined ? {} : { [key]: value }), overrides: [] as Override[],
  }));
  const root = useMemo<Schema>(() => {
    const { default: _default, $defs, ...field } = schema ?? {};
    return { type: "object", properties: { [key]: field }, ...($defs ? { $defs } : {}) };
  }, [schema, key]);
  const { session, problems } = made(entered.base, entered.overrides);
  const give = (next: typeof entered) => {
    const now = made(next.base, next.overrides);
    const node = nodeAt(now.session, [key]);
    const given = node && now.problems.length === 0 ? plainOf(node) : undefined;
    setEntered(next, given);
    onValue(given);
  };
  const start = (given: unknown) => give({ base: nodeOf({ [key]: given }), overrides: [] });
  const list = schemaIsList(kind);
  return (
    <Stack gap={6} role="group" aria-label={label} style={{ flex: 1, minWidth: 0 }}>
      {value === null
        ? <Text size="xs" c="dimmed">null: no value.</Text>
        : <OneField session={session} base={entered.base} baseFile="" components={[]} catalog={NO_CATALOG} problems={problems}
            overrides={entered.overrides} selected={[key]} root={[]} rootSchema={root} standalone onSelect={() => {}}
            onOverride={(override) => give({ ...entered, overrides: withOverride(entered.overrides, override) })} onReset={() => {}} />}
      {isEmpty(value) && <Text size="xs" c="orange">Nothing is set in it: it is given as an empty section.</Text>}
      <Group gap={6}>
        {value === undefined && list && nodeAt(session, [key]) === undefined
          && <Button size="compact-xs" variant="default" tt="none" onClick={() => start([])}>An empty list</Button>}
        {kind.nullable && value === undefined && <Button size="compact-xs" variant="default" tt="none" onClick={() => start(null)}>null (no value)</Button>}
        {value === null && <Button size="compact-xs" variant="default" tt="none" onClick={() => give({ base: nodeOf({}), overrides: [] })}>Give a value</Button>}
      </Group>
    </Stack>
  );
}

const NO_CATALOG: Catalog = { components: new Map(), roles: [], schemaOf: () => undefined, sessionConfigOf: () => undefined };
const isEmpty = (value: unknown) => typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).length === 0;
const schemaIsList = ({ schema }: Kind) => schema?.type === "array";

/** `base` with what was entered, and what of it cannot be read yet: YAML half typed (left out), a number that is none. */
function made(base: ConfigNode, overrides: Override[]): { session: ConfigNode; problems: Problem[] } {
  const at = (path: (string | number)[], message: string): Problem =>
    ({ message, kind: "invalid_value", location: { file: null, path } }) as Problem;
  const problems: Problem[] = [];
  const readable = overrides.filter((override) => {
    const problem = override.value_yaml == null ? null : notYaml(parseDocument(override.value_yaml));
    if (problem) problems.push(at(segmentsOf(override.path) as string[], problem));
    return problem === null;
  });
  const session = withOverrides(base, readable);
  for (const { path, scalar } of leaves(session)) {
    const problem = notOfKind(scalar.text, scalar.tag);
    if (problem) problems.push(at(path, problem));
  }
  return { session, problems };
}

/** One value: a choice, a line of text, or (`kindOfField(schema).fields`) its own fields, below one another.
 * `name`: its key in the session, which its fields are under. */
export function ValueField({ name, ...field }: FieldOf<unknown> & { name?: string }) {
  const kind = useMemo(() => kindOfField(field.schema), [field.schema]);
  const { label, value, onValue } = field;
  if (kind.fields) return <ValueFields {...field} name={name} />;
  if (kind.choices) {
    const { values, data } = optionsOf(kind, value === undefined ? [] : [value]);
    return (
      <Select size="xs" aria-label={label} placeholder="choose a value" style={{ flex: 1 }} data={data} searchable selectFirstOptionOnChange
        value={value === undefined ? null : choiceText(value)} onChange={(picked) => onValue(picked === null ? undefined : values.get(picked))} />
    );
  }
  return <TypedText {...field} kind={kind} text={typedText} read={readTyped} several={false} />;
}

/** The values a recipe varies of one place: choices picked, a line of them typed, or each in its own fields. */
export function ValuesField({ name, ...field }: FieldOf<unknown[]> & { name?: string }) {
  const kind = useMemo(() => kindOfField(field.schema), [field.schema]);
  const { label, value, onValue } = field;
  const held = Array.isArray(value) && value.length ? value : undefined;
  if (kind.fields) return <EachInFields {...field} value={held} name={name} />;
  if (kind.choices) {
    const { values, data } = optionsOf(kind, held ?? []);
    return (
      <MultiSelect size="xs" aria-label={label} placeholder={held ? undefined : "choose the values"} style={{ flex: 1 }} data={data} searchable
        value={(held ?? []).map(choiceText)}
        onChange={(picked) => onValue(picked.length ? picked.map((each) => values.get(each)) : undefined)} />
    );
  }
  return <TypedText {...field} value={held} kind={kind} text={typedValuesText} read={readTypedValues} several />;
}

/** Values that are mappings or lists, one under another. One added and not given yet is none of them, which is said. */
function EachInFields({ label, name, schema, value, onValue }: FieldOf<unknown[]> & { name?: string }) {
  const [entered, setEntered] = useEntered<{ id: number; value: unknown }[]>(value, () =>
    (value ?? [undefined]).map((each, id) => ({ id, value: each })));
  const give = (next: typeof entered) => {
    const given = next.filter((each) => each.value !== undefined).map((each) => each.value);
    setEntered(next, given.length ? given : undefined);
    onValue(given.length ? given : undefined);
  };
  return (
    <Stack gap={6} role="group" aria-label={label} style={{ flex: 1, minWidth: 0 }}>
      {entered.map((each, at) => (
        <Paper key={each.id} withBorder p={6}>
          <Group justify="space-between" wrap="nowrap">
            <Text size="xs" c="dimmed">Value {at + 1}</Text>
            {entered.length > 1 && (
              <ActionIcon size="sm" variant="subtle" color="red" aria-label={`Remove value ${at + 1} of ${label}`}
                onClick={() => give(entered.filter((other) => other.id !== each.id))}>×</ActionIcon>
            )}
          </Group>
          <ValueFields label={`${label}, value ${at + 1}`} name={name} schema={schema} value={each.value}
            onValue={(next) => give(entered.map((other) => (other.id === each.id ? { ...other, value: next } : other)))} />
          {each.value === undefined && entered.length > 1 && <Input.Error>Nothing is given here yet: this value is left out.</Input.Error>}
        </Paper>
      ))}
      <Button size="compact-xs" variant="light" tt="none" w="fit-content" aria-label={`Add a value to ${label}`}
        onClick={() => give([...entered, { id: Math.max(-1, ...entered.map((each) => each.id)) + 1, value: undefined }])}>
        + another value
      </Button>
    </Stack>
  );
}
