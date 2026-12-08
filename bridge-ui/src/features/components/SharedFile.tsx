/** A shared component file as a card: its name (opening the file's canvas), the components it
 * defines (each opening the file's canvas at it), what can be done with it, and, asked for, the
 * sessions and missions that use it. */

import { Badge, Box, Button, Group, Stack, Text } from "@mantine/core";
import { type ReactNode, useState } from "react";

import { useDomain } from "../../api/hooks";
import { AnchorLink } from "../../ui/links";
import { LimitedList } from "../../ui/LimitedList";
import { CardSection, ListCard } from "../../ui/ListCard";
import type { CatalogComponent } from "../configs/catalog";
import { originFiles } from "../sessions/canvas";
import { type Category, categoryOf } from "../sessions/wiring";

export interface FileUser {
  path: string;
  kind: string;
}

/** A link to a file that uses a shared one: a session's canvas, a mission file's builder, else the file. */
export function UserLink({ user }: { user: FileUser }) {
  if (user.kind === "session")
    return <AnchorLink to="/sessions/$" params={{ _splat: user.path }} size="xs" ff="monospace">{user.path}</AnchorLink>;
  if (user.kind === "mission")
    return <AnchorLink to="/missions/$" params={{ _splat: user.path }} size="xs" ff="monospace">{user.path}</AnchorLink>;
  return <AnchorLink to="/configs/$" params={{ _splat: user.path }} size="xs" ff="monospace">{user.path}</AnchorLink>;
}

/** A file's name as people say it: no folder, no extension. */
export function fileName(path: string): string {
  return path.replace(/^.*\//, "").replace(/\.ya?ml$/, "");
}

/** How many of a file's components a card lists before "Show more". */
export const LISTED_COMPONENTS = 6;

/** One component of a file, as a card lists it: its instance, its class, its category. */
export interface ListedComponent {
  instance: string;
  component: string;
  category: Category | undefined;
  /** Where it opens: a shared file's canvas at it, or a session's canvas at it. */
  link: { to: "/components/$instance/$"; params: { instance: string; _splat: string } }
    | { to: "/sessions/$"; params: { _splat: string }; search: { focus: string } };
}

/** A file's components, LISTED_COMPONENTS at a time: a row each (a dot of its category's colour, its
 * name, its component class, its category in words), opening it. */
export function ComponentList({ items }: { items: ListedComponent[] }) {
  return (
    <LimitedList items={items} limit={LISTED_COMPONENTS} label="Its components" maw={LIST_WIDTH}>
      {(item) => (
        <AnchorLink key={item.instance} {...(item.link as { to: "/sessions/$"; params: { _splat: string } })}
          underline="never" c="var(--mantine-color-text)" className="component-row"
          title={`${item.instance}: ${item.component}${item.category ? ` (${item.category})` : ""}`}>
          <Group gap={10} wrap="nowrap">
            <Box w={8} h={8} style={{ flexShrink: 0, borderRadius: 4,
              background: item.category ? `var(--edge-${item.category})` : "var(--mantine-color-gray-6)" }} aria-hidden />
            <Text size="sm" ff="monospace" fw={500} truncate style={{ minWidth: 0 }}>{item.instance}</Text>
            {item.component !== item.instance && (
              <Text size="xs" ff="monospace" c="dimmed" truncate style={{ minWidth: 0 }}>{item.component}</Text>
            )}
            {item.category && (
              <Badge size="xs" variant="outline" color={`var(--edge-${item.category})`} ml="auto" tt="none" style={{ flexShrink: 0 }}>
                {item.category}
              </Badge>
            )}
          </Group>
        </AnchorLink>
      )}
    </LimitedList>
  );
}

/** How wide a card's list grows: past it, a row's parts drift apart. */
export const LIST_WIDTH = 440;

export function SharedFile({ path, users, catalog, filter = "", action, pin }: {
  path: string;
  users: FileUser[];
  /** The component classes (to say each one's category), when known. */
  catalog?: Map<string, CatalogComponent>;
  /** Shown only when the path or one of its components holds it (any case). */
  filter?: string;
  /** What can be done with the file, at the card's top right (an icon). */
  action?: ReactNode;
  /** Its pin, before its name. */
  pin?: ReactNode;
}) {
  const view = useDomain("/api/v1/configs/{path}", { params: { path: { path } } }, { staleTime: 30_000 });
  const [usage, setUsage] = useState(false);
  const components = (view.data?.components ?? []).map((item): ListedComponent => {
    const files = originFiles(view.data!.session, item.path);
    // The file that defines it (an included file's component is defined there).
    const file = files.has(path) ? path : [...files][0] ?? path;
    return {
      instance: item.instance, component: item.component, category: categoryOf(catalog?.get(item.component)?.kind),
      link: { to: "/components/$instance/$", params: { instance: item.instance, _splat: file } },
    };
  });
  const needle = filter.trim().toLowerCase();
  const matches = (text: string | null | undefined) => Boolean(text && text.toLowerCase().includes(needle));
  if (needle && !matches(path) && !components.some((item) => matches(item.instance) || matches(item.component) || matches(item.category)))
    return null;
  return (
    <ListCard label={`Shared file ${path}`} tone="second-accent"
      head={(
        <Group gap={6} wrap="nowrap" align="flex-start">
          {pin}
          <Stack gap={0} style={{ minWidth: 0 }}>
            <AnchorLink to="/component-files/$" params={{ _splat: path }} fw={600} style={{ overflowWrap: "anywhere" }}>
              {fileName(path)}
            </AnchorLink>
            <Text size="xs" c="dimmed" ff="monospace" truncate title={path}>{path}</Text>
          </Stack>
        </Group>
      )}
      meta={(
        <Group gap={6} wrap="nowrap">
          {view.data && (
            <Badge size="sm" variant="outline" color="var(--tone)" tt="none">
              {components.length} component{components.length === 1 ? "" : "s"}
            </Badge>
          )}
          {action}
        </Group>
      )}
      actions={(
        <>
          {users.length === 0
            ? <Text size="xs" c="dimmed">Unused</Text>
            : (
              <Button size="compact-xs" variant="subtle" aria-expanded={usage} onClick={() => setUsage((shown) => !shown)}
                aria-label={usage ? "Hide usage" : `Show usage (${users.length})`}
                rightSection={<Badge size="xs" variant="filled" color="yellow" c="dark">{users.length}</Badge>}>
                {usage ? "Hide usage" : "Show usage"}
              </Button>
            )}
        </>
      )}
      below={usage && (
        <Stack gap={0} aria-label="Its usage">
          {users.map((user) => <UserLink key={user.path} user={user} />)}
        </Stack>
      )}>
      {view.error && <Text size="xs" c="red">Could not read it: {String((view.error as { message?: string }).message ?? view.error)}</Text>}
      {view.isLoading && <Text size="xs" c="dimmed">Loading</Text>}
      {view.data && components.length === 0 && <Text size="xs" c="dimmed">Defines no component</Text>}
      {components.length > 0 && <CardSection title="Components"><ComponentList items={components} /></CardSection>}
    </ListCard>
  );
}
