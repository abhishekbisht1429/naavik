import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { forgetRemembered, useRemembered } from "./kept";

afterEach(() => { cleanup(); forgetRemembered(); });

test("what is remembered and set in one part of the page is followed by every other part showing it", () => {
  const one = renderHook(() => useRemembered<string[]>("followed:picked", []));
  const other = renderHook(() => useRemembered<string[]>("followed:picked", []));
  const apart = renderHook(() => useRemembered<string[]>("followed:else", []));

  act(() => one.result.current[1](["a"]));
  expect(other.result.current[0]).toEqual(["a"]);
  expect(apart.result.current[0]).toEqual([]);

  // Each counts on what the other set.
  act(() => other.result.current[1]((now) => [...now, "b"]));
  expect(one.result.current[0]).toEqual(["a", "b"]);
  expect(other.result.current[0]).toEqual(["a", "b"]);

  // One no longer shown is told nothing more.
  other.unmount();
  act(() => one.result.current[1]([]));
  expect(one.result.current[0]).toEqual([]);
});
