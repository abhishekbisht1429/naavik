import { describe, expect, test, vi } from "vitest";

import { openStream, ServerSentEvents, type StreamBatch, streamUrl } from "./stream";
import { event, eventStream, json, message, scriptedFetch } from "./testing";

describe("ServerSentEvents", () => {
  test("messages are read across the pieces they arrive in", () => {
    const parser = new ServerSentEvents();
    expect(parser.push("id: a\nevent: ev")).toEqual([]);
    expect(parser.push('ents\ndata: {"x":1}\n\n: waiting\n\nid: b\r\ndata: one\r\ndata: two\r\n\r\n')).toEqual([
      { id: "a", kind: "events", data: '{"x":1}' },
      { id: "b", kind: "message", data: "one\ntwo" },
    ]);
  });

  test("a field without a value is empty", () => {
    expect(new ServerSentEvents().push("event: end\ndata\n\n")).toEqual([{ id: null, kind: "end", data: "" }]);
  });
});

test("a stream's address has its path and query filled in", () => {
  const url = streamUrl("/api/v1/missions/{mission}/experiments/{experiment}/output", {
    path: { mission: "m 1", experiment: "probes/frozen/001" },
    query: { tail: 1024, attempt: undefined },
  });
  expect(url).toBe("/api/v1/missions/m%201/experiments/probes%2Ffrozen%2F001/output?tail=1024");
  expect(streamUrl("/api/v1/missions/{mission}/events", { path: { mission: "m" } })).toBe("/api/v1/missions/m/events");
});

function collect() {
  const batches: [StreamBatch, string][] = [];
  return { batches, onBatch: (batch: StreamBatch, cursor: string) => batches.push([batch, cursor]) };
}

test("batches arrive with their cursors, and the stream ends when told", async () => {
  const { fetcher, asked } = scriptedFetch([
    eventStream(
      message("events", "c1", { events: [event("a", 1)], reset: false }),
      ": waiting\n\n",
      message("events", "c2", { events: [event("b", 2)], reset: true }),
      message("end", "c2", {}),
    ),
  ]);
  const { batches, onBatch } = collect();
  const ended = new Promise<void>((resolve) => openStream({ url: "/s", token: "t", fetcher, onBatch, onEnd: resolve }));
  await ended;
  expect(batches.map(([batch, cursor]) => [batch.events[0]?.type, batch.reset, cursor])).toEqual([
    ["a", false, "c1"],
    ["b", true, "c2"],
  ]);
  expect(asked[0]?.headers.get("authorization")).toBe("Bearer t");
  expect(asked[0]?.headers.get("last-event-id")).toBeNull();
});

test("a cut stream is opened again after its last cursor", async () => {
  const { fetcher, asked } = scriptedFetch([
    eventStream(message("events", "c1", { events: [event("a", 1)], reset: false })), // cut here
    new TypeError("network down"),
    eventStream(message("events", "c2", { events: [event("b", 2)], reset: false }), message("end", "c2", {})),
  ]);
  const { batches, onBatch } = collect();
  const onDrop = vi.fn();
  await new Promise<void>((resolve) =>
    openStream({ url: "/s", token: null, cursor: "c0", fetcher, onBatch, onDrop, onEnd: resolve, retryDelays: [0] }),
  );
  expect(asked.map((request) => request.headers.get("last-event-id"))).toEqual(["c0", "c1", "c1"]);
  expect(batches.map(([, cursor]) => cursor)).toEqual(["c1", "c2"]);
  expect(onDrop).toHaveBeenCalledTimes(2);
  expect(onDrop.mock.calls[1]?.[0]).toMatchObject({ code: "bridge_unreachable" });
});

test("a message the page cannot read is said as such, and the stream goes on after it", async () => {
  const { fetcher, asked } = scriptedFetch([
    eventStream('id: c1\nevent: events\ndata: {"events":[{"loss":NaN}],"reset":false}\n\n'),
    eventStream(message("events", "c2", { events: [event("b", 2)], reset: false }), message("end", "c2", {})),
  ]);
  const { batches, onBatch } = collect();
  const onDrop = vi.fn();
  const onError = vi.fn();
  await new Promise<void>((resolve) =>
    openStream({ url: "/s", token: null, cursor: "c0", fetcher, onBatch, onDrop, onError, onEnd: resolve, retryDelays: [0] }),
  );
  expect(onError).not.toHaveBeenCalled();
  const said = onDrop.mock.calls[0]?.[0] as { code: string; message: string };
  expect(said.code).toBe("unreadable_message");
  expect(said.message).toMatch(/^the bridge sent a stream message this page cannot read \(.+\); its events were skipped$/);
  expect(said.message).not.toMatch(/cannot be reached/);
  expect(asked.map((request) => request.headers.get("last-event-id"))).toEqual(["c0", "c1"]);   // on after it
  expect(batches.map(([, cursor]) => cursor)).toEqual(["c2"]);
});

test("a stream the bridge refuses is reported, not retried", async () => {
  const { fetcher, asked } = scriptedFetch([json({ code: "not_found", message: "not yet", problems: [] }, 404)]);
  const error = await new Promise((resolve) =>
    openStream({ url: "/s", token: null, fetcher, onBatch: () => {}, onError: resolve, retryDelays: [0] }),
  );
  expect(error).toMatchObject({ status: 404, code: "not_found" });
  expect(asked).toHaveLength(1);
});

test("a closed stream asks no more", async () => {
  const { fetcher, asked } = scriptedFetch([]); // the first answer never comes
  const onError = vi.fn();
  const close = openStream({ url: "/s", token: null, fetcher, onBatch: () => {}, onError, retryDelays: [0] });
  await Promise.resolve();
  close();
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(asked).toHaveLength(1);
  expect(onError).not.toHaveBeenCalled();
});

/** The `error` message a bridge ends a started stream with (it has no cursor). */
function failure(status: number, code: string, text: string): string {
  return `event: error\ndata: ${JSON.stringify({ status, code, message: text, problems: [] })}\n\n`;
}

test("a stream the bridge ends with an error is reported with it, not retried", async () => {
  const { fetcher, asked } = scriptedFetch([
    eventStream(message("events", "c1", { events: [event("a", 1)], reset: false }), failure(400, "failed", "the file is gone")),
  ]);
  const { batches, onBatch } = collect();
  const error = await new Promise<{ status: number; code: string; message: string }>((resolve) =>
    openStream({ url: "/s", token: null, fetcher, onBatch, onError: resolve, retryDelays: [0] }),
  );
  expect([error.status, error.code, error.message]).toEqual([400, "failed", "the file is gone"]);
  expect(batches.map(([, cursor]) => cursor)).toEqual(["c1"]);
  expect(asked).toHaveLength(1);
});

test("a host that does not answer is asked again after the last cursor, as a cut stream is", async () => {
  const { fetcher, asked } = scriptedFetch([
    eventStream(message("events", "c1", { events: [event("a", 1)], reset: false }),
      failure(502, "host_unreachable", "cannot reach the cluster over SSH")),
    json({ code: "host_unreachable", message: "cannot reach the cluster over SSH", problems: [] }, 502),
    eventStream(message("events", "c2", { events: [event("b", 2)], reset: false }), message("end", "c2", {})),
  ]);
  const { batches, onBatch } = collect();
  const drops: string[] = [];
  await new Promise<void>((resolve) =>
    openStream({ url: "/s", token: null, fetcher, onBatch, onEnd: resolve, retryDelays: [0],
      onDrop: (error) => drops.push(error.code), onError: () => resolve() }),
  );
  expect(batches.map(([, cursor]) => cursor)).toEqual(["c1", "c2"]);
  expect(drops).toEqual(["host_unreachable", "host_unreachable"]);
  expect(asked.map((request) => request.headers.get("Last-Event-ID"))).toEqual([null, "c1", "c1"]);
});
