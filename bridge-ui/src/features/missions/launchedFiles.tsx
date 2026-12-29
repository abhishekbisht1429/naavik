/** How many times each file was launched from, and its newest launch (`/launched-files`): what a list of
 * missions says beside each file. */

import { Badge, Text, Tooltip } from "@mantine/core";

import { useDomain } from "../../api/hooks";
import type { Model } from "../../api/models";
import { ago } from "../../ui/format";
import { AnchorLink } from "../../ui/links";
import { launchPage } from "../home/pages";

export type LaunchedFile = Model<"LaunchedFileSummary">;

/** The files launched from, by path (empty until read). */
export function useLaunchedFiles(): { byPath: Map<string, LaunchedFile>; items: LaunchedFile[]; error: unknown } {
  const launched = useDomain("/api/v1/launched-files", {});
  const items = launched.data?.items ?? [];
  return { byPath: new Map(items.map((item) => [item.path, item])), items, error: launched.error };
}

/** "3 launches · newest 2 days ago" (that launch linked), or "not launched yet". */
export function LaunchesInShort({ launched }: { launched: LaunchedFile | undefined }) {
  if (!launched) return <Text size="xs" c="dimmed" span>not launched yet</Text>;
  const count = `${launched.launch_count} launch${launched.launch_count === 1 ? "" : "es"}`;
  return (
    <Text size="xs" c="dimmed" span>
      {count} · newest{" "}
      <AnchorLink {...launchPage(launched.newest.mission)} size="xs">
        {ago(launched.newest.created) || launched.newest.mission}
      </AnchorLink>
    </Text>
  );
}

/** The repository's generated mission files (each named by the session file it is generated from,
 * launched by itself from here), as `/mission-files` lists them; empty until read. */
export function useGeneratedMissionFiles(): Set<string> {
  const files = useDomain("/api/v1/mission-files", {});
  return new Set(files.data?.generated_mission_files ?? []);
}

/** The mark of a generated mission file, beside its path. */
export function GeneratedBadge() {
  return (
    <Tooltip multiline w={300} label="A mission file naavik generates from the session file each time it is launched by itself: the project's run defaults and the launch's own choices (GPUs, time limit, overrides)">
      <Badge size="xs" variant="light" color="violet" tt="none">generated</Badge>
    </Tooltip>
  );
}
