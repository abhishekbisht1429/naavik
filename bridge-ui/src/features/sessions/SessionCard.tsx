/** A session file as a card, in rows: its name (opening its canvas) with when it was edited, its
 * problem, the shared files it includes components from (each opening its canvas), and, asked for,
 * the missions that run it. */

import { Badge, Box, Button, Group, Stack, Text, Tooltip } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";

import { ago } from "../../ui/format";
import { LimitedList } from "../../ui/LimitedList";
import { AnchorLink } from "../../ui/links";
import { CardSection, ListCard } from "../../ui/ListCard";
import type { Campaign, Reference } from "../campaigns/campaigns";
import { DuplicateSession } from "../configs/DuplicateSession";
import { RenameFile } from "../configs/RenameFile";
import { DeleteButton } from "../deletions/DeleteButton";
import { FileRow, fileName, LIST_WIDTH, MissionMark } from "../components/SharedFile";
import type { ConfigFile } from "./sessions";
import { sessionPage } from "../home/pages";

/** What a session names in the config graph: the files it includes, the mission files running it. */
export function sessionReferences(references: Reference[], path: string): { includes: string[]; runBy: string[] } {
  return {
    includes: references.filter((item) => item.source === path && item.relation === "includes").map((item) => item.target),
    runBy: [...new Set(references.filter((item) => item.target === path && item.relation === "runs").map((item) => item.source))].sort(),
  };
}

/** Where an included file is shared, in words: its campaign's, global, or neither (a file of its own). */
function levelOf(path: string, campaign: Campaign): "campaign" | "global" | null {
  if (path.startsWith(`${campaign.folder}/shared-components/`)) return "campaign";
  if (path.startsWith("shared-components/")) return "global";
  return null;
}

/** Each level in words: a file of this campaign's shared components, or a global one. */
const LEVEL_WORDS = { campaign: "this campaign", global: "global" } as const;

/** How many included files show before "Show more". */
const LISTED_INCLUDES = 3;

export function SessionCard({ session, references, campaign, pin, folder }: {
  session: ConfigFile;
  references: Reference[];
  campaign: Campaign;
  /** Its pin, before its name. */
  pin?: ReactNode;
  /** Its folder, said under its name (in a list not headed by folders). */
  folder?: string;
}) {
  const navigate = useNavigate();
  const [missions, setMissions] = useState(false);
  const { includes, runBy } = sessionReferences(references, session.path);
  return (
    <ListCard label={`Session ${session.path}`} tone="first-accent"
      head={(
        <Group gap={6} wrap="nowrap" align="flex-start">
          {pin}
          <Stack gap={2} style={{ minWidth: 0 }}>
            <Group gap={6} wrap="nowrap">
              <AnchorLink {...sessionPage(session.path)} fw={600} title={session.path}
                style={{ overflowWrap: "anywhere" }}>
                {fileName(session.path)}
              </AnchorLink>
              <RenameFile path={session.path} />
              <DuplicateSession path={session.path} onDuplicated={(path) => void navigate(sessionPage(path))} />
              <DeleteButton targets={{ files: [session.path] }} label={fileName(session.path)} />
            </Group>
            {folder !== undefined && <Text size="xs" c="dimmed" ff="monospace" style={{ overflowWrap: "anywhere" }}>{folder}</Text>}
            {session.problem && (
              <Tooltip label={session.problem} multiline w={320}>
                <Badge size="xs" color="red" variant="light" w="fit-content" leftSection={<span aria-hidden>⚠</span>}>problem</Badge>
              </Tooltip>
            )}
          </Stack>
        </Group>
      )}
      meta={session.modified && (
        <Text size="xs" c="dimmed" title={new Date(session.modified).toLocaleString()}>edited {ago(session.modified)}</Text>
      )}
      actions={runBy.length === 0
        ? <Text size="xs" c="dimmed">No mission runs it</Text>
        : (
          <Button size="compact-xs" variant="subtle" aria-expanded={missions} onClick={() => setMissions((shown) => !shown)}
            aria-label={missions ? "Hide usage in missions" : `Show usage in missions (${runBy.length})`}
            rightSection={<Badge size="xs" variant="filled" color="yellow" c="dark">{runBy.length}</Badge>}>
            {missions ? "Hide usage in missions" : "Show usage in missions"}
          </Button>
        )}
      below={missions && (
        <CardSection title="Missions running it">
          <Stack gap={2} aria-label="Missions running it" maw={LIST_WIDTH}>
            {runBy.map((path) => <FileRow key={path} path={path} link={{ to: "/missions/$", params: { _splat: path } }} mark={<MissionMark />} />)}
          </Stack>
        </CardSection>
      )}>
      <CardSection title="Includes" hint="Includes components from these shared files">
        {includes.length === 0
          ? <Text size="xs" c="dimmed">No shared file</Text>
          : (
            <LimitedList items={includes} limit={LISTED_INCLUDES} label="Shared files it includes" maw={LIST_WIDTH}>
              {(path) => {
                const level = levelOf(path, campaign);
                return (
                  <AnchorLink key={path} to="/component-files/$" params={{ _splat: path }} underline="never" title={path}
                    c="var(--mantine-color-text)" className="component-row level-row" data-level={level ?? undefined}>
                    <Group gap={10} wrap="nowrap">
                      <Box w={8} h={8} style={{ flexShrink: 0, borderRadius: 4, background: level ? "var(--level)" : "transparent" }} aria-hidden />
                      <Text size="sm" ff="monospace" fw={500} truncate style={{ minWidth: 0 }}>{fileName(path)}</Text>
                      {level && (
                        <Badge size="xs" variant="outline" color="var(--level)" ml="auto" tt="none" style={{ flexShrink: 0 }}>
                          {LEVEL_WORDS[level]}
                        </Badge>
                      )}
                    </Group>
                  </AnchorLink>
                );
              }}
            </LimitedList>
          )}
      </CardSection>
    </ListCard>
  );
}
