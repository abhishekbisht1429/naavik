import { expect, test } from "vitest";

import { answer, ApiError, bridgeClient } from "./client";
import { json, scriptedFetch } from "./testing";

test("a call sends the token and gives what the bridge answered", async () => {
  const { fetcher, asked } = scriptedFetch([json({ naavik_version: "1", api_version: 1, repository: "/r" })]);
  const meta = await answer(bridgeClient("secret", fetcher).GET("/api/v1/meta", {}));
  expect(meta.repository).toBe("/r");
  expect(asked[0]?.headers.get("authorization")).toBe("Bearer secret");
  expect(asked[0]?.url).toBe(`${window.location.origin}/api/v1/meta`);
});

test("an error the bridge answers is an ApiError with its code and problems", async () => {
  const problem = { message: "no run", kind: "other", location: null };
  const { fetcher } = scriptedFetch([json({ code: "not_found", message: "no run 7", problems: [problem] }, 404)]);
  const error = await answer(bridgeClient(null, fetcher).GET("/api/v1/runs/{run}", { params: { path: { run: "7" } } })).catch(
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ status: 404, code: "not_found", message: "no run 7", problems: [problem] });
});

test("an answer that is not the bridge's error is unreadable", async () => {
  const { fetcher } = scriptedFetch([new Response("<html>proxy error</html>", { status: 502 })]);
  await expect(answer(bridgeClient(null, fetcher).GET("/api/v1/meta", {}))).rejects.toMatchObject({
    status: 502,
    code: "unreadable",
  });
});

test("no answer at all is bridge_unreachable", async () => {
  const { fetcher } = scriptedFetch([new TypeError("Failed to fetch")]);
  const error = (await answer(bridgeClient(null, fetcher).GET("/api/v1/meta", {})).catch((caught: unknown) => caught)) as ApiError;
  expect(error).toMatchObject({ status: 0, code: "bridge_unreachable" });
  expect(error.message).toContain("Failed to fetch");
});
