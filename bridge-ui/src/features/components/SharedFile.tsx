/** A shared component file and what it shares: each component it defines
 * (its instance, its registered component and category), its values in
 * short, and the sessions and missions that use it, by name. */

import { Badge, Code, Group, Paper, Stack, Text } from "@mantine/core";
import { CATEGORY_COLOURS } from "../../ui/theme";

import { useDomain } from "../../api/hooks";
import type { CatalogComponent } from "../configs/catalog";
import { leaves, nodeAt } from "../configs/session";
import { originFiles } from "../sessions/canvas";
import { categoryOf } from "../sessions/wiring";
import { AnchorLink, ButtonLink } from "../../ui/links";


/** How many values a component shows before "and N more". */
const SHOWN_VALUES = 4;

export interface FileUser {
  path: string;
  kind: string;
}

/** A link to a file that uses a shared one: a session's canvas, a mission file's builder, else the file. */
export function UserLink({ user }: { user: FileUser }) {
  if (user.kind === "session")
    return <AnchorLink to="/sessions/$" params={{ _splat: user.path }} size="xs" ff="monospace">{user.path}</AnchorLink>;
  if (user.kind === "mission")
    return <AnchorLink to="/mission-files/$" params={{ _splat: user.path }} size="xs" ff="monospace">{user.path}</AnchorLink>;
  return <AnchorLink to="/configs/$" params={{ _splat: user.path }} size="xs" ff="monospace">{user.path}</AnchorLink>;
}

export function SharedFile({ path, users, catalog }: {
  path: string;
  users: FileUser[];
  /** The registered components (to say each one's category), when known. */
  catalog?: Map<string, CatalogComponent>;
}) {
  const view = useDomain("/api/v1/configs/{path}", { params: { path: { path } } }, { staleTime: 30_000 });
  return (
    <Paper withBorder p="xs" aria-label={`Shared file ${path}`}>
      <Stack gap={6}>
        <AnchorLink to="/configs/$" params={{ _splat: path }} size="sm" ff="monospace" fw={600}>
          {path}
        </AnchorLink>
        {view.error && <Text size="xs" c="red">cannot be read: {String((view.error as { message?: string }).message ?? view.error)}</Text>}
        {view.data?.components.length === 0 && <Text size="xs" c="dimmed">defines no component</Text>}
        {view.data?.components.map((item) => {
          const category = categoryOf(catalog?.get(item.component)?.kind);
          const node = nodeAt(view.data!.session, item.path);
          const values = node ? leaves(node) : [];
          const files = originFiles(view.data!.session, item.path);
          const defining = files.has(path) ? path : [...files][0] ?? path;
          return (
            <Stack key={item.instance} gap={2} pl="xs">
              <Group gap={6}>
                <Text size="sm" ff="monospace" fw={600}>{item.instance}</Text>
                {item.component !== item.instance && <Text size="xs" c="dimmed" ff="monospace">{item.component}</Text>}
                {category && <Badge size="xs" variant="light" color={CATEGORY_COLOURS[category]}>{category}</Badge>}
                <ButtonLink to="/components/$instance/$" params={{ instance: item.instance, _splat: defining }}
                  size="compact-xs" variant="light">Open in canvas</ButtonLink>
              </Group>
              {values.length > 0 && (
                <Code block fz="xs" py={2}>
                  {values.slice(0, SHOWN_VALUES).map((leaf) => `${leaf.path.join(".")}: ${leaf.scalar.text}`).join("\n")}
                  {values.length > SHOWN_VALUES ? `\n... and ${values.length - SHOWN_VALUES} more` : ""}
                </Code>
              )}
            </Stack>
          );
        })}
        <Stack gap={0}>
          <Text size="xs" c="dimmed">{users.length === 0 ? "used by nothing yet" : `used by ${users.length}:`}</Text>
          {users.map((user) => <UserLink key={user.path} user={user} />)}
        </Stack>
      </Stack>
    </Paper>
  );
}
