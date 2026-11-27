/**
 * How a screen reads the bridge: one hook per kind of route, as the bridge
 * has one template per kind. Screens call these, never fetch.
 * - `useDomain`: one GET route's answer (TanStack Query: cache, refetching);
 * - `usePaged`: a paged listing (`next_cursor`), a page at a time;
 * - `useStream`: a stream's events, folded into what a screen shows.
 */

import { useInfiniteQuery, useQuery, type UseQueryOptions } from "@tanstack/react-query";
import type { ClientPathsWithMethod, MaybeOptionalInit, MethodResponse } from "openapi-fetch";
import { createContext, type ReactNode, useContext, useEffect, useReducer, useState } from "react";

import { answer, type ApiError, type BridgeClient } from "./client";
import type { paths } from "./schema";
import { openStream, type StreamBatch } from "./stream";

interface Bridge {
  client: BridgeClient;
  token: string | null;
  fetcher?: typeof fetch;
}

const BridgeContext = createContext<Bridge | null>(null);

export function BridgeProvider({ bridge, children }: { bridge: Bridge; children: ReactNode }) {
  return <BridgeContext.Provider value={bridge}>{children}</BridgeContext.Provider>;
}

export function useBridge(): Bridge {
  const bridge = useContext(BridgeContext);
  if (!bridge) throw new Error("useBridge needs a BridgeProvider above it");
  return bridge;
}

type GetPath = ClientPathsWithMethod<BridgeClient, "get">;
type GetInit<P extends GetPath> = MaybeOptionalInit<paths[P], "get">;
type GetData<P extends GetPath> = MethodResponse<BridgeClient, "get", P>;

function get<P extends GetPath>(client: BridgeClient, path: P, init: GetInit<P>): Promise<GetData<P>> {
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

type PagedPath = {
  [P in GetPath]: GetData<P> extends { items: unknown[]; next_cursor?: string | null } ? P : never;
}[GetPath];

/** A paged listing: its pages so far (each the route's whole answer),
 * their items, and `more` for the next page. */
export function usePaged<P extends PagedPath>(path: P, init: GetInit<P>, options: { refetchInterval?: number } = {}) {
  const { client } = useBridge();
  const query = useInfiniteQuery<GetData<P>, ApiError>({
    queryKey: [path, init, "paged"],
    initialPageParam: null,
    getNextPageParam: (last) => (last as { next_cursor?: string | null }).next_cursor ?? null,
    queryFn: ({ pageParam }) => {
      const given = (init ?? {}) as { params?: { query?: object; path?: object } };
      const params = { ...given.params, query: { ...given.params?.query, cursor: pageParam ?? undefined } };
      return get(client, path, { ...given, params } as GetInit<P>);
    },
    ...options,
  });
  const pages = query.data?.pages ?? [];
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
 * null: nothing yet. Opened again when `url` changes. */
export function useStream<State>(
  url: string | null,
  fold: (state: State, batch: StreamBatch) => State,
  initial: State,
  retryNotFoundMs = NOT_FOUND_RETRY_MS,
): Streamed<State> {
  const { token, fetcher } = useBridge();
  // Each opening starts from `initial`: another url is another stream.
  const [state, apply] = useReducer(
    (current: State, batch: StreamBatch | "restart") => (batch === "restart" ? initial : fold(current, batch)),
    initial,
  );
  const [error, setError] = useState<ApiError | null>(null);
  const [dropped, setDropped] = useState<ApiError | null>(null);
  const [ended, setEnded] = useState(false);
  const [asked, askAgain] = useReducer((count: number) => count + 1, 0);

  useEffect(() => setError(null), [url]);

  useEffect(() => {
    apply("restart");
    setEnded(false);
    setDropped(null);
    if (url === null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const close = openStream({
      url,
      token,
      ...(fetcher ? { fetcher } : {}),
      onBatch: (batch) => {
        setError(null);
        setDropped(null);
        apply(batch);
      },
      onEnd: () => setEnded(true),
      onDrop: setDropped,
      onError: (refused) => {
        setError(refused);
        if (refused.code === "not_found") timer = setTimeout(askAgain, retryNotFoundMs);
      },
    });
    return () => {
      close();
      clearTimeout(timer);
    };
  }, [url, token, fetcher, asked, retryNotFoundMs]);

  return { state, error, dropped, ended };
}
