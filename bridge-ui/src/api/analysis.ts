/** The analyses of a training's checkpoints, as the bridge presents them
 * (`naavik.presentation`'s analysis presentations), asked as the results
 * page asks: only what is on screen (`enabled`), 300 ms after the last
 * change (a control moved quickly sends one request), the answer of one a
 * newer request replaced dropped (its fetch aborted), the last answer kept
 * on screen while the next is read, and asked again only while the
 * analyses still run. Those of only some checkpoints (`checkpoints`), and
 * a chart (`body`), are asked by POST, in its body. */

import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { useDebounced } from "../ui/debounce";

import type { ApiError } from "./client";
import { get, type GetInit, post, useBridge } from "./hooks";
import type { Model } from "./models";

export type AnalysisQuantities = Model<"AnalysisQuantitiesView">;
export type AnalysisQuantity = Model<"AnalysisQuantityView">;
export type AnalysedRun = Model<"AnalysedRunView">;
export type AnalysisSetting = Model<"AnalysisSettingView">;
export type AnalysisValues = Model<"AnalysisValuesView">;
export type AnalysisCell = Model<"AnalysisCellView">;
/** A checkpoint as one analysis analysed it: its training run's launch and experiment, its iteration, and the
 * analysis's own settings (as `analysed_with` gives them). */
export type AnalysedCheckpoint = Model<"AnalysedCheckpoint">;
/** What a slot of a chart holds, as `/presentation/chart-check` and `/presentation/analysis/chart` take it: a
 * coordinate by name, or a measure. */
export type ChartPick = Model<"ChartPick">;
export type ChartMeasureAsked = Model<"ChartMeasure">;

/** How long after the last change a request is sent (ms). */
export const ASK_AFTER_MS = 300;
/** While analyses still run, how often what is shown is asked again (ms). */
export const RUNNING_REFRESH_MS = 60_000;
/** A request taking longer than this says what it reads (ms). */
export const SLOW_AFTER_MS = 1_000;

export type AnalysisPath =
  | "/api/v1/presentation/analysis/quantities"
  | "/api/v1/presentation/analysis/values"
  | "/api/v1/presentation/analysis/chart"
  | "/api/v1/presentation/analysis/chart-fields"
  | "/api/v1/presentation/experiment/chart";

export interface AskedAs {
  /** Asked only while true (on screen). */
  enabled?: boolean;
  /** The analyses still run: asked again every minute. */
  running?: boolean;
  /** Only the analyses of these checkpoints (left out: every one); not for the quantities measured. */
  checkpoints?: readonly AnalysedCheckpoint[];
  /** What a route asked by POST takes in its body besides the checkpoints (a chart's measures): asked by POST. */
  body?: object;
}

/** What a request sends besides its address, and what it is known by: the same however it is asked. */
function askedOf(init: object | undefined, body: object | undefined, checkpoints: readonly AnalysedCheckpoint[] | undefined): string {
  const sent = checkpoints === undefined && body === undefined ? undefined : { ...body, ...(checkpoints !== undefined && { checkpoints }) };
  return JSON.stringify(sent === undefined ? init : { ...init, body: sent });
}

/** The query of `path` asked with `settled` (`askedOf`). */
function queryOf<P extends AnalysisPath>(client: ReturnType<typeof useBridge>["client"], path: P, settled: string, running: boolean) {
  return {
    queryKey: [path, settled],
    queryFn: ({ signal }: { signal: AbortSignal }) => {
      const sent = { ...(JSON.parse(settled) as GetInit<P> & { body?: unknown }), signal };
      if (sent.body === undefined) return get(client, path, sent);
      if (path === "/api/v1/presentation/analysis/quantities" || path === "/api/v1/presentation/analysis/chart-fields") {
        throw new Error("what the analyses measured is of every checkpoint");
      }
      return post(client, path as Exclude<P, "/api/v1/presentation/analysis/quantities" | "/api/v1/presentation/analysis/chart-fields">, sent) as unknown as ReturnType<typeof get<P>>;
    },
    refetchInterval: running ? RUNNING_REFRESH_MS : (false as const),
    staleTime: running ? 0 : Infinity,
  };
}

/** `path` asked once per body of `bodies`, together, each as `useAnalysis` asks one (and answered by its answer where
 * the same is already asked): the answers in the bodies' order. */
export function useAnalysisEach<P extends AnalysisPath>(path: P, init: GetInit<P>, bodies: readonly object[],
  { running = false, checkpoints }: Pick<AskedAs, "running" | "checkpoints"> = {}) {
  const { client } = useBridge();
  const settled = useDebounced(JSON.stringify(bodies.map((body) => askedOf(init, body, checkpoints))), ASK_AFTER_MS);
  return useQueries({ queries: (JSON.parse(settled) as string[]).map((asked) => queryOf(client, path, asked, running)) });
}

/** `path` asked with `init`, as the results page asks (see above). `waiting`: a change not yet answered
 * (the answer shown is an earlier one's); `slow`: waiting for longer than a second. */
export function useAnalysis<P extends AnalysisPath>(path: P, init: GetInit<P>,
  { enabled = true, running = false, checkpoints, body }: AskedAs = {}) {
  const { client } = useBridge();
  const asked = askedOf(init, body, checkpoints);
  const settled = useDebounced(asked, ASK_AFTER_MS);
  const query = useQuery({
    ...queryOf(client, path, settled, running),
    // Only ever the current choice: one arriving while not asked (or changed since) waits as any change does.
    enabled: enabled && settled === asked,
    placeholderData: keepPreviousData,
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
