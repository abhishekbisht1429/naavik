/** Presentations as the bridge gives them (`naavik.presentation`), and
 * curves kept up to date by asking with their cursor for what changed. */

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useDebounced } from "../ui/debounce";

import type { ApiError } from "./client";
import { get, useBridge } from "./hooks";
import type { Model } from "./models";
import type { paths } from "./schema";

export type Curves = Model<"PresentedCurvesView">;
export type CurvesUpdate = Model<"CurvesUpdateView">;
export type CurveLine = Model<"PresentedLineView">;
export type CurveBand = Model<"PresentedBandView">;
export type LineBucket = Model<"LineBucketView">;
export type Across = Model<"AcrossView">;
export type Quantity = Model<"QuantityView">;
export type RecordedValue = Model<"RecordedValueView">;
export type ValuesCompared = Model<"ValuesComparedView">;
export type ValueLine = Model<"ValueLineView">;
export type ValueOverTraining = Model<"ValueOverTrainingView">;
export type ValueOverSettings = Model<"ValueOverSettingsView">;
export type ValueCells = Model<"ValueCellsView">;
export type AnalysisChart = Model<"AnalysisChartView">;
export type ChartMeasure = Model<"ChartMeasureView">;
export type ChartFields = Model<"ChartFieldsView">;
export type ChartField = Model<"ChartFieldView">;
export type ChartCheck = Model<"ChartCheckView">;
export type ChartOffer = Model<"ChartOfferView">;

interface Bucketed<Bucket extends { start: number }> {
  buckets: Bucket[];
  removed: number[];
}

/** A line or band with the buckets `changed` holds replaced or added and
 * those it names removed. */
function replaced<Bucket extends { start: number }, Shown extends Bucketed<Bucket>>(shown: Shown, changed: Shown | undefined): Shown {
  if (!changed) return shown;
  const buckets = new Map(shown.buckets.filter((bucket) => !changed.removed.includes(bucket.start)).map((bucket) => [bucket.start, bucket]));
  for (const bucket of changed.buckets) buckets.set(bucket.start, bucket);
  return { ...changed, buckets: [...buckets.values()].sort((a, b) => a.start - b.start), removed: [] };
}

/** `shown` brought up to date by `update`: what asking anew would give
 * (the core's `apply_update`). A reset replaces everything; with nothing
 * shown yet only a reset applies. */
export function applyCurvesUpdate(shown: Curves | null, update: CurvesUpdate): Curves | null {
  if (update.reset) return update.curves;
  if (shown === null) return null;
  const lines = new Map(update.lines.map((line) => [line.session_id, line]));
  const bands = new Map(update.bands.map((band) => [band.group, band]));
  return {
    ...shown, notes: update.notes, cursor: update.cursor,
    lines: shown.lines.map((line) => replaced(line, lines.get(line.session_id))),
    bands: shown.bands.map((band) => replaced(band, bands.get(band.group))),
  };
}

type CurvesQuery = NonNullable<paths["/api/v1/presentation/curves"]["get"]["parameters"]["query"]>;
type ExperimentCurvesQuery = NonNullable<paths["/api/v1/presentation/experiment/curves"]["get"]["parameters"]["query"]>;

interface Options {
  /** Asked again this often (ms) for what changed; false: once. */
  refetchInterval?: number | false;
  enabled?: boolean;
  /** How long curves no longer asked for are kept (ms; 0: let go of at once). */
  gcTime?: number;
}

/** The iterations of a range shown to ask in full detail: the start snapped down to a quarter of the
 * range's width (a power of two), so small moves ask the same; the end snapped up the same way, or left
 * open while following, so asking again is an update of what was asked, not a new range. */
export interface DetailRange {
  first_iteration: number;
  last_iteration?: number;
}

export function detailRange(shown: { first: number; last: number; following: boolean } | null, overview: Curves | null | undefined): DetailRange | null {
  if (shown === null || !overview || overview.bucket_width <= 1) return null;
  const quarter = 2 ** Math.floor(Math.log2(Math.max(1, (shown.last - shown.first) / 4)));
  const first = Math.max(1, Math.floor(shown.first / quarter) * quarter);
  return shown.following ? { first_iteration: first } : { first_iteration: first, last_iteration: Math.max(first, Math.ceil(shown.last / quarter) * quarter) };
}

/** How long the range looked at stays the same before its detail is asked for. */
export const SETTLED_MS = 400;

/** The range a figure of `overview` shows (given to its `onShown`), once it has settled, as the detail
 * to ask for (null: none, the overview shows every value there). */
export function useCurvesShown(overview: Curves | null | undefined) {
  const [looked, setLooked] = useState<{ first: number; last: number; following: boolean } | null>(null);
  const settled = useDebounced(looked, SETTLED_MS);
  return { detail: detailRange(settled, overview), onShown: setLooked };
}

/** The curves of `query` (a quantity of the sessions compared), kept up to
 * date: each asking after the first sends the cursor of what is shown and
 * applies the answer. */
export function useCurves(query: Omit<CurvesQuery, "cursor">, options: Options = {}) {
  const { client } = useBridge();
  const queries = useQueryClient();
  const key = ["/api/v1/presentation/curves", query];
  return useQuery<Curves | null, ApiError>({
    queryKey: key,
    queryFn: async () => {
      const shown = queries.getQueryData<Curves | null>(key) ?? null;
      const update = await get(client, "/api/v1/presentation/curves", { params: { query: { ...query, cursor: shown?.cursor } } });
      return applyCurvesUpdate(shown, update);
    },
    ...options,
  });
}

/** One experiment's curves of several quantities, read on its host and
 * kept up to date the same way: by quantity, in the order asked. */
export function useExperimentCurves(query: Omit<ExperimentCurvesQuery, "cursor">, options: Options = {}) {
  const { client } = useBridge();
  const queries = useQueryClient();
  const key = ["/api/v1/presentation/experiment/curves", query];
  return useQuery<(Curves | null)[], ApiError>({
    queryKey: key,
    queryFn: async () => {
      const shown = queries.getQueryData<(Curves | null)[]>(key) ?? [];
      const updates = await get(client, "/api/v1/presentation/experiment/curves", {
        params: { query: { ...query, cursor: query.quantity.map((_, index) => shown[index]?.cursor ?? "") } },
      });
      return updates.map((update, index) => applyCurvesUpdate(shown[index] ?? null, update));
    },
    ...options,
  });
}
