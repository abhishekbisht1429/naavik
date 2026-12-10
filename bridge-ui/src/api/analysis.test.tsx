import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, test } from "vitest";

import { useAnalysis } from "./analysis";
import { bridgeClient } from "./client";
import { BridgeProvider } from "./hooks";
import { json } from "./testing";

afterEach(cleanup);

/** A bridge answering each quantity's values at once, except those in `held`: never; the requests seen
 * (by quantity) and each one's abort signal. */
function bridge(held: string[] = []) {
  const asked: { quantity: string; signal: AbortSignal }[] = [];
  const fetcher = (async (input: RequestInfo | URL) => {
    const request = input as Request;
    const quantity = new URL(request.url).searchParams.get("quantity")!;
    asked.push({ quantity, signal: request.signal });
    if (held.includes(quantity)) return new Promise<Response>(() => {});
    return json({ quantity, field: "mean", role: "sample", repeats: "newest", axis: null, cells: [], notes: [] });
  }) as typeof fetch;
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queries}>
      <BridgeProvider bridge={{ client: bridgeClient("t", fetcher), token: "t", fetcher }}>{children}</BridgeProvider>
    </QueryClientProvider>
  );
  return { asked, wrapper };
}

const values = (quantity: string) => ({ params: { query: { mission: ["probe-1"], quantity } } });

test("controls moved quickly send one request, the last; meanwhile the earlier answer stays shown", async () => {
  const { asked, wrapper } = bridge();
  const { result, rerender } = renderHook(({ quantity }) => useAnalysis("/api/v1/presentation/analysis/values", values(quantity)),
    { wrapper, initialProps: { quantity: "acc" } });
  await waitFor(() => expect(result.current.data?.quantity).toBe("acc"));                  // the first is asked at once
  expect(result.current.waiting).toBe(false);
  rerender({ quantity: "loss" });
  rerender({ quantity: "norm" });
  expect([result.current.data?.quantity, result.current.waiting]).toEqual(["acc", true]);
  await waitFor(() => expect(result.current.data?.quantity).toBe("norm"));
  expect(asked.map((each) => each.quantity)).toEqual(["acc", "norm"]);
  expect([result.current.waiting, result.current.slow]).toEqual([false, false]);
});

test("a request a newer one replaced is aborted, and one not on screen is not sent", async () => {
  const { asked, wrapper } = bridge(["acc"]);
  const { result, rerender } = renderHook(({ quantity, enabled }) => useAnalysis("/api/v1/presentation/analysis/values", values(quantity), { enabled }),
    { wrapper, initialProps: { quantity: "acc", enabled: true } });
  await waitFor(() => expect(asked).toHaveLength(1));
  rerender({ quantity: "loss", enabled: true });
  await waitFor(() => expect(result.current.data?.quantity).toBe("loss"));
  expect(asked[0]!.signal.aborted).toBe(true);
  rerender({ quantity: "norm", enabled: false });
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(asked.map((each) => each.quantity)).toEqual(["acc", "loss"]);
});

test("a request still unanswered after a second is said to be slow", async () => {
  const { wrapper } = bridge(["acc"]);
  const { result } = renderHook(() => useAnalysis("/api/v1/presentation/analysis/values", values("acc")), { wrapper });
  expect(result.current.slow).toBe(false);
  await waitFor(() => expect(result.current.slow).toBe(true), { timeout: 2000 });
  expect(result.current.waiting).toBe(true);
});
