/**
 * The typed client of the bridge's API (`openapi-fetch` over the types
 * generated from `openapi.json`), and its one error.
 */

import createClient, { type Client } from "openapi-fetch";

import type { components, paths } from "./schema";

export type ErrorBody = components["schemas"]["ErrorBody"];
export type Problem = components["schemas"]["ErrorProblem"];
export type BridgeClient = Client<paths>;

/** Every failure a call ends in: the bridge's error (its one shape), a
 * response that is not the bridge's (`unreadable`), or no response at all
 * (`bridge_unreachable`, status 0). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ErrorBody,
  ) {
    super(body.message);
    this.name = "ApiError";
  }

  get code(): string {
    return this.body.code;
  }

  get problems(): Problem[] {
    return this.body.problems;
  }
}

function isErrorBody(value: unknown): value is ErrorBody {
  const body = value as Partial<ErrorBody> | null;
  return typeof body?.code === "string" && typeof body.message === "string" && Array.isArray(body.problems);
}

/** The error a response that is not a success stands for. */
export function errorOf(status: number, body: unknown): ApiError {
  return new ApiError(
    status,
    isErrorBody(body)
      ? body
      : { code: "unreadable", message: `the bridge answered ${status} without an error it describes`, problems: [] },
  );
}

/** The error of a call that got no response. */
export function unreachable(cause: unknown): ApiError {
  const reason = cause instanceof Error ? cause.message : String(cause);
  return new ApiError(0, {
    code: "bridge_unreachable",
    message: `the bridge cannot be reached (${reason}): is \`naavik bridge\` still running?`,
    problems: [],
  });
}

/** What a call gave, or its `ApiError`. */
export async function answer<Data>(
  call: Promise<{ data?: Data; error?: unknown; response: Response }>,
): Promise<Data> {
  let result: Awaited<typeof call>;
  try {
    result = await call;
  } catch (cause) {
    throw unreachable(cause);
  }
  if (!result.response.ok) throw errorOf(result.response.status, result.error);
  return result.data as Data;
}

/** The headers every request sends: the token, when there is one. */
export function authorization(token: string | null): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function bridgeClient(token: string | null, fetcher: typeof fetch = (...args) => fetch(...args)): BridgeClient {
  return createClient<paths>({ baseUrl: window.location.origin, fetch: fetcher, headers: authorization(token) });
}
