/**
 * The bridge's streams (server-sent events), read with fetch: an
 * EventSource cannot send the token header. A dropped connection is
 * reopened after the last cursor (`Last-Event-ID`), so no event is
 * missed or repeated; an error the bridge answers is not retried here.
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
  /** The bridge refused the stream (not retried). */
  onError?: (error: ApiError) => void;
  /** While the connection is down: the failure, before the next try. */
  onDrop?: (error: ApiError) => void;
  fetcher?: typeof fetch;
  /** Milliseconds before each reconnection; the last repeats. */
  retryDelays?: number[];
}

const RETRY_DELAYS = [1000, 2000, 5000, 10000];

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
        if (message.kind === "events" && message.id) {
          cursor = message.id;
          onBatch(JSON.parse(message.data) as StreamBatch, message.id);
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
        if (error instanceof ApiError) return onError?.(error);
        onDrop?.(unreachable(error));
      }
      const delay = delays[Math.min(Math.max(attempt, 0), delays.length - 1)] ?? 0;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  void run();
  return () => abort.abort();
}
