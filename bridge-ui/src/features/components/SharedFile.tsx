/** A shared component file as a card: its name (opening the file's canvas), the components it
 * defines (each opening the file's canvas at it), what can be done with it, and, asked for, the
 * sessions and missions that use it. */

import { Badge, Box, Button, Group, Stack, Text } from "@mantine/core";
import { IconTargetArrow } from "@tabler/icons-react";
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

/** Where a file opens: a session's canvas, a mission file's builder, else the file. */
function fileLink(path: string, kind: string): { to: "/sessions/$" | "/missions/$" | "/configs/$"; params: { _splat: string } } {
  return { to: kind === "session" ? "/sessions/$" : kind === "mission" ? "/missions/$" : "/configs/$", params: { _splat: path } };
}

/** A small round bullet of `colour`. */
export function Dot({ colour }: { colour: string }) {
  return <Box w={8} h={8} style={{ flexShrink: 0, borderRadius: 4, background: colour }} aria-hidden />;
}

/** What marks a mission file in a list: a target (a campaign's mark is a flag). */
export function MissionMark() {
  return <IconTargetArrow size={14} style={{ flexShrink: 0, color: "var(--neon, var(--mantine-primary-color-filled))" }} aria-hidden />;
}

/** A file as a row of a card's list, opening it (`link`): its mark, its name, its folder (dimmed), a
 * tag at its end; named by its path. */
export function FileRow({ path, link, mark, tag }: {
  path: string;
  link: { to: string; params: Record<string, string>; search?: Record<string, string> };
  mark: ReactNode;
  tag?: ReactNode;
}) {
  return (
    <AnchorLink {...(link as { to: "/sessions/$"; params: { _splat: string } })} underline="never" title={path} aria-label={path}
      c="var(--mantine-color-text)" className="component-row">
      <Group gap={10} wrap="nowrap">
        {mark}
        <Text size="sm" ff="monospace" fw={500} truncate style={{ minWidth: 0 }}>{fileName(path)}</Text>
        <Text size="xs" c="dimmed" ff="monospace" truncate style={{ minWidth: 0 }}>{folderOf(path)}</Text>
        {tag && <Box ml="auto" style={{ flexShrink: 0 }}>{tag}</Box>}
      </Group>
    </AnchorLink>
  );
}

/** The order files using a shared one are listed in: sessions, missions, then the rest. */
const USER_ORDER: Record<string, number> = { session: 0, mission: 1 };

/** A file using a shared one, as a row: a session (a dot of the first accent), a mission (its mark),
 * else a grey dot; its kind as a tag. */
function UserRow({ user }: { user: FileUser }) {
  const mark = user.kind === "mission" ? <MissionMark />
    : <Dot colour={user.kind === "session" ? "var(--neon, var(--mantine-primary-color-filled))" : "var(--mantine-color-gray-6)"} />;
  return (
    <FileRow path={user.path} link={fileLink(user.path, user.kind)} mark={mark}
      tag={<Badge size="xs" variant="outline" color="gray" tt="none">{user.kind}</Badge>} />
  );
}

/** The folder a file is in ("a/b/c.yaml" -> "a/b/"). */
export function folderOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/") + 1);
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
        <CardSection title="Used by" hint="The sessions including this file, the missions running those, and other files naming it">
          <LimitedList items={[...users].sort((a, b) => (USER_ORDER[a.kind] ?? 2) - (USER_ORDER[b.kind] ?? 2) || a.path.localeCompare(b.path))}
            limit={LISTED_COMPONENTS} label="Its usage" maw={LIST_WIDTH}>
            {(user) => <UserRow key={user.path} user={user} />}
          </LimitedList>
        </CardSection>
      )}>
      {view.error && <Text size="xs" c="red">Could not read it: {String((view.error as { message?: string }).message ?? view.error)}</Text>}
      {view.isLoading && <Text size="xs" c="dimmed">Loading</Text>}
      {view.data && components.length === 0 && <Text size="xs" c="dimmed">Defines no component</Text>}
      {components.length > 0 && <CardSection title="Components"><ComponentList items={components} /></CardSection>}
    </ListCard>
  );
}
