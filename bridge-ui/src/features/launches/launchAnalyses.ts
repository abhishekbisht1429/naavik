/** A training launch's analyses: the launches analysing it (`/missions?analysing=`), those not ended yet, and their
 * sessions (`/comparisons/summary`, without metrics: an analysis may record none) placed at the checkpoints they
 * analysed. */

import { useEffect, useMemo, useRef } from "react";

import { useDomain } from "../../api/hooks";
import { placeResults } from "./analysisResults";

/** At most this many analysis missions are read. */
const ANALYSES_READ = 200;
/** While analyses are still queued or running, how often they and the
 * results are looked up again (ms). */
const PENDING_REFRESH = 60_000;

/** What is known of the checkpoints a launch's analyses analysed: all they recorded (`read`), nothing yet
 * (`reading`), or nothing as it could not be read (`unreadable`). Only when read does a checkpoint that no analysis
 * names say it was not analysed. */
export type AnalysedReading = "read" | "reading" | "unreadable";

/** The launches analysing `mission` (newest first), those not ended yet,
 * and their sessions placed at the checkpoints they analysed. */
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
    { params: { query: { mission: newestFirst, metrics: false, seed_groups: false } } },
    { enabled: newestFirst.length > 0, refetchInterval: pending.length > 0 ? PENDING_REFRESH : false },
  );
  // An analysis records what it analysed as it ends: once one is found ended, its state and its record are read again
  // (the last one's too, after which nothing is looked up any more).
  const stillPending = useRef<string[]>([]);
  const { refetch: listAgain } = analyses;
  const { refetch: readAgain } = summary;
  useEffect(() => {
    if (!running.data) return;
    const now = running.data.items.map((item) => item.mission);
    const ended = stillPending.current.some((each) => !now.includes(each));
    stillPending.current = now;
    if (!ended) return;
    void listAgain();
    void readAgain();
  }, [running.data, listAgain, readAgain]);
  const placed = useMemo(() => {
    if (!summary.data) return null;
    const oneSessionFile = new Map((analyses.data?.items ?? []).map((item) => [item.mission, item.one_session_file ?? null]));
    return placeResults(summary.data, mission, (analysis) => oneSessionFile.get(analysis) ?? null);
  }, [summary.data, analyses.data, mission]);
  const reading: AnalysedReading = placed || (analyses.data && newestFirst.length === 0) ? "read"
    : analyses.error || summary.error ? "unreadable" : "reading";
  return { analyses, newestFirst, running, pending, summary, placed, reading };
}
