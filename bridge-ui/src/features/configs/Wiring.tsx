/** Wiring as selects: which instance each of a component's dependencies
 * is (its `dependency_bindings`), and which component each role is
 * (`role_bindings`), offering only what fits: instances in the session of
 * the component a dependency names; components of a role's kind. Leaving
 * one unset leaves it to the session's own rules. */

import { Paper, Select, Stack, Text, Title } from "@mantine/core";

import type { Catalog } from "./catalog";
import { addressOf, type ConfigNode, nodeAt, type Override, type Path, type SessionComponent } from "./session";

/** Unset: the session decides (its rules, not a choice made here). */
const BY_THE_SESSION = "";

interface WiringProps {
  session: ConfigNode;
  base: ConfigNode;
  catalog: Catalog;
  components: SessionComponent[];
  onOverride: (override: Override) => void;
  onReset: (address: string) => void;
}

function chosen(session: ConfigNode, path: Path): string {
  const node = nodeAt(session, path);
  return node?.kind === "scalar" && node.tag === "str" ? node.text : BY_THE_SESSION;
}

function Binding({ props, path, label, options, unset }: { props: WiringProps; path: Path; label: string; options: string[]; unset: string }) {
  const value = chosen(props.session, path);
  const address = addressOf(path);
  return (
    <Select
      size="xs"
      label={label}
      aria-label={address}
      data={[{ value: BY_THE_SESSION, label: unset }, ...[...new Set([...options, ...(value ? [value] : [])])].map((option) => ({ value: option, label: option }))]}
      value={value}
      allowDeselect={false}
      onChange={(next) => {
        if (next === null || next === value) return;
        if (next !== BY_THE_SESSION) props.onOverride({ path: address, value: { text: next, tag: "str" } });
        else if (nodeAt(props.base, path)) props.onOverride({ path: address, remove: true });
        else props.onReset(address);
      }}
    />
  );
}

/** A component's own wiring: one select per dependency it declares. */
export function DependencyWiring({ props, entry }: { props: WiringProps; entry: SessionComponent }) {
  const declared = props.catalog.components.get(entry.component)?.dependencies ?? [];
  if (declared.length === 0) return null;
  return (
    <Paper withBorder p="xs">
      <Title order={6}>Wiring</Title>
      <Stack gap={6} mt={4}>
        {declared.map((dependency) => (
          <Binding
            key={dependency.name}
            props={props}
            path={[...entry.path, "dependency_bindings", dependency.name]}
            label={`${dependency.name} (${dependency.kind}${dependency.local ? ", wired here only" : ""})`}
            options={props.components.filter((item) => item.component === dependency.name).map((item) => item.instance)}
            unset="by the session's rules"
          />
        ))}
      </Stack>
    </Paper>
  );
}

/** The session-wide bindings: one select per declared role. */
export function RoleWiring({ props }: { props: WiringProps }) {
  if (props.catalog.roles.length === 0) return null;
  const all = [...props.catalog.components.values()];
  return (
    <Paper withBorder p="xs">
      <Title order={6}>Role bindings</Title>
      <Text size="xs" c="dimmed">
        Which component each role is, for the whole session.
      </Text>
      <Stack gap={6} mt={4}>
        {props.catalog.roles.map((role) => (
          <Binding
            key={role.name}
            props={props}
            path={["role_bindings", role.name]}
            label={`${role.name} (${role.kind}${role.deprecated ? ", deprecated" : ""})`}
            options={all.filter((component) => component.kind === role.kind).map((component) => component.name)}
            unset="its default"
          />
        ))}
      </Stack>
    </Paper>
  );
}
