/** Presentations as the bridge gives them (`naavik.presentation`), and
 * curves kept up to date by asking with their cursor for what changed. */

import { useQuery, useQueryClient } from "@tanstack/react-query";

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
