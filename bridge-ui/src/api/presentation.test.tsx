import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "./client";
import { BridgeProvider } from "./hooks";
import { applyCurvesUpdate, type Curves, type CurvesUpdate, detailRange, type LineBucket, useCurves, useExperimentCurves } from "./presentation";
import { fakeBridge, json } from "./testing";

afterEach(cleanup);

function bucket(start: number, mean = start): LineBucket {
  return {
    start, count: 1, nonfinite: 0, mean, low: mean, low_iteration: start, high: mean, high_iteration: start,
    first_value: mean, first_value_iteration: start, last_value: mean, last_value_iteration: start,
  };
}
const bandBucket = (start: number, mean: number) => ({ start, seeds: 1, missing: 0, mean, deviation: null, lowest_mean: mean, highest_mean: mean, low: mean, high: mean });

const SHOWN: Curves = {
  quantity: "loss", bucket_width: 1, first_iteration: null, last_iteration: null, notes: [], cursor: "c1",
  lines: [{ session_id: "a", group: "G", values: 2, nonfinite: 0, buckets: [bucket(1), bucket(2)], removed: [] },
    { session_id: "b", group: "G", values: 1, nonfinite: 0, buckets: [bucket(1)], removed: [] }],
  bands: [{ group: "G", members: 2, buckets: [bandBucket(1, 1), bandBucket(2, 2)], removed: [] }],
};

function update(more: Partial<CurvesUpdate>): CurvesUpdate {
  return { reset: false, curves: null, lines: [], bands: [], notes: ["now"], cursor: "c2", ...more };
}

test("an update replaces and adds the buckets it holds and takes away those it names", () => {
  const applied = applyCurvesUpdate(SHOWN, update({
    lines: [{ session_id: "a", group: "G", values: 3, nonfinite: 0, buckets: [bucket(2, 9), bucket(3)], removed: [] }],
    bands: [{ group: "G", members: 2, buckets: [bandBucket(3, 3)], removed: [2] }],
  }))!;
  expect(applied.lines[0]!.buckets.map((each) => [each.start, each.mean])).toEqual([[1, 1], [2, 9], [3, 3]]);
  expect([applied.lines[0]!.values, applied.lines[1]]).toEqual([3, SHOWN.lines[1]]);       // an unchanged line is as it was
  expect(applied.bands[0]!.buckets.map((each) => each.start)).toEqual([1, 3]);
  expect([applied.bands[0]!.removed, applied.notes, applied.cursor]).toEqual([[], ["now"], "c2"]);
});

test("a reset replaces everything, and without anything shown only a reset applies", () => {
  const anew: Curves = { ...SHOWN, cursor: "c9", lines: [] };
  expect(applyCurvesUpdate(SHOWN, update({ reset: true, curves: anew }))).toBe(anew);
  expect(applyCurvesUpdate(null, update({ reset: true, curves: anew }))).toBe(anew);
  expect(applyCurvesUpdate(null, update({}))).toBeNull();
});

function asked(answer: (url: URL) => Response) {
  const urls: URL[] = [];
  const bridge = fakeBridge((url) => {
    urls.push(url);
    return answer(url);
  });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queries}>
      <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>{children}</BridgeProvider>
    </QueryClientProvider>
  );
  return { urls, wrapper };
}

test("curves are asked for whole, then with their cursor for what changed", async () => {
  const { urls, wrapper } = asked((url) => json(url.searchParams.get("cursor") === null
    ? update({ reset: true, curves: SHOWN, cursor: "c1" })
    : update({ lines: [{ session_id: "b", group: "G", values: 2, nonfinite: 0, buckets: [bucket(2)], removed: [] }] })));
  const { result } = renderHook(() => useCurves({ mission: ["sweep-1"], quantity: "loss" }), { wrapper });
  await waitFor(() => expect(result.current.data?.cursor).toBe("c1"));
  await result.current.refetch();
  await waitFor(() => expect(result.current.data?.cursor).toBe("c2"));
  expect(result.current.data!.lines[1]!.buckets.map((each) => each.start)).toEqual([1, 2]);
  expect(urls.map((url) => [url.pathname, url.searchParams.get("quantity"), url.searchParams.get("cursor")])).toEqual([
    ["/api/v1/presentation/curves", "loss", null], ["/api/v1/presentation/curves", "loss", "c1"]]);
});

test("an experiment's curves are asked for together, each with its own cursor", async () => {
  const { urls, wrapper } = asked((url) => json(url.searchParams.getAll("quantity").map((quantity, index) =>
    update({ reset: true, curves: { ...SHOWN, quantity, cursor: `${quantity}-${url.searchParams.getAll("cursor")[index] || "first"}` } }))));
  const query = { mission: "sweep-1", experiment: "train/a/000", quantity: ["loss", "acc"] };
  const { result } = renderHook(() => useExperimentCurves(query), { wrapper });
  await waitFor(() => expect(result.current.data?.map((each) => each?.cursor)).toEqual(["loss-first", "acc-first"]));
  await result.current.refetch();
  await waitFor(() => expect(result.current.data?.map((each) => each?.cursor)).toEqual(["loss-loss-first", "acc-acc-first"]));
  expect(urls[1]!.searchParams.getAll("cursor")).toEqual(["loss-first", "acc-first"]);
});

test("each update the core serves, applied to the curves shown, gives what asking anew gives", async () => {
  // Written by the core (src/tests/presentation/test_curves_update_fixtures.py) from what the bridge serves.
  const cases = (await import("./fixtures/curves-updates.json")).default as { name: string; shown: Curves; update: CurvesUpdate; anew: Curves }[];
  expect(cases.map((each) => each.name)).toHaveLength(4);
  for (const each of cases) expect([each.name, applyCurvesUpdate(each.shown, each.update)]).toEqual([each.name, each.anew]);
});

test("the detail asked of a range shown is snapped, so small moves and following ask the same", () => {
  const reduced = { bucket_width: 64 } as Curves;
  expect(detailRange(null, reduced)).toBeNull();                                            // everything: the overview is it
  expect(detailRange({ first: 10, last: 20, following: false }, { bucket_width: 1 } as Curves)).toBeNull();   // every value drawn already
  expect(detailRange({ first: 10, last: 20, following: false }, null)).toBeNull();
  // A range 1,000 wide snaps to quarters of 128 (the power of two below 250).
  expect(detailRange({ first: 40_010, last: 41_010, following: false }, reduced)).toEqual({ first_iteration: 39_936, last_iteration: 41_088 });
  expect(detailRange({ first: 40_050, last: 41_050, following: false }, reduced)).toEqual({ first_iteration: 39_936, last_iteration: 41_088 });
  expect(detailRange({ first: 40_010, last: 41_010, following: true }, reduced)).toEqual({ first_iteration: 39_936 });   // to the latest
  expect(detailRange({ first: 0.4, last: 2, following: false }, reduced)).toEqual({ first_iteration: 1, last_iteration: 2 });
});
