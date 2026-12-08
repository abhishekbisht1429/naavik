/** A shared component file as a card: its name (opening the file's canvas), one chip per component
 * it defines (its name, its registered component, coloured by category; opening the file's canvas at
 * that component), and, asked for, the sessions and missions that use it. */

import { Button, Group, Paper, Stack, Text } from "@mantine/core";
import { type ReactNode, useState } from "react";

import { useDomain } from "../../api/hooks";
import { AnchorLink, ButtonLink } from "../../ui/links";
import { CATEGORY_COLOURS } from "../../ui/theme";
import type { CatalogComponent } from "../configs/catalog";
import { originFiles } from "../sessions/canvas";
import { categoryOf } from "../sessions/wiring";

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

export function SharedFile({ path, users, catalog, filter = "", action }: {
  path: string;
  users: FileUser[];
  /** The registered components (to say each one's category), when known. */
  catalog?: Map<string, CatalogComponent>;
  /** Shown only when the path or one of its components holds it (any case). */
  filter?: string;
  /** What can be done with the file, at the card's top right. */
  action?: ReactNode;
}) {
  const view = useDomain("/api/v1/configs/{path}", { params: { path: { path } } }, { staleTime: 30_000 });
  const [usage, setUsage] = useState(false);
  const components = (view.data?.components ?? []).map((item) => {
    const files = originFiles(view.data!.session, item.path);
    return {
      ...item,
      category: categoryOf(catalog?.get(item.component)?.kind),
      // The file that defines it (an included file's component is defined there).
      file: files.has(path) ? path : [...files][0] ?? path,
    };
  });
  const needle = filter.trim().toLowerCase();
  const matches = (text: string | null | undefined) => Boolean(text && text.toLowerCase().includes(needle));
  if (needle && !matches(path) && !components.some((item) => matches(item.instance) || matches(item.component) || matches(item.category)))
    return null;
  return (
    <Paper withBorder p="sm" radius="md" aria-label={`Shared file ${path}`}>
      <Stack gap={8}>
        <Group justify="space-between" align="flex-start" wrap="nowrap">
          <Stack gap={0} style={{ minWidth: 0 }}>
            <AnchorLink to="/component-files/$" params={{ _splat: path }} fw={600}>{fileName(path)}</AnchorLink>
            <Text size="xs" c="dimmed" ff="monospace" truncate>{path}</Text>
          </Stack>
          <Group gap={4} wrap="nowrap" style={{ flexShrink: 0 }}>
            {action}
            {users.length === 0
              ? <Text size="xs" c="dimmed">Unused</Text>
              : (
                <Button size="compact-xs" variant="subtle" aria-expanded={usage} onClick={() => setUsage((shown) => !shown)}>
                  {usage ? "Hide usage" : `Show usage (${users.length})`}
                </Button>
              )}
          </Group>
        </Group>
        {view.error && <Text size="xs" c="red">Cannot read it: {String((view.error as { message?: string }).message ?? view.error)}</Text>}
        {view.data && components.length === 0 && <Text size="xs" c="dimmed">Defines no component</Text>}
        {components.length > 0 && (
          <Group gap={6} aria-label="Its components">
            {components.map((item) => (
              <ButtonLink key={item.instance} to="/components/$instance/$" params={{ instance: item.instance, _splat: item.file }}
                size="compact-sm" radius="xl" variant="light" color={item.category ? CATEGORY_COLOURS[item.category] : "gray"}
                ff="monospace" fw={500}>
                {item.component !== item.instance ? `${item.instance} · ${item.component}` : item.instance}
              </ButtonLink>
            ))}
          </Group>
        )}
        {usage && (
          <Stack gap={0} aria-label="Its usage">
            {users.map((user) => <UserLink key={user.path} user={user} />)}
          </Stack>
        )}
      </Stack>
    </Paper>
  );
}
