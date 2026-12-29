import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { useGlide } from "./glide";

beforeEach(() => { vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] }); });
afterEach(() => { vi.useRealTimers(); });

const reducedMotion = (reduce: boolean) => vi.stubGlobal("matchMedia", (query: string) => ({
  matches: reduce && query.includes("reduce"), media: query, onchange: null,
  addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
}));
afterEach(() => { vi.unstubAllGlobals(); });

test("a new value is reached at an even pace, never passed", () => {
  reducedMotion(false);
  const { result, rerender } = renderHook(({ value }) => useGlide(value, 1000), { initialProps: { value: 10 as number | null } });
  expect(result.current).toBe(10);
  rerender({ value: 30 });
  act(() => { vi.advanceTimersByTime(500); });
  expect(result.current).toBeGreaterThan(15);
  expect(result.current).toBeLessThan(25);
  act(() => { vi.advanceTimersByTime(2000); });
  expect(result.current).toBe(30);
});

test("it jumps back, from null, and where reduced motion is asked", () => {
  reducedMotion(false);
  const { result, rerender } = renderHook(({ value }) => useGlide(value, 1000), { initialProps: { value: 30 as number | null } });
  rerender({ value: 5 });
  expect(result.current).toBe(5);                                   // started again
  rerender({ value: null });
  expect(result.current).toBeNull();
  rerender({ value: 8 });
  expect(result.current).toBe(8);
});

test("where reduced motion is asked a new value is shown at once", () => {
  reducedMotion(true);
  const { result, rerender } = renderHook(({ value }) => useGlide(value, 1000), { initialProps: { value: 10 as number | null } });
  rerender({ value: 30 });
  act(() => { vi.advanceTimersByTime(0); });
  expect(result.current).toBe(30);
});
