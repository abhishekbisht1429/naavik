/** A session file as a card: its name (opening its canvas), when it was edited, its problem, its
 * components (each opening the canvas at it), the shared files it includes, and, asked for, the
 * missions that run it; a new mission from it. */

import { Badge, Button, Group, Paper, Stack, Text, Tooltip } from "@mantine/core";
import { type ReactNode, useState } from "react";

import { useDomain } from "../../api/hooks";
import { ActionGlyph } from "../../ui/actionIcons";
import { ago } from "../../ui/format";
import { AnchorLink } from "../../ui/links";
import type { Campaign, Reference } from "../campaigns/campaigns";
import type { CatalogComponent } from "../configs/catalog";
import { ComponentList, fileName, type ListedComponent } from "../components/SharedFile";
import type { ConfigFile } from "./sessions";
import { categoryOf } from "./wiring";

/** What a session names in the config graph: the files it includes, the mission files running it. */
export function sessionReferences(references: Reference[], path: string): { includes: string[]; runBy: string[] } {
  return {
    includes: references.filter((item) => item.source === path && item.relation === "includes").map((item) => item.target),
    runBy: [...new Set(references.filter((item) => item.target === path && item.relation === "runs").map((item) => item.source))].sort(),
  };
}

/** Where an included file is shared, in words: its campaign's, global, or neither (a file of its own). */
function levelOf(path: string, campaign: Campaign): string | null {
  if (path.startsWith(`${campaign.folder}/shared-components/`)) return "campaign";
  if (path.startsWith("shared-components/")) return "global";
  return null;
}

export function SessionCard({ session, references, campaign, catalog, pin }: {
  session: ConfigFile;
  references: Reference[];
  campaign: Campaign;
  /** The component classes (to say each component's category), when known. */
  catalog?: Map<string, CatalogComponent>;
  /** Its pin, before its name. */
  pin?: ReactNode;
}) {
  const view = useDomain("/api/v1/configs/{path}", { params: { path: { path: session.path } } }, { staleTime: 30_000 });
  const [missions, setMissions] = useState(false);
  const { includes, runBy } = sessionReferences(references, session.path);
  const components = (view.data?.components ?? []).map((item): ListedComponent => ({
    instance: item.instance, component: item.component, category: categoryOf(catalog?.get(item.component)?.kind),
    link: { to: "/sessions/$", params: { _splat: session.path }, search: { focus: item.instance } },
  }));
  return (
    <Paper withBorder p="sm" radius="md" aria-label={`Session ${session.path}`} style={{ minWidth: 0, display: "flex", flexDirection: "column" }}>
      <Stack gap={8} style={{ flex: 1 }}>
        <Group gap={6} wrap="nowrap" align="flex-start" justify="space-between">
          <Group gap={6} wrap="nowrap" align="flex-start" style={{ minWidth: 0 }}>
            {pin}
            <Stack gap={0} style={{ minWidth: 0 }}>
              <AnchorLink to="/sessions/$" params={{ _splat: session.path }} fw={600} truncate title={session.path}>
                {fileName(session.path)}
              </AnchorLink>
              {session.modified && (
                <Text size="xs" c="dimmed" title={new Date(session.modified).toLocaleString()}>edited {ago(session.modified)}</Text>
              )}
            </Stack>
          </Group>
          {session.problem && (
            <Tooltip label={session.problem} multiline w={320}>
              <Badge size="xs" color="red" variant="light" style={{ flexShrink: 0 }}>problem</Badge>
            </Tooltip>
          )}
        </Group>
        {view.error && <Text size="xs" c="red">Could not read it</Text>}
        {view.isLoading && <Text size="xs" c="dimmed">Loading</Text>}
        {view.data && components.length === 0 && <Text size="xs" c="dimmed">No components yet</Text>}
        {components.length > 0 && <ComponentList items={components} />}
        {includes.length > 0 && (
          <Group gap={4} aria-label="Shared files it includes">
            <Text size="xs" c="dimmed">Uses</Text>
            {includes.map((path) => {
              const level = levelOf(path, campaign);
              return (
                <AnchorLink key={path} to="/component-files/$" params={{ _splat: path }} underline="never" title={path}>
                  <Badge size="sm" variant="light" tt="none" style={{ cursor: "pointer" }}
                    color={level === "global" ? "cyan" : level === "campaign" ? "blue" : "gray"}>
                    {fileName(path)}{level ? ` · ${level}` : ""}
                  </Badge>
                </AnchorLink>
              );
            })}
          </Group>
        )}
        <Group justify="space-between" gap={4} wrap="nowrap" mt="auto" pt={6}
          style={{ borderTop: "1px solid var(--mantine-color-default-border)" }}>
          {runBy.length === 0
            ? <Text size="xs" c="dimmed">No mission runs it</Text>
            : (
              <Button size="compact-xs" variant="subtle" aria-expanded={missions} onClick={() => setMissions((shown) => !shown)}>
                {missions ? "Hide missions" : `Show missions (${runBy.length})`}
              </Button>
            )}
          <AnchorLink to="/missions/new" search={{ from: session.path }} size="xs" aria-label={`New mission from ${session.path}`}>
            <Group component="span" gap={4} wrap="nowrap"><ActionGlyph action="newMission" size={12} />New mission</Group>
          </AnchorLink>
        </Group>
        {missions && (
          <Stack gap={0} aria-label="Missions running it">
            {runBy.map((path) => (
              <AnchorLink key={path} to="/missions/$" params={{ _splat: path }} size="xs" ff="monospace">{path}</AnchorLink>
            ))}
          </Stack>
        )}
      </Stack>
    </Paper>
  );
}
