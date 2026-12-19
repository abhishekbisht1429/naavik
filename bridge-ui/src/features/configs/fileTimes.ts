/** When each of the repository's config files was last changed, from the
 * config graph (`modified`), for lists of paths to be shown a week at a time. */

import { useDomain } from "../../api/hooks";

/** A path's last change (ISO), or undefined while it is not known. */
export function useFileTimes(): (path: string) => string | null | undefined {
  const graph = useDomain("/api/v1/config-graph", {});
  const times = new Map((graph.data?.files ?? []).map((file) => [file.path, file.modified]));
  return (path) => times.get(path);
}
