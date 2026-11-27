/** The session's outline: its mappings as a tree, each marked when the
 * edit changed it, a value in it comes from an include, or a problem is
 * in it; a component's entry says which component it is. */

import { Badge, Group, NavLink, Stack, Text, TextInput } from "@mantine/core";
import { useState } from "react";

import { type ConfigNode, marksOf, type Path, type Problem, type SessionComponent, startsWith } from "./session";

interface OutlineProps {
  session: ConfigNode;
  base: string;
  components: SessionComponent[];
  problems: Problem[];
  selected: Path;
  onSelect: (path: Path) => void;
}

function label(path: Path): string {
  return path.length === 0 ? "session" : String(path[path.length - 1]);
}

function shown(path: Path, filter: string): boolean {
  return filter === "" || path.join(".").toLowerCase().includes(filter.toLowerCase());
}

/** Whether the outline lists `node`: a mapping (a component's entry may be
 * written empty, as null). */
function listed(node: ConfigNode, path: Path, components: SessionComponent[]): boolean {
  return node.kind === "mapping" || components.some((component) => component.path.join(".") === path.join("."));
}

/** Whether the filter keeps `node`: its path or one listed below it matches. */
function matches(node: ConfigNode, path: Path, filter: string, components: SessionComponent[]): boolean {
  if (shown(path, filter)) return true;
  if (node.kind !== "mapping") return false;
  return node.entries.some(
    (entry) => listed(entry.node, [...path, entry.key], components) && matches(entry.node, [...path, entry.key], filter, components),
  );
}

function Branch({ node, path, filter, ...props }: OutlineProps & { node: ConfigNode; path: Path; filter: string }) {
  const children =
    node.kind === "mapping"
      ? node.entries.filter((entry) => listed(entry.node, [...path, entry.key], props.components))
      : [];
  const below = children.map((entry) => ({ entry, childPath: [...path, entry.key] }));
  if (filter && !matches(node, path, filter, props.components)) return null;
  const marks = marksOf(node, path, props.base, props.problems);
  const component = props.components.find((item) => item.path.join(".") === path.join("."));
  const isSelected = props.selected.join(".") === path.join(".");
  return (
    <NavLink
      label={
        <Group gap={4} wrap="nowrap">
          <Text size="sm" ff="monospace" truncate>
            {label(path)}
          </Text>
          {component && component.component !== component.instance && (
            <Badge size="xs" variant="outline" tt="none">
              {component.component}
            </Badge>
          )}
          {component && (
            <Badge size="xs" variant="light" color="gray" tt="none">
              component
            </Badge>
          )}
          {marks.changed && (
            <Badge size="xs" color="blue" tt="none">
              changed
            </Badge>
          )}
          {marks.included && (
            <Badge size="xs" color="grape" variant="light" tt="none">
              include
            </Badge>
          )}
          {marks.problems > 0 && (
            <Badge size="xs" color="red" tt="none">
              {marks.problems}
            </Badge>
          )}
        </Group>
      }
      active={isSelected}
      defaultOpened={path.length === 0 || startsWith(props.selected, path)}
      opened={filter ? true : undefined}
      onClick={() => props.onSelect(path)}
      childrenOffset={12}
      py={2}
    >
      {below.length > 0
        ? below.map(({ entry, childPath }) => (
            <Branch key={entry.key} {...props} node={entry.node} path={childPath} filter={filter} />
          ))
        : undefined}
    </NavLink>
  );
}

export function Outline(props: OutlineProps) {
  const [filter, setFilter] = useState("");
  return (
    <Stack gap="xs" aria-label="Outline">
      <TextInput
        size="xs"
        placeholder="filter by path"
        aria-label="Filter the outline"
        value={filter}
        onChange={(event) => setFilter(event.currentTarget.value)}
      />
      <Branch {...props} node={props.session} path={[]} filter={filter.trim()} />
    </Stack>
  );
}
