import { afterAll, afterEach, expect, test, vi } from "vitest";

import { SETTLED_MS, watchSettledSize } from "./settledWidth";

const observed: { box: Element; told: ResizeObserverCallback }[] = [];
const real = globalThis.ResizeObserver;
globalThis.ResizeObserver = class {
  constructor(private readonly told: ResizeObserverCallback) {}
  observe(box: Element) { observed.push({ box, told: this.told }); }
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
afterEach(() => { vi.useRealTimers(); observed.length = 0; });
afterAll(() => { globalThis.ResizeObserver = real; });

/** The box made `width` wide, as the browser tells it. */
function resize(box: Element, width: number, height = 100) {
  for (const watcher of observed.filter((each) => each.box === box)) {
    watcher.told([{ contentRect: { width, height } } as ResizeObserverEntry], {} as ResizeObserver);
  }
}

test("a drawing's box is measured at once, then again only once a change of its width has rested", () => {
  vi.useFakeTimers();
  const box = document.createElement("div");
  box.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "svg"));
  const sizes: number[] = [];
  const unwatch = watchSettledSize(box, (size) => sizes.push(size.width));

  resize(box, 800);
  expect(sizes).toEqual([800]);

  // A pane dragged: many widths, the drawing marked resizing meanwhile and shrunk to fit; one size at the end.
  for (const width of [790, 760, 720, 700]) { resize(box, width); vi.advanceTimersByTime(SETTLED_MS / 4); }
  expect(sizes).toEqual([800]);
  expect(box.hasAttribute("data-resizing")).toBe(true);
  expect(box.querySelector("svg")!.style.transform).toBe(`scale(${700 / 800})`);
  vi.advanceTimersByTime(SETTLED_MS);
  expect(sizes).toEqual([800, 700]);

  // Back to the width it has: nothing to lay out anew, no longer resizing.
  resize(box, 720);
  resize(box, 700);
  vi.advanceTimersByTime(SETTLED_MS);
  expect(sizes).toEqual([800, 700]);
  expect(box.hasAttribute("data-resizing")).toBe(false);
  expect(box.querySelector("svg")!.style.transform).toBe("");

  unwatch();
});

test("a box shown again after being hidden (no width) is measured at once", () => {
  const box = document.createElement("div");
  const sizes: number[] = [];
  watchSettledSize(box, (size) => sizes.push(size.width));

  resize(box, 0);
  resize(box, 640);

  expect(sizes).toEqual([0, 640]);
});
