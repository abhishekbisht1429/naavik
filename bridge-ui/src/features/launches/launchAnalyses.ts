/** A training launch's analyses: the launches analysing it (`/missions?analysing=`), those not ended yet, and their
 * sessions compared (`/comparisons/summary`, as the Comparisons page asks it) and placed at the checkpoints they
 * analysed. */

import { useMemo } from "react";

import { useDomain } from "../../api/hooks";
import { comparisonQuery } from "../comparisons/search";
import { placeResults } from "./analysisResults";

/** At most this many analysis missions are read. */
const ANALYSES_READ = 200;
/** While analyses are still queued or running, how often they and the
 * results are looked up again (ms). */
const PENDING_REFRESH = 60_000;

/** The launches analysing `mission` (newest first), those not ended yet,
 * and their sessions compared and placed at the checkpoints they analysed. */
export function useLaunchAnalyses(mission: string) {
  const analyses = useDomain("/api/v1/missions", { params: { query: { analysing: mission, limit: ANALYSES_READ } } });
  const newestFirst = useMemo(() => (analyses.data?.items ?? []).map((item) => item.mission), [analyses.data]);
  // Analyses still queued or running (one run after this mission waits for it to end): their
  // state is looked up on their hosts, so apart, and the grid does not wait for it.
  const running = useDomain(
    "/api/v1/missions",
    { params: { query: { analysing: mission, active: true, limit: ANALYSES_READ } } },
    { enabled: newestFirst.length > 0, refetchInterval: (query) => ((query.state.data?.items.length ?? 0) > 0 ? PENDING_REFRESH : false) },
  );
  const pending = running.data?.items ?? [];
  const summary = useDomain(
    "/api/v1/comparisons/summary",
    { params: { query: comparisonQuery({ mission: newestFirst, run: [], metric: [], seed_groups: false }) } },
    { enabled: newestFirst.length > 0, refetchInterval: pending.length > 0 ? PENDING_REFRESH : false },
  );
  const placed = useMemo(() => {
    if (!summary.data) return null;
    const oneSessionFile = new Map((analyses.data?.items ?? []).map((item) => [item.mission, item.one_session_file ?? null]));
    return placeResults(summary.data, mission, (analysis) => oneSessionFile.get(analysis) ?? null);
  }, [summary.data, analyses.data, mission]);
  return { analyses, newestFirst, running, pending, summary, placed };
}
