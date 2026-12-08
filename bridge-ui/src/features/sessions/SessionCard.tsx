/** A session file as a card: its name (opening its canvas), when it was edited, its problem, the
 * shared files it includes, and, asked for, the missions that run it; a new mission from it. */

import { Badge, Button, Group, Stack, Text, Tooltip } from "@mantine/core";
import { type ReactNode, useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { ago } from "../../ui/format";
import { AnchorLink, ButtonLink } from "../../ui/links";
import { ListCard } from "../../ui/ListCard";
import type { Campaign, Reference } from "../campaigns/campaigns";
import { fileName } from "../components/SharedFile";
import type { ConfigFile } from "./sessions";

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

export function SessionCard({ session, references, campaign, pin }: {
  session: ConfigFile;
  references: Reference[];
  campaign: Campaign;
  /** Its pin, before its name. */
  pin?: ReactNode;
}) {
  const [missions, setMissions] = useState(false);
  const { includes, runBy } = sessionReferences(references, session.path);
  return (
    <ListCard label={`Session ${session.path}`}
      head={(
        <Stack gap={6}>
          <Group gap={6} wrap="nowrap" align="flex-start">
            {pin}
            <Stack gap={0} style={{ minWidth: 0 }}>
              <Group gap={6} wrap="nowrap">
                <AnchorLink to="/sessions/$" params={{ _splat: session.path }} fw={600} truncate title={session.path}>
                  {fileName(session.path)}
                </AnchorLink>
                {session.problem && (
                  <Tooltip label={session.problem} multiline w={320}>
                    <Badge size="xs" color="red" variant="light" style={{ flexShrink: 0 }}>problem</Badge>
                  </Tooltip>
                )}
              </Group>
              {session.modified && (
                <Text size="xs" c="dimmed" title={new Date(session.modified).toLocaleString()}>edited {ago(session.modified)}</Text>
              )}
            </Stack>
          </Group>
        </Stack>
      )}
      actions={(
        <>
          <ButtonLink to="/missions/new" search={{ from: session.path }} size="compact-xs" variant="light"
            leftSection={<ActionGlyph action="newMission" size={12} />} aria-label={`New mission from ${session.path}`}>
            New mission
          </ButtonLink>
          {runBy.length === 0
            ? <Text size="xs" c="dimmed">No mission runs it</Text>
            : (
              <Button size="compact-xs" variant="subtle" aria-expanded={missions} onClick={() => setMissions((shown) => !shown)}>
                {missions ? "Hide missions" : `Show missions (${runBy.length})`}
              </Button>
            )}
        </>
      )}
      below={missions && (
        <Stack gap={0} aria-label="Missions running it">
          {runBy.map((path) => (
            <AnchorLink key={path} to="/missions/$" params={{ _splat: path }} size="xs" ff="monospace">{path}</AnchorLink>
          ))}
        </Stack>
      )}>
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
      {includes.length === 0 && <Text size="xs" c="dimmed">Uses no shared file</Text>}
    </ListCard>
  );
}
