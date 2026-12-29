/** Home's graph of files and launches, kept current while a view shows it (Home, the map, a page's own graph). */

import { useDomain } from "../../api/hooks";
import { useLaunchObservation } from "../launches/launchStates";

/** How often the graph is read again while it is shown. */
export const LIVE_EVERY_MS = 30_000;

/** The graph, read again every `LIVE_EVERY_MS` and each time a host answers the bridge's observer, which asks the
 * hosts about their launches whose state is not final while the graph is shown: the graph itself says each launch
 * as last observed, so without it a launch that ended stayed running until something else asked (its page). */
export function useLiveGraph() {
  const graph = useDomain("/api/v1/graphs/file-and-launch", {}, { refetchInterval: LIVE_EVERY_MS });
  useLaunchObservation(() => graph.refetch());
  return graph;
}
