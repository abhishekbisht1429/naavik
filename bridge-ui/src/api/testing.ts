/** A scripted `fetch` for tests: each call is answered by the next of
 * `answers`, and every request is kept. */

export interface Asked {
  url: string;
  headers: Headers;
}

export type Answer = Response | Error | (() => Response);

export function scriptedFetch(answers: Answer[]) {
  const asked: Asked[] = [];
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    // Relative to the page, as a browser's fetch reads it.
    const request = input instanceof Request ? input : new Request(new URL(String(input), window.location.origin), init);
    asked.push({ url: request.url, headers: new Headers(init?.headers ?? request.headers) });
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    const next = answers.shift();
    if (next === undefined) return new Promise<Response>(() => {}); // never answers
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next() : next;
  };
  return { fetcher: fetcher as typeof fetch, asked };
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** A server-sent events body, sent in pieces as they are given. */
export function eventStream(...pieces: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const piece of pieces) controller.enqueue(encoder.encode(piece));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** A stream a test writes to as it goes: `response` answers its request, open until `close`; `send`
 * adds a piece (`message`). */
export function liveEventStream(): { response: Response; send: (piece: string) => void; close: () => void } {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(new ReadableStream<Uint8Array>({ start(given) { controller = given; } }),
    { headers: { "content-type": "text/event-stream" } });
  return { response, send: (piece) => controller.enqueue(encoder.encode(piece)), close: () => controller.close() };
}

export function message(kind: string, id: string, data: unknown): string {
  return `id: ${id}\nevent: ${kind}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function event(type: string, seq: number, data: Record<string, unknown> = {}) {
  return { type, version: 1, epoch: 1, seq, time: "2026-11-27T00:00:00Z", source: "recorded", data };
}

/** A request as the fake bridge sees it: its method and JSON body. */
export interface Sent {
  method: string;
  body: unknown;
}

/** A fake bridge: each request is answered by `answer` from its address
 * (and its method and body: `sent`; several queries and streams run at
 * once, in no fixed order; an answer may come later, a promise); an
 * address it has no answer for is a 404 in the bridge's shape. */
export function fakeBridge(answer: (url: URL, sent: Sent) => Response | Promise<Response> | undefined) {
  const asked: URL[] = [];
  const sent: (Sent & { url: URL })[] = [];
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : null;
    const given = new URL(request ? request.url : String(input), window.location.origin);
    // The path as the bridge routes it: decoded (an experiment's `/` is sent as %2F).
    const url = new URL(decodeURIComponent(given.pathname) + given.search, window.location.origin);
    asked.push(url);
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    const method = (request?.method ?? init?.method ?? "GET").toUpperCase();
    const text = request ? await request.clone().text() : typeof init?.body === "string" ? init.body : "";
    const request_sent = { method, body: text ? JSON.parse(text) : undefined };
    sent.push({ ...request_sent, url });
    return answer(url, request_sent) ?? json({ code: "not_found", message: `no ${url.pathname}`, problems: [] }, 404);
  };
  return { fetcher: fetcher as typeof fetch, asked, sent };
}
