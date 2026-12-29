/**
 * The bridge's streams (server-sent events), read with fetch: an
 * EventSource cannot send the token header. A dropped connection is
 * reopened after the last cursor (`Last-Event-ID`), so no event is
 * missed or repeated. An error the bridge answers, when the stream opens
 * or as its `error` message once it has started, is not retried here,
 * unless a host did not answer (`host_unreachable`): that is retried as a
 * dropped connection is. A message the page cannot read (`unreadable_message`)
 * is said, and the stream goes on after it.
 */

import { ApiError, authorization, errorOf, unreachable } from "./client";
import type { components, paths } from "./schema";

export type StreamedEvent = components["schemas"]["StreamedEvent"];

/** One read of a stream: its events, and whether the place asked for was
 * beyond what the store keeps (`reset`: what came before is gone). */
export interface StreamBatch {
  events: StreamedEvent[];
  reset: boolean;
}

/** What a stream writes for a number JSON cannot hold (a loss gone NaN), read back. */
const NOT_FINITE: Record<string, number> = { NaN: Number.NaN, Infinity: Number.POSITIVE_INFINITY, "-Infinity": Number.NEGATIVE_INFINITY };

/** A number a stream sent: as written, or one JSON cannot hold, written as its name ("NaN", "Infinity",
 * "-Infinity"); null for anything else (null: not recorded). Read where a number is expected, never on
 * the whole message: a text that says "NaN" stays a text. */
export function streamedNumber(value: unknown): number | null {
  if (typeof value === "number") return value;
  return typeof value === "string" && Object.hasOwn(NOT_FINITE, value) ? NOT_FINITE[value]! : null;
}

/** One server-sent event. */
export interface ServerSentEvent {
  id: string | null;
  kind: string;
  data: string;
}

/** Server-sent events from text as it arrives, in pieces of any size. */
export class ServerSentEvents {
  private pending = "";

  push(text: string): ServerSentEvent[] {
    this.pending += text.replace(/\r\n/g, "\n");
    const blocks = this.pending.split("\n\n");
    this.pending = blocks.pop() ?? "";
    return blocks.flatMap((block) => {
      let id: string | null = null;
      let kind = "message";
      const data: string[] = [];
      for (const line of block.split("\n")) {
        if (line === "" || line.startsWith(":")) continue;
        const colon = line.indexOf(":");
        const field = colon < 0 ? line : line.slice(0, colon);
        const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
        if (field === "id") id = value;
        else if (field === "event") kind = value;
        else if (field === "data") data.push(value);
      }
      return data.length || id !== null ? [{ id, kind, data: data.join("\n") }] : [];
    });
  }
}

type StreamPath = {
  [P in keyof paths]: paths[P] extends {
    get: { responses: { 200: { content: { "text/event-stream": unknown } } } };
  }
    ? P
    : never;
}[keyof paths];

type StreamParameters<P extends StreamPath> = paths[P]["get"]["parameters"];

/** The address of a stream route, its path and query filled in. */
export function streamUrl<P extends StreamPath>(
  path: P,
  parameters: { path: StreamParameters<P>["path"]; query?: StreamParameters<P>["query"] },
): string {
  const values = parameters.path as Record<string, string | number>;
  const filled = path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(String(values[name])));
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(parameters.query ?? {})) {
    if (value !== undefined && value !== null) query.set(key, String(value));
  }
  const text = query.toString();
  return text ? `${filled}?${text}` : filled;
}

export interface StreamOptions {
  url: string;
  token: string | null;
  /** Continue after this cursor (else where the stream starts). */
  cursor?: string | null;
  onBatch: (batch: StreamBatch, cursor: string) => void;
  /** A stream not following its store ended, caught up. */
  onEnd?: () => void;
  /** The bridge refused the stream, or ended it with an error (not retried). */
  onError?: (error: ApiError) => void;
  /** While the connection is down: the failure, before the next try. */
  onDrop?: (error: ApiError) => void;
  fetcher?: typeof fetch;
  /** Milliseconds before each reconnection; the last repeats. */
  retryDelays?: number[];
}

const RETRY_DELAYS = [1000, 2000, 5000, 10000];

/** A host the stream reads from did not answer: tried again, as a dropped
 * connection is (any other error the bridge says ends the stream). */
const HOST_UNREACHABLE = "host_unreachable";
/** A message the page cannot read: said as such; the stream goes on after it (its cursor is past it). */
const UNREADABLE_MESSAGE = "unreadable_message";

/** A stream message's JSON data, or an `ApiError` saying the page cannot read it. */
function readMessage<Data>(data: string): Data {
  try {
    return JSON.parse(data) as Data;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ApiError(0, {
      code: UNREADABLE_MESSAGE,
      message: `the bridge sent a stream message this page cannot read (${reason}); its events were skipped`,
      problems: [],
    });
  }
}

/** Open a stream; the function returned closes it. */
export function openStream(options: StreamOptions): () => void {
  const { url, token, onBatch, onEnd, onError, onDrop } = options;
  const fetcher = options.fetcher ?? ((...args) => fetch(...args));
  const delays = options.retryDelays ?? RETRY_DELAYS;
  const abort = new AbortController();
  let cursor = options.cursor ?? null;

  async function connect(): Promise<"ended" | "dropped"> {
    const headers = { ...authorization(token), Accept: "text/event-stream" } as Record<string, string>;
    if (cursor) headers["Last-Event-ID"] = cursor;
    const response = await fetcher(url, { headers, signal: abort.signal });
    if (!response.ok || !response.body) {
      const body = await response.json().catch(() => null);
      throw errorOf(response.status, body);
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    const parser = new ServerSentEvents();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return "dropped";
      for (const message of parser.push(value)) {
        if (message.kind === "end") return "ended";
        if (message.kind === "error") {
          const failure = readMessage<{ status: number }>(message.data);
          throw errorOf(failure.status, failure);
        }
        if (message.kind === "events" && message.id) {
          cursor = message.id;
          onBatch(readMessage<StreamBatch>(message.data), message.id);
        }
      }
    }
  }

  async function run(): Promise<void> {
    for (let attempt = 0; !abort.signal.aborted; attempt++) {
      try {
        const before = cursor;
        if ((await connect()) === "ended") return onEnd?.();
        if (cursor !== before) attempt = -1; // it got somewhere: start the delays again
        onDrop?.(unreachable("the stream was cut"));
      } catch (error) {
        if (abort.signal.aborted) return;
        if (error instanceof ApiError && error.code !== HOST_UNREACHABLE && error.code !== UNREADABLE_MESSAGE) {
          return onError?.(error);
        }
        onDrop?.(error instanceof ApiError ? error : unreachable(error));
      }
      const delay = delays[Math.min(Math.max(attempt, 0), delays.length - 1)] ?? 0;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  void run();
  return () => abort.abort();
}
