/** The analyses of a training's checkpoints, as the bridge presents them
 * (`naavik.presentation`'s analysis presentations), asked as the results
 * page asks: only what is on screen (`enabled`), 300 ms after the last
 * change (a control moved quickly sends one request), the answer of one a
 * newer request replaced dropped (its fetch aborted), the last answer kept
 * on screen while the next is read, and asked again only while the
 * analyses still run. */

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { useDebounced } from "../ui/debounce";

import type { ApiError } from "./client";
import { get, type GetInit, useBridge } from "./hooks";
import type { Model } from "./models";

export type AnalysisQuantities = Model<"AnalysisQuantitiesView">;
export type AnalysisQuantity = Model<"AnalysisQuantityView">;
export type AnalysedRun = Model<"AnalysedRunView">;
export type AnalysisSetting = Model<"AnalysisSettingView">;
export type AnalysisValues = Model<"AnalysisValuesView">;
export type AnalysisCell = Model<"AnalysisCellView">;

/** How long after the last change a request is sent (ms). */
export const ASK_AFTER_MS = 300;
/** While analyses still run, how often what is shown is asked again (ms). */
export const RUNNING_REFRESH_MS = 60_000;
/** A request taking longer than this says what it reads (ms). */
export const SLOW_AFTER_MS = 1_000;

export type AnalysisPath =
  | "/api/v1/presentation/analysis/quantities"
  | "/api/v1/presentation/analysis/values"
  | "/api/v1/presentation/analysis/across-checkpoints"
  | "/api/v1/presentation/analysis/over-training"
  | "/api/v1/presentation/analysis/change"
  | "/api/v1/presentation/analysis/over-settings"
  | "/api/v1/presentation/analysis/against";

export interface AskedAs {
  /** Asked only while true (on screen). */
  enabled?: boolean;
  /** The analyses still run: asked again every minute. */
  running?: boolean;
}

/** `path` asked with `init`, as the results page asks (see above). `waiting`: a change not yet answered
 * (the answer shown is an earlier one's); `slow`: waiting for longer than a second. */
export function useAnalysis<P extends AnalysisPath>(path: P, init: GetInit<P>, { enabled = true, running = false }: AskedAs = {}) {
  const { client } = useBridge();
  const asked = JSON.stringify(init);
  const settled = useDebounced(asked, ASK_AFTER_MS);
  const query = useQuery({
    queryKey: [path, settled],
    queryFn: ({ signal }) => get(client, path, { ...(JSON.parse(settled) as GetInit<P>), signal }),
    // Only ever the current choice: one arriving while not asked (or changed since) waits as any change does.
    enabled: enabled && settled === asked,
    placeholderData: keepPreviousData,
    refetchInterval: running ? RUNNING_REFRESH_MS : false,
    staleTime: running ? 0 : Infinity,
  });
  const waiting = enabled && (settled !== asked || query.isPlaceholderData || query.isPending);
  const slow = useLasting((waiting && query.fetchStatus !== "idle") || settled !== asked, SLOW_AFTER_MS);
  return { ...query, data: query.data, error: query.error as ApiError | null, waiting, slow };
}

/** Whether `on` has been true for `ms` without a break. */
export function useLasting(on: boolean, ms: number): boolean {
  const [lasted, setLasted] = useState(false);
  useEffect(() => {
    setLasted(false);
    if (!on) return undefined;
    const timer = setTimeout(() => setLasted(true), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return on && lasted;
}
