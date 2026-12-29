/**
 * How a screen reads the bridge: one hook per kind of route, as the bridge
 * has one template per kind. Screens call these, never fetch.
 * - `useDomain`: one GET route's answer (TanStack Query: cache, refetching);
 * - `usePaged`: a paged listing (`next_cursor`), a page at a time;
 * - `useStream`: a stream's events, folded into what a screen shows (kept
 *   while the provider lives: a stream opened again goes on from there);
 * - `useDomainPost`: what a POST route computes from a body, read as a
 *   GET route's answer is (resolve, check); `useDomainChange`: a POST
 *   route that changes something (save);
 * - `useOperation`: an operation's two steps, prepare and run
 *   (`domain_operation`), and `useCancelOperation`.
 */

import {
  keepPreviousData, type QueryClient, useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient, type UseQueryOptions,
} from "@tanstack/react-query";
import type { ClientPathsWithMethod, MaybeOptionalInit } from "openapi-fetch";
import { createContext, type ReactNode, useContext, useEffect, useReducer, useRef, useState } from "react";

import { answer, type ApiError, type BridgeClient } from "./client";
import type { Model } from "./models";
import { type Relocation, relocationIn } from "./relocations";
import type { paths } from "./schema";
import { openStream, type StreamBatch } from "./stream";

interface Bridge {
  client: BridgeClient;
  token: string | null;
  fetcher?: typeof fetch;
}

const BridgeContext = createContext<Bridge | null>(null);

/** A stream's folded state when it was last shown, and its cursor. */
interface KeptStream {
  fold: unknown;
  state: unknown;
  cursor: string;
}

/** How many streams are kept (the least recently shown go first). */
const KEPT_STREAMS = 30;

const KeptStreamsContext = createContext<Map<string, KeptStream>>(new Map());

export function BridgeProvider({ bridge, children }: { bridge: Bridge; children: ReactNode }) {
  const [kept] = useState(() => new Map<string, KeptStream>());
  return (
    <BridgeContext.Provider value={bridge}>
      <KeptStreamsContext.Provider value={kept}>{children}</KeptStreamsContext.Provider>
    </BridgeContext.Provider>
  );
}

export function useBridge(): Bridge {
  const bridge = useContext(BridgeContext);
  if (!bridge) throw new Error("useBridge needs a BridgeProvider above it");
  return bridge;
}

export type GetPath = ClientPathsWithMethod<BridgeClient, "get">;
export type GetInit<P extends GetPath> = MaybeOptionalInit<paths[P], "get">;
// A route's success answer as the contract has it. (Not openapi-fetch's
// `MethodResponse`: its `Readable` drops a property whose type is `null`,
// as a summary's `mission: null`.)
type Answer<P extends keyof paths, Method extends "get" | "post"> = paths[P] extends {
  [M in Method]: { responses: infer Responses };
}
  ? {
      [S in keyof Responses]: S extends 200 | 201 | 202
        ? Responses[S] extends { content: { "application/json": infer Body } }
          ? Body
          : never
        : never;
    }[keyof Responses]
  : never;
type GetData<P extends GetPath> = Answer<P, "get">;

export function get<P extends GetPath>(client: BridgeClient, path: P, init: GetInit<P>): Promise<GetData<P>> {
  // One call site where the generic path meets openapi-fetch's overloads.
  const call = client.GET as (path: P, init: GetInit<P>) => Promise<{ data?: GetData<P>; response: Response }>;
  return answer(call(path, init));
}

type DomainOptions<Data> = Omit<UseQueryOptions<Data, ApiError>, "queryKey" | "queryFn">;

/** One GET route's answer. */
export function useDomain<P extends GetPath>(path: P, init: GetInit<P>, options: DomainOptions<GetData<P>> = {}) {
  const { client } = useBridge();
  return useQuery<GetData<P>, ApiError>({ queryKey: [path, init], queryFn: () => get(client, path, init), ...options });
}

/** Asks for a GET route's answers before they are shown (what a reader may step to next): `useDomain` then
 * has them at once. */
export function useReadAhead<P extends GetPath>(path: P, inits: GetInit<P>[]): void {
  const { client } = useBridge();
  useQueries({ queries: inits.map((init) => ({ queryKey: [path, init], queryFn: () => get(client, path, init) })) });
}

type BytesPath = {
  [P in GetPath]: paths[P] extends { get: { responses: { 200: { content: { "application/octet-stream": unknown } } } } } ? P : never;
}[GetPath];

/** One GET route's answer as bytes (a `domain_file` route); a failure is
 * the bridge's error, as for `useDomain`. */
export function useDomainBytes<P extends BytesPath>(path: P, init: GetInit<P>, options: DomainOptions<ArrayBuffer> = {}) {
  const { client } = useBridge();
  return useQuery<ArrayBuffer, ApiError>({
    queryKey: [path, init, "bytes"],
    queryFn: () => {
      const call = client.GET as (path: P, init: GetInit<P> & { parseAs: "arrayBuffer" }) => Promise<{ data?: ArrayBuffer; response: Response }>;
      return answer(call(path, { ...init, parseAs: "arrayBuffer" }));
    },
    ...options,
  });
}

type PagedPath = {
  [P in GetPath]: GetData<P> extends { items: unknown[]; next_cursor?: string | null } ? P : never;
}[GetPath];

type PagedItem<P extends PagedPath> = GetData<P> extends { items: (infer Item)[] } ? Item : never;

/** A paged listing: its pages so far (each the route's whole answer),
 * their items, and `more` for the next page. */
export function usePaged<P extends PagedPath>(path: P, init: GetInit<P>, options: { refetchInterval?: number | ((items: PagedItem<P>[]) => number); enabled?: boolean } = {}) {
  const { client } = useBridge();
  const { refetchInterval } = options;
  const query = useInfiniteQuery<GetData<P>, ApiError>({
    queryKey: [path, init, "paged"],
    initialPageParam: null,
    getNextPageParam: (last) => (last as { next_cursor?: string | null }).next_cursor ?? null,
    queryFn: ({ pageParam }) => {
      const given = (init ?? {}) as { params?: { query?: object; path?: object } };
      const params = { ...given.params, query: { ...given.params?.query, cursor: pageParam ?? undefined } };
      return get(client, path, { ...given, params } as GetInit<P>);
    },
    ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    refetchInterval: typeof refetchInterval === "function"
      ? (asked) => refetchInterval((asked.state.data?.pages ?? []).flatMap((page) => (page as { items: PagedItem<P>[] }).items))
      : refetchInterval ?? false,
  });
  const pages: GetData<P>[] = query.data?.pages ?? [];
  const items = pages.flatMap((page) => (page as { items: unknown[] }).items) as GetData<P> extends {
    items: (infer Item)[];
  }
    ? Item[]
    : never;
  return { ...query, pages, items, more: () => query.fetchNextPage() };
}

/** Where a stream stands, for its screen. */
export interface Streamed<State> {
  state: State;
  /** Changes each time the stream opens, including after a hidden tab returns. */
  epoch: number;
  /** The bridge refused it (a `not_found` one is asked again, see below). */
  error: ApiError | null;
  /** The connection is down and being retried. */
  dropped: ApiError | null;
  /** A stream not following its store ended, caught up. */
  ended: boolean;
}

/** How long a stream of something that does not exist yet (an experiment
 * whose session has not started) waits before it asks again. */
export const NOT_FOUND_RETRY_MS = 10_000;

/** A stream's events folded into `State` (`fold` also sees `reset`); `url`
 * null: nothing yet. Opened again when `url` changes; `retryNotFoundMs` null:
 * what was not found is not asked for again (until it is a number). A
 * stream shown before (the same `url` and `fold`) starts from what it had
 * then, and asks only for what came after. */
export function useStream<State>(
  url: string | null,
  fold: (state: State, batch: StreamBatch) => State,
  initial: State,
  retryNotFoundMs: number | null = NOT_FOUND_RETRY_MS,
): Streamed<State> {
  const { token, fetcher } = useBridge();
  const kept = useContext(KeptStreamsContext);
  // Each opening starts from `initial`, or from what the stream had when it
  // was last shown: another url is another stream.
  const opening = useRef(0);
  const place = useRef<{ url: string; cursor: string } | null>(null);
  const [stream, apply] = useReducer(
    (current: { epoch: number; state: State }, action: { epoch: number; batch?: StreamBatch; from?: { state: State } }) => {
      if (!action.batch) return { epoch: action.epoch, state: action.from ? action.from.state : initial };
      if (current.epoch !== action.epoch) return current;
      return { epoch: current.epoch, state: fold(current.state, action.batch) };
    },
    undefined,
    () => {
      const shown = url === null ? undefined : kept.get(url);
      return { epoch: 0, state: shown?.fold === fold ? (shown.state as State) : initial };
    },
  );
  const [error, setError] = useState<ApiError | null>(null);
  const [dropped, setDropped] = useState<ApiError | null>(null);
  const [ended, setEnded] = useState(false);
  const [asked, askAgain] = useReducer((count: number) => count + 1, 0);

  useEffect(() => setError(null), [url]);

  useEffect(() => {
    const epoch = ++opening.current;
    const shown = url === null ? undefined : kept.get(url);
    const from = shown?.fold === fold ? shown : undefined;
    place.current = url !== null && from ? { url, cursor: from.cursor } : null;
    apply(from ? { epoch, from: { state: from.state as State } } : { epoch });
    setEnded(false);
    setDropped(null);
    if (url === null) return () => { opening.current++; };
    const close = openStream({
      url,
      token,
      cursor: from?.cursor ?? null,
      ...(fetcher ? { fetcher } : {}),
      onBatch: (batch, cursor) => {
        if (opening.current !== epoch) return;
        setError(null);
        setDropped(null);
        place.current = { url, cursor };
        apply({ epoch, batch });
      },
      onEnd: () => { if (opening.current === epoch) setEnded(true); },
      onDrop: (problem) => { if (opening.current === epoch) setDropped(problem); },
      onError: (problem) => { if (opening.current === epoch) setError(problem); },
    });
    return () => { opening.current++; close(); };
  }, [url, token, fetcher, asked]);

  // What the stream has now, kept for when it is shown again.
  useEffect(() => {
    if (url === null || place.current?.url !== url) return;
    kept.delete(url);
    kept.set(url, { fold, state: stream.state, cursor: place.current.cursor });
    for (const oldest of kept.keys()) {
      if (kept.size <= KEPT_STREAMS) break;
      kept.delete(oldest);
    }
  }, [stream.state]);

  // Each refusal is another `error`.
  useEffect(() => {
    if (error?.code !== "not_found" || retryNotFoundMs === null) return;
    const timer = setTimeout(askAgain, retryNotFoundMs);
    return () => clearTimeout(timer);
  }, [error, retryNotFoundMs]);

  return { state: stream.state, epoch: stream.epoch, error, dropped, ended };
}

/** What the control room's frame always shows (the trail, the map): asked for again at once when something
 * changes, as it is never shown anew. */
export const FRAME_QUERIES = ["/api/v1/graphs/file-and-launch"];

/** Where the control room's pages (this browser's tabs on one bridge) tell each other that something changed. */
export const CHANGED_CHANNEL = "naavik:changed";
/** This page, among them: what it says itself it does not hear as news. */
const THIS_PAGE = `${Date.now()}-${Math.random()}`;

/** Something changed what the bridge answers: every answer kept is asked
 * for again when next shown (not now: a screen refreshes what it changed),
 * and what the frame shows at once. An answer still on its way was asked
 * for before the change, so it is not taken as the newest: one for what is
 * shown is asked for again, one for what is not is dropped (asked for when
 * next shown). The control room's other pages are told (`useChangedElsewhere`),
 * with what the change moved or deleted (`useRelocations`). */
export async function markChanged(queries: QueryClient, relocation: Relocation | null = null): Promise<void> {
  const underway = new Set(queries.getQueryCache().findAll({ fetchStatus: "fetching" }));
  // Dropped first: dropping one puts it back as it was before it was asked for, which must not undo the marking.
  await queries.cancelQueries({ fetchStatus: "fetching" });
  await queries.invalidateQueries({ refetchType: "none" });
  for (const key of FRAME_QUERIES) void queries.refetchQueries({ queryKey: [key], type: "active" });
  void queries.refetchQueries({ type: "active", predicate: (query) => underway.has(query) && query.state.fetchStatus !== "fetching" });
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(CHANGED_CHANNEL);
    channel.postMessage({ from: THIS_PAGE, ...(relocation ? { relocation } : {}) });
    channel.close();
  }
}

/** For the control room's frame: when another of its pages (another tab on the same bridge) changes something
 * (`markChanged` there), what this one holds is of before it too. What it shows is asked for again at once, the
 * rest when next shown: a mission's page left open does not go on showing a launch deleted from Home in another tab. */
export function useChangedElsewhere(): void {
  const queries = useQueryClient();
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(CHANGED_CHANNEL);
    channel.onmessage = (event: MessageEvent) => {
      if ((event.data as { from?: string } | null)?.from !== THIS_PAGE) void queries.invalidateQueries();
    };
    return () => channel.close();
  }, [queries]);
}

/** For what holds addresses of files, launches and campaigns: told what each change moved or deleted, made here (once
 * the page that made it is done with the answer) or in another of the control room's pages. */
export function useRelocations(tell: (relocation: Relocation) => void): void {
  const queries = useQueryClient();
  const told = useRef(tell);
  told.current = tell;
  useEffect(() => {
    const stop = queries.getMutationCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "success") return;
      const { options, state } = event.mutation;
      const relocation = relocationIn(String(options.mutationKey?.[0] ?? ""), state.variables, state.data);
      if (relocation) told.current(relocation);
    });
    if (typeof BroadcastChannel === "undefined") return stop;
    const channel = new BroadcastChannel(CHANGED_CHANNEL);
    channel.onmessage = (event: MessageEvent) => {
      const { from, relocation } = (event.data ?? {}) as { from?: string; relocation?: Relocation };
      if (from !== THIS_PAGE && relocation) told.current(relocation);
    };
    return () => { stop(); channel.close(); };
  }, [queries]);
}

// -- operations ------------------------------------------------------------------------

type PostPath = ClientPathsWithMethod<BridgeClient, "post">;
type PostBody<P extends PostPath> = paths[P] extends { post: { requestBody?: { content: { "application/json": infer B } } } }
  ? B
  : undefined;
type PostData<P extends PostPath> = Answer<P, "post">;

export function post<P extends PostPath>(client: BridgeClient, path: P, init: object): Promise<PostData<P>> {
  // One call site where the generic path meets openapi-fetch's overloads.
  const call = client.POST as (path: P, init: object) => Promise<{ data?: PostData<P>; response: Response }>;
  return answer(call(path, init));
}

/** What a POST route computes from `body` (null: nothing to ask yet),
 * by the body; the last answer stays while the next is read. Asked again
 * as a GET route's is (the window focused again): what it computes from
 * may have changed (the repository's code, for a check). A request a newer
 * body replaces is aborted, so stale ones never hold a connection. */
export function useDomainPost<P extends PostPath>(path: P, body: PostBody<P> | null, params: Record<string, string> = {}) {
  const { client } = useBridge();
  return useQuery<PostData<P>, ApiError>({
    queryKey: [path, "post", body, params],
    queryFn: ({ signal }) => post(client, path, { body, signal, params: { path: params } }),
    enabled: body !== null,
    placeholderData: keepPreviousData,
  });
}

/** A POST route that changes something (`params`: its address's). */
export function useDomainChange<P extends PostPath>(path: P, params: Record<string, string> = {}) {
  const { client } = useBridge();
  const queries = useQueryClient();
  return useMutation<PostData<P>, ApiError, PostBody<P>>({
    mutationKey: [path],
    mutationFn: (body) => post(client, path, { body, params: { path: params } }),
    onSettled: (answer, _error, body) => markChanged(queries, relocationIn(path, body, answer)),
  });
}

/** The kinds of operation the bridge prepares (`/operations/{kind}/prepare`). */
export type OperationKind = {
  [P in keyof paths]: P extends `/api/v1/operations/${infer Kind}/prepare` ? Kind : never;
}[keyof paths];

type PreparePath<K extends OperationKind> = `/api/v1/operations/${K}/prepare` & PostPath;
type RunPath<K extends OperationKind> = `/api/v1/operations/${K}` & PostPath;

/** What preparing `kind` takes. */
export type OperationRequest<K extends OperationKind> = PostBody<PreparePath<K>>;

/** What preparing any kind answers: its id, until when, warnings, and the
 * summary of what it would do (one kind's, `summary.kind`). */
export type Prepared = PostData<PreparePath<OperationKind>>;
export type Operation = Model<"OperationView">;

// Every kind's run answers the one record (`domain_operation`'s `started`):
// checked here, so `useOperation` may say so.
type RunAnswer = PostData<RunPath<OperationKind>>;
const runAnswersTheRecord: [RunAnswer] extends [Operation] ? true : never = true;
void runAnswersTheRecord;

/** An operation's two steps: `prepare` (what it would do) and `run` (the
 * prepared id: the operation, as it starts). */
export function useOperation<K extends OperationKind>(kind: K) {
  const { client } = useBridge();
  const prepare = useMutation<Prepared, ApiError, OperationRequest<K>>({
    mutationFn: (body) => post(client, `/api/v1/operations/${kind}/prepare` as PreparePath<OperationKind>, { body }),
  });
  const run = useMutation<Operation, ApiError, string>({
    mutationFn: (prepared) => post(client, `/api/v1/operations/${kind}` as RunPath<OperationKind>, { body: { prepared } }),
  });
  return { prepare, run };
}

/** Answer the question a running operation waits on. */
export function useAnswerOperation(operation: string) {
  const { client } = useBridge();
  return useMutation<Operation, ApiError, { question_id: string; answer: string }>({
    mutationFn: (body) =>
      post(client, "/api/v1/operations/{operation}/answer", { params: { path: { operation } }, body }),
  });
}

/** Ask a running operation to stop at its next step. */
export function useCancelOperation() {
  const { client } = useBridge();
  return useMutation<Operation, ApiError, string>({
    mutationFn: (operation) =>
      post(client, "/api/v1/operations/{operation}/cancel", { params: { path: { operation } } }),
  });
}
