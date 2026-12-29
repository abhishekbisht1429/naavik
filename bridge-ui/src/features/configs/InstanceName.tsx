/** A new component's instance name: its registered name, fixed, and an
 * optional `#suffix` saying what this instance is for (`logger#validation`),
 * checked by the framework's rules (`naavik.components.naming`). */

import { Code, Group, Stack, Text, TextInput } from "@mantine/core";

import type { SessionComponent } from "./session";

/** The suffix `import_components` gives what it brings in; a session may not write it. */
export const IMPORTED_SUFFIX = "imported";
const SUFFIX = /^[A-Za-z0-9_]+$/;

/** `component`, or `component#suffix`. */
export function instanceName(component: string, suffix: string): string {
  return suffix ? `${component}#${suffix}` : component;
}

/** No suffix when the plain name is free, else the first free number. */
export function freeSuffix(component: string, components: SessionComponent[]): string {
  const taken = new Set(components.map((item) => item.instance));
  if (!taken.has(component)) return "";
  let number = 2;
  while (taken.has(`${component}#${number}`)) number += 1;
  return String(number);
}

/** The component's own name, or with the first free `#N` suffix. */
export function freeInstanceName(component: string, components: SessionComponent[]): string {
  return instanceName(component, freeSuffix(component, components));
}

/** Why a session may not write `suffix`, whatever it names; null: it may. */
export function suffixProblem(suffix: string): string | null {
  if (suffix && !SUFFIX.test(suffix)) return "letters, digits or underscores only";
  if (suffix === IMPORTED_SUFFIX || suffix.startsWith(`${IMPORTED_SUFFIX}_`))
    return `"${IMPORTED_SUFFIX}" is reserved for what import_components brings in`;
  return null;
}

/** Why `suffix` cannot name a new instance of `component`; null: it can. */
export function instanceNameProblem(component: string, suffix: string, components: SessionComponent[]): string | null {
  const problem = suffixProblem(suffix);
  if (problem) return problem;
  if (components.some((item) => item.instance === instanceName(component, suffix)))
    return "the session has a component by this name";
  return null;
}

/** A new component's instance name, chosen: its suffix, checked against the session's `components`. */
export function InstanceNameField({ component, suffix, onSuffix, components }: {
  component: string;
  suffix: string;
  onSuffix: (suffix: string) => void;
  /** The session's components, whose names are taken. */
  components: SessionComponent[];
}) {
  return (
    <SuffixField component={component} suffix={suffix} onSuffix={onSuffix} name={instanceName(component, suffix)}
      problem={instanceNameProblem(component, suffix, components)} placeholder="none"
      help="An optional suffix says what this instance is for (validation); none keeps the plain name." />
  );
}

/** The suffix to type, after the fixed name, and the full name (`name`) it makes. */
export function SuffixField({ component, suffix, onSuffix, name, problem, placeholder, help }: {
  component: string;
  suffix: string;
  onSuffix: (suffix: string) => void;
  name: string;
  /** Why it cannot be this; null: it can. */
  problem: string | null;
  /** What no suffix gives. */
  placeholder: string;
  help: string;
}) {
  return (
    <Stack gap={4}>
      <Group gap={2} wrap="nowrap" align="flex-start">
        <Text size="sm" ff="monospace" pt={4} style={{ overflowWrap: "anywhere" }}>{component}#</Text>
        <TextInput size="xs" ff="monospace" aria-label="Instance suffix" placeholder={placeholder} value={suffix} error={problem}
          onChange={(event) => onSuffix(event.currentTarget.value.trim())} style={{ flex: 1, minWidth: 90 }} />
      </Group>
      <Text size="xs" aria-label="Instance name">
        Added as <Code>{name}</Code>
      </Text>
      <Text size="xs" c="dimmed">{help}</Text>
    </Stack>
  );
}
