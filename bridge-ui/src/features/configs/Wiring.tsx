/** Dependencies and roles as selects: which instance each of a component's dependencies
 * is (its `dependency_bindings`), and which component each role is
 * (`role_bindings`), offering only what fits: instances in the session of
 * the component a dependency names; components of a role's kind. Leaving
 * one automatic leaves it to the role, else the component, of its name. */

import { Paper, Select, Stack, Text, Title } from "@mantine/core";

import type { Catalog } from "./catalog";
import { automaticFiller } from "../sessions/wiring";
import { addressOf, type ConfigNode, nodeAt, type Override, type Path, type SessionComponent } from "./session";

/** Unset: filled automatically (not a choice made here). */
const AUTOMATIC = "";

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
  return node?.kind === "scalar" && node.tag === "str" ? node.text : AUTOMATIC;
}

function Binding({ props, path, label, options, unset }: { props: WiringProps; path: Path; label: string; options: string[]; unset: string }) {
  const value = chosen(props.session, path);
  const address = addressOf(path);
  return (
    <Select
      size="xs"
      label={label}
      aria-label={address}
      data={[{ value: AUTOMATIC, label: unset }, ...[...new Set([...options, ...(value ? [value] : [])])].map((option) => ({ value: option, label: option }))]}
      value={value}
      allowDeselect={false}
      onChange={(next) => {
        if (next === null || next === value) return;
        if (next !== AUTOMATIC) props.onOverride({ path: address, value: { text: next, tag: "str" } });
        else if (nodeAt(props.base, path)) props.onOverride({ path: address, remove: true });
        else props.onReset(address);
      }}
    />
  );
}

/** What a component's dependencies are: one select per dependency it declares. */
export function DependencyWiring({ props, entry }: { props: WiringProps; entry: SessionComponent }) {
  const declared = props.catalog.components.get(entry.component)?.dependencies ?? [];
  if (declared.length === 0) return null;
  const instances = new Set(props.components.map((item) => item.instance));
  const automatic = (dependency: (typeof declared)[number]) => {
    const role = nodeAt(props.session, ["role_bindings", dependency.name]);
    const filler = automaticFiller(dependency, role?.kind === "scalar" && role.tag === "str" ? role.text : null, instances);
    return filler === null ? "Automatic" : `Automatic: ${filler}`;
  };
  return (
    <Paper withBorder p="xs">
      <Title order={6}>Dependencies</Title>
      <Text size="xs" c="dimmed">
        What this component uses. Automatic: what the role of the same name is bound to, else the component of that name.
      </Text>
      <Stack gap={6} mt={4}>
        {declared.map((dependency) => (
          <Binding
            key={dependency.name}
            props={props}
            path={[...entry.path, "dependency_bindings", dependency.name]}
            label={`${dependency.name} (${dependency.kind}${dependency.local ? ", set here only" : dependency.role ? ", role" : ""})`}
            options={props.components.filter((item) => item.component === dependency.name).map((item) => item.instance)}
            unset={automatic(dependency)}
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
