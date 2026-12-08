/** How many times each file was launched from, and its newest launch (`/launched-files`): what a list of
 * missions says beside each file. */

import { Text } from "@mantine/core";

import { useDomain } from "../../api/hooks";
import type { Model } from "../../api/models";
import { ago } from "../../ui/format";
import { AnchorLink } from "../../ui/links";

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
      <AnchorLink to="/launches/$launch" params={{ launch: launched.newest.mission }} size="xs">
        {ago(launched.newest.created) || launched.newest.mission}
      </AnchorLink>
    </Text>
  );
}
