/** A mission file as a card, in rows: its mission's name (opening it; the file's path under it), "generated" when naavik generates it
 * from a session file, when it was edited; the sessions it runs (each opening its canvas); its
 * launches in short (how many, the newest with its state, linked). */

import { Group, Stack, Text } from "@mantine/core";
import type { ReactNode } from "react";

import type { Model } from "../../api/models";

import { ago } from "../../ui/format";
import { LimitedList } from "../../ui/LimitedList";
import { AnchorLink } from "../../ui/links";
import { CardSection, ListCard } from "../../ui/ListCard";
import { StateBadge } from "../../ui/StateBadge";
import { RenameFile } from "../configs/RenameFile";
import { DeleteButton } from "../deletions/DeleteButton";
import { Dot, FileRow, fileName, LIST_WIDTH } from "../components/SharedFile";
import { GeneratedBadge, type LaunchedFile } from "./launchedFiles";
import { missionName } from "./missionName";
import { launchPage } from "../home/pages";

/** A mission's name: the one its file gives (`name`, what its launches are named by), else its file's name. */
export function missionNameOf(path: string, files: readonly Model<"ConfigFileView">[]): string {
  return missionName(path, files.find((file) => file.path === path)?.declared_name);
}

/** How many sessions show before "Show more". */
const LISTED_SESSIONS = 3;

export function MissionCard({ path, name, generated, runs, modified, launched, pin }: {
  path: string;
  /** Its mission's name (`missionNameOf`). */
  name: string;
  /** naavik generates it from the session file `path`. */
  generated: boolean;
  /** The session files it runs. */
  runs: string[];
  /** When it was last edited, when known. */
  modified?: string | null;
  launched: LaunchedFile | undefined;
  /** Its pin, before its name. */
  pin?: ReactNode;
}) {
  return (
    <ListCard label={`Mission ${path}`} tone="blended-accents"
      head={(
        <Group gap={6} wrap="nowrap" align="flex-start">
          {pin}
          <Stack gap={2} style={{ minWidth: 0 }}>
            <Group gap={6} wrap="nowrap">
              <AnchorLink to="/missions/$" params={{ _splat: path }} fw={600} title={path} style={{ overflowWrap: "anywhere" }}>
                {name}
              </AnchorLink>
              {generated ? <GeneratedBadge /> : (
                <>
                  <RenameFile path={path} />
                  <DeleteButton targets={{ files: [path] }} label={fileName(path)} />
                </>
              )}
            </Group>
            <Text size="xs" c="dimmed" ff="monospace" truncate title={path}>{path}</Text>
          </Stack>
        </Group>
      )}
      meta={modified && <Text size="xs" c="dimmed" title={new Date(modified).toLocaleString()}>edited {ago(modified)}</Text>}
      actions={launched
        ? (
          <Group gap={6} wrap="nowrap" aria-label="Its launches">
            <Text size="xs" c="dimmed">{launched.launch_count} launch{launched.launch_count === 1 ? "" : "es"} · newest</Text>
            <AnchorLink {...launchPage(launched.newest.mission)} size="xs">
              {ago(launched.newest.created) || launched.newest.mission}
            </AnchorLink>
            {launched.newest.state && <StateBadge state={launched.newest.state} />}
          </Group>
        )
        : <Text size="xs" c="dimmed">Not launched yet</Text>}>
      {runs.length > 0 && (
        <CardSection title="Runs" hint="The session files this mission runs">
          <LimitedList items={runs} limit={LISTED_SESSIONS} label="Sessions it runs" maw={LIST_WIDTH}>
            {(session) => (
              <FileRow key={session} path={session} link={{ to: "/sessions/$", params: { _splat: session } }}
                mark={<Dot colour="var(--neon, var(--mantine-primary-color-filled))" />} />
            )}
          </LimitedList>
        </CardSection>
      )}
    </ListCard>
  );
}
