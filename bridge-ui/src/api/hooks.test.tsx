import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, test } from "vitest";

import { bridgeClient } from "./client";
import { BridgeProvider, CHANGED_CHANNEL, markChanged, useBridge, useChangedElsewhere, useDomain, useDomainChange, usePaged, useStream } from "./hooks";
import type { StreamBatch } from "./stream";
import { type Answer, event, eventStream, fakeBridge, json, message, scriptedFetch } from "./testing";

function bridgeWith(answers: Answer[]) {
  const { fetcher, asked } = scriptedFetch(answers);
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queries}>
      <BridgeProvider bridge={{ client: bridgeClient("t", fetcher), token: "t", fetcher }}>{children}</BridgeProvider>
    </QueryClientProvider>
  );
  return { wrapper, asked };
}

function run(id: string) {
  return { run_id: id, started: "2026-11-27T00:00:00Z", host: null, state: "finished", code: null, launch: null };
}

test("useDomain gives a route's answer, or its error", async () => {
  const { wrapper } = bridgeWith([
    json({ naavik_version: "1", api_version: 1, repository: "/r" }),
    json({ code: "not_found", message: "no run 7", problems: [] }, 404),
  ]);
  const meta = renderHook(() => useDomain("/api/v1/meta", {}), { wrapper });
  await waitFor(() => expect(meta.result.current.data?.repository).toBe("/r"));
  const missing = renderHook(() => useDomain("/api/v1/runs/{run}", { params: { path: { run: "7" } } }), { wrapper });
  await waitFor(() => expect(missing.result.current.error?.code).toBe("not_found"));
});

test("usePaged asks for the next page by its cursor", async () => {
  const { wrapper, asked } = bridgeWith([
    json({ items: [run("a"), run("b")], next_cursor: "after-b", registry: "/runs", problems: [] }),
    json({ items: [run("c")], next_cursor: null, registry: "/runs", problems: [] }),
  ]);
  const { result } = renderHook(() => usePaged("/api/v1/runs", { params: { query: { limit: 2 } } }), { wrapper });
  await waitFor(() => expect(result.current.items.map((item) => item.run_id)).toEqual(["a", "b"]));
  expect(result.current.hasNextPage).toBe(true);
  await act(() => result.current.more());
  await waitFor(() => expect(result.current.items.map((item) => item.run_id)).toEqual(["a", "b", "c"]));
  expect(result.current.hasNextPage).toBe(false);
  expect(new URL(asked[1]!.url).searchParams.get("cursor")).toBe("after-b");
  expect(new URL(asked[1]!.url).searchParams.get("limit")).toBe("2");
});

const types = (state: string[], batch: StreamBatch) =>
  batch.reset ? batch.events.map((item) => item.type) : [...state, ...batch.events.map((item) => item.type)];

test("useStream folds a stream's events", async () => {
  const { wrapper } = bridgeWith([
    eventStream(
      message("events", "c1", { events: [event("a", 1), event("b", 2)], reset: false }),
      message("events", "c2", { events: [event("c", 3)], reset: false }),
      message("end", "c2", {}),
    ),
  ]);
  const { result } = renderHook(() => useStream("/s", types, [] as string[]), { wrapper });
  await waitFor(() => expect(result.current.ended).toBe(true));
  expect(result.current.state).toEqual(["a", "b", "c"]);
  expect(result.current.error).toBeNull();
});

test("useStream asks again for what does not exist yet, and starts over for another stream", async () => {
  const { wrapper, asked } = bridgeWith([
    json({ code: "not_found", message: "not started yet", problems: [] }, 404),
    eventStream(message("events", "c1", { events: [event("a", 1)], reset: false }), message("end", "c1", {})),
    eventStream(message("events", "d1", { events: [event("z", 1)], reset: false }), message("end", "d1", {})),
  ]);
  const { result, rerender } = renderHook(({ url }) => useStream(url, types, [] as string[], 300), {
    wrapper,
    initialProps: { url: "/s" },
  });
  await waitFor(() => expect(result.current.error?.code).toBe("not_found"));
  await waitFor(() => expect(result.current.state).toEqual(["a"]));
  expect(result.current.error).toBeNull();
  rerender({ url: "/other" });
  await waitFor(() => expect(result.current.state).toEqual(["z"]));
  expect(asked.map((request) => new URL(request.url, "http://x").pathname)).toEqual(["/s", "/s", "/other"]);
});

test("useStream asks again for what was not found only while it is told to", async () => {
  const { wrapper, asked } = bridgeWith([
    json({ code: "not_found", message: "not started", problems: [] }, 404),
    eventStream(message("events", "c1", { events: [event("a", 1)], reset: false }), message("end", "c1", {})),
  ]);
  const { result, rerender } = renderHook(({ retry }) => useStream("/s", types, [] as string[], retry), {
    wrapper,
    initialProps: { retry: null as number | null },
  });
  await waitFor(() => expect(result.current.error?.code).toBe("not_found"));
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(asked).toHaveLength(1);
  rerender({ retry: 20 });
  await waitFor(() => expect(result.current.state).toEqual(["a"]));
  expect(asked).toHaveLength(2);
});

test("useStream without an address opens nothing", () => {
  const { wrapper, asked } = bridgeWith([]);
  const { result } = renderHook(() => useStream(null, types, ["kept"]), { wrapper });
  expect(result.current.state).toEqual(["kept"]);
  expect(asked).toHaveLength(0);
});

test("the hooks need the bridge's provider", () => {
  expect(() => renderHook(() => useBridge())).toThrow(/BridgeProvider/);
});

test("useStream shown again starts from what it had, and asks only for what came after", async () => {
  const { wrapper, asked } = bridgeWith([
    eventStream(message("events", "c1", { events: [event("a", 1), event("b", 2)], reset: false })),
    eventStream(message("events", "d1", { events: [event("z", 1)], reset: false }), message("end", "d1", {})),
    eventStream(message("events", "c2", { events: [event("c", 3)], reset: false }), message("end", "c2", {})),
  ]);
  const { result, rerender } = renderHook(({ url }) => useStream(url, types, [] as string[]), {
    wrapper,
    initialProps: { url: "/s" },
  });
  await waitFor(() => expect(result.current.state).toEqual(["a", "b"]));
  rerender({ url: "/other" });
  await waitFor(() => expect(result.current.state).toEqual(["z"]));
  rerender({ url: "/s" });
  expect(result.current.state).toEqual(["a", "b"]);
  await waitFor(() => expect(result.current.ended).toBe(true));
  expect(result.current.state).toEqual(["a", "b", "c"]);
  expect(asked.map((request) => request.headers.get("Last-Event-ID"))).toEqual([null, null, "c1"]);
});

test("useStream folded another way starts over", async () => {
  const { wrapper, asked } = bridgeWith([
    eventStream(message("events", "c1", { events: [event("a", 1)], reset: false }), message("end", "c1", {})),
    eventStream(message("end", "d0", {})),
    eventStream(message("events", "c1", { events: [event("a", 1)], reset: false }), message("end", "c1", {})),
  ]);
  const counted = (state: string[], batch: StreamBatch) => [...state, `${batch.events.length} events`];
  const { result, rerender } = renderHook(({ url, fold }) => useStream(url, fold, [] as string[]), {
    wrapper,
    initialProps: { url: "/s", fold: types },
  });
  await waitFor(() => expect(result.current.state).toEqual(["a"]));
  rerender({ url: "/other", fold: types });
  await waitFor(() => expect(result.current.ended).toBe(true));
  rerender({ url: "/s", fold: counted });
  expect(result.current.state).toEqual([]);
  await waitFor(() => expect(result.current.state).toEqual(["1 events"]));
  expect(asked.map((request) => request.headers.get("Last-Event-ID"))).toEqual([null, null, null]);
});

test("after a change the graph the frame shows is read again at once; what pages show, when next shown", async () => {
  const { fetcher, asked } = fakeBridge((url) => json(url.pathname.includes("/graphs/")
    ? { kinds: [], relations: [], problems: [], nodes: [], edges: [] }
    : { items: [], next_cursor: null }));
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queries}>
      <BridgeProvider bridge={{ client: bridgeClient("t", fetcher), token: "t", fetcher }}>{children}</BridgeProvider>
    </QueryClientProvider>
  );
  const times = (path: string) => asked.filter((url) => url.pathname === path).length;
  const graph = renderHook(() => useDomain("/api/v1/graphs/file-and-launch", {}), { wrapper });
  const missions = renderHook(() => useDomain("/api/v1/missions", {}), { wrapper });
  await waitFor(() => expect(graph.result.current.data && missions.result.current.data).toBeTruthy());
  expect([times("/api/v1/graphs/file-and-launch"), times("/api/v1/missions")]).toEqual([1, 1]);

  await act(() => markChanged(queries));
  expect(times("/api/v1/graphs/file-and-launch")).toBe(2);
  expect(times("/api/v1/missions")).toBe(1);
  expect(missions.result.current.isStale).toBe(true);
  missions.unmount();
  renderHook(() => useDomain("/api/v1/missions", {}), { wrapper });
  await waitFor(() => expect(times("/api/v1/missions")).toBe(2));
});

test("a change is done once the bridge answers it, not once the frame's graph is read again", async () => {
  let graphs = 0;
  const { fetcher } = fakeBridge((url) => {
    if (!url.pathname.includes("/graphs/")) return json(null);
    graphs += 1;
    // The graph read again after the change never answers.
    return graphs === 1 ? json({ kinds: [], relations: [], problems: [], nodes: [], edges: [] }) : new Promise<Response>(() => {});
  });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queries}>
      <BridgeProvider bridge={{ client: bridgeClient("t", fetcher), token: "t", fetcher }}>{children}</BridgeProvider>
    </QueryClientProvider>
  );
  const graph = renderHook(() => useDomain("/api/v1/graphs/file-and-launch", {}), { wrapper });
  await waitFor(() => expect(graph.result.current.data).toBeTruthy());
  const change = renderHook(() => useDomainChange("/api/v1/config-versions/restore"), { wrapper });
  const done: string[] = [];
  act(() => change.result.current.mutate({ kind: "session-configs", version: "v1" }, { onSuccess: () => done.push("restored") }));
  await waitFor(() => expect(done).toEqual(["restored"]));
  expect(graphs).toBe(2);
});

test("an answer asked for before a change is not taken as the newest: it is asked for again", async () => {
  // The first answer to each is held back until let go: it is still on its way when something changes.
  const held: (() => void)[] = [];
  const asked: string[] = [];
  const fetcher = (async (input: RequestInfo | URL) => {
    const path = new URL(input instanceof Request ? input.url : String(input), window.location.origin).pathname;
    const nth = asked.filter((each) => each === path).length;
    asked.push(path);
    if (nth === 0) await new Promise<void>((letGo) => held.push(letGo));
    return json({ warnings: [], items: [{ mission: nth === 0 ? "before" : "after" }], next_cursor: null });
  }) as typeof fetch;
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queries}>
      <BridgeProvider bridge={{ client: bridgeClient("t", fetcher), token: "t", fetcher }}>{children}</BridgeProvider>
    </QueryClientProvider>
  );
  const times = (path: string) => asked.filter((each) => each === path).length;
  const said = (hook: { result: { current: { data?: unknown } } }) => (hook.result.current.data as { items: { mission: string }[] } | undefined)?.items[0]?.mission;
  // One is shown while it is asked for; the other was, and is not any more (its page was left).
  const shown = renderHook(() => useDomain("/api/v1/missions", {}), { wrapper });
  const left = renderHook(() => useDomain("/api/v1/launched-files", {}), { wrapper });
  await waitFor(() => expect(held).toHaveLength(2));
  left.unmount();

  await act(() => markChanged(queries));
  held.forEach((letGo) => letGo());
  // What is shown was asked for again, and says what is so after the change.
  await waitFor(() => expect(said(shown)).toBe("after"));
  expect(times("/api/v1/missions")).toBe(2);
  // What is not shown kept nothing of before the change: shown again, it asks, however fresh an answer would be.
  const again = renderHook(() => useDomain("/api/v1/launched-files", {}), { wrapper });
  await waitFor(() => expect(said(again)).toBe("after"));
  expect(times("/api/v1/launched-files")).toBe(2);
});

test.skipIf(typeof BroadcastChannel === "undefined")("a change made in another tab of the control room is asked for again here, and one made here is told to the others", async () => {
  let launches = ["a", "b"];
  const { fetcher } = fakeBridge(() => json({ warnings: [], items: launches.map((mission) => ({ mission })), next_cursor: null }));
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queries}>
      <BridgeProvider bridge={{ client: bridgeClient("t", fetcher), token: "t", fetcher }}>{children}</BridgeProvider>
    </QueryClientProvider>
  );
  const page = renderHook(() => {
    useChangedElsewhere();
    return useDomain("/api/v1/missions", {});
  }, { wrapper });
  const listed = () => (page.result.current.data as { items: { mission: string }[] } | undefined)?.items.map((item) => item.mission);
  await waitFor(() => expect(listed()).toEqual(["a", "b"]));

  // Another tab deletes a launch and says something changed: this page, left open, shows it gone.
  const other = new BroadcastChannel(CHANGED_CHANNEL);
  const heard: unknown[] = [];
  other.onmessage = (event) => heard.push(event.data);
  launches = ["b"];
  other.postMessage({ from: "another tab" });
  await waitFor(() => expect(listed()).toEqual(["b"]));

  // A change made here is told to the others.
  await act(() => markChanged(queries));
  await waitFor(() => expect(heard).toHaveLength(1));
  other.close();
  page.unmount();
});
