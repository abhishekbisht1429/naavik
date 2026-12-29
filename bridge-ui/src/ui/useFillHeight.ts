/** The height that takes an element from where it is to the bottom of the
 * box it scrolls in (else the window), less that box's padding below: so a
 * drawing fills what is left of the page, whatever is above it, as the
 * window, the box or what is above it changes. */

import { type RefObject, useLayoutEffect, useState } from "react";

/** The nearest ancestor of `element` that scrolls; null: the window. */
function scrollingBox(element: HTMLElement): HTMLElement | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return null;
}

/** `element`'s height to fill (at least `least` px), when `on`; null until it is measured, or when not on. */
export function useFillHeight(element: RefObject<HTMLElement | null>, on: boolean, least = 320): number | null {
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const own = element.current;
    if (!on || !own) return;
    const box = scrollingBox(own);
    const measure = () => {
      // Where it would be with the box scrolled to its top.
      const top = own.getBoundingClientRect().top + (box ? box.scrollTop : window.scrollY);
      const bottom = box ? box.getBoundingClientRect().bottom - parseFloat(getComputedStyle(box).paddingBottom || "0") : window.innerHeight;
      setHeight(Math.max(least, Math.floor(bottom - top)));
    };
    measure();
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    // The box, and everything it is in up to the box: what is put above it there (a bar that comes and goes) moves it.
    if (box) observer?.observe(box);
    for (let parent = own.parentElement; parent && parent !== box; parent = parent.parentElement) observer?.observe(parent);
    return () => { window.removeEventListener("resize", measure); observer?.disconnect(); };
  }, [element, on, least]);
  return on ? height : null;
}

/** How high the box `element` scrolls in is (else the window): what of the page is on screen at once. null until it
 * is measured, and where nothing is laid out. */
export function useScreenHeight(element: HTMLElement | null): number | null {
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!element) return;
    const box = scrollingBox(element);
    const measure = () => setHeight((box ? box.clientHeight : window.innerHeight) || null);
    measure();
    window.addEventListener("resize", measure);
    const observer = box && typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    if (box) observer?.observe(box);
    return () => { window.removeEventListener("resize", measure); observer?.disconnect(); };
  }, [element]);
  return height;
}
