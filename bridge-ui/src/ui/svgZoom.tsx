/** Zooming into an SVG drawing and moving about it: Ctrl or ⌘ and the wheel, or a pinch (a trackpad's, or two
 * fingers), zooms at the pointer (a plain wheel still scrolls the page, and says how to zoom); a drag moves it; a
 * double-click, or "fit", shows the whole again. Never smaller than the whole, nor moved past its edges. What may
 * not start a move (a handle, a heading dragged) is marked `data-no-pan`. What heads the drawing may be pinned to
 * its top (`pinned`, `pin`): it stays there, as large as it is, over its place across the drawing. A drawing taller
 * than what shows it (`shown`) is moved down in the box that scrolls it (`scroller`): its scroll bar and the zoom
 * are one place in the drawing, not two. No graph library: plain pointer events. */

import { ActionIcon, Group, Tooltip } from "@mantine/core";
import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import "./svgZoom.css";

/** How long the hint stays after a plain wheel (ms). */
const HINT_MS = 1400;
/** How far a press moves before it is a drag, not a click (px). */
const DRAG_FROM = 4;
/** How long after its last step a zoom or a move has ended (ms): until then only the drawing's transform changes. */
const SETTLED_MS = 160;

/** Where the drawing is shown: its scale, and where its corner is. */
interface View { k: number; x: number; y: number }
const WHOLE: View = { k: 1, x: 0, y: 0 };

/** Where what is pinned at `x` across the drawing is moved to, the drawing shown as `view`: over `x` as it is shown
 * now, neither moved down nor made larger. */
export function pinnedTransform(view: { k: number; x: number }, x: number): string {
  return `translate(${view.x + (view.k - 1) * x},0)`;
}
/** What says where an element is pinned (its place across the drawing). */
const PIN = "data-pin-x";

export interface SvgZoom {
  /** Give it to the `<svg>`. */
  ref: (svg: SVGSVGElement | null) => void;
  /** For the `<g>` that holds what zooms: its transform, and its ref (moved directly while a zoom or a move goes on). */
  transform: string;
  group: (group: SVGGElement | null) => void;
  zoomed: boolean;
  scale: number;
  fit: () => void;
  zoomBy: (factor: number) => void;
  /** A point on the page in the drawing's own coordinates. */
  local: (clientX: number, clientY: number) => { x: number; y: number };
  /** For a `<g>` outside the one that zooms, holding what is pinned to the drawing's top (a row of headings): it
   * does not move down or grow as the drawing zooms and moves. */
  pinned: (group: SVGGElement | null) => void;
  /** For a `<g>` in it drawn at `x` across the drawing: it stays over `x` as the drawing is shown now. */
  pin: (x: number) => { "data-pin-x": number; transform: string };
  /** For the box that scrolls the drawing down (`overflow-y: auto`, as high as is shown): its first child is made
   * as tall as the drawing is at this zoom, and holds the `<svg>` (sticky at its top). How far it is scrolled is
   * how far down the drawing is shown. */
  scroller: (box: HTMLElement | null) => void;
  /** A plain wheel just went over it: say how to zoom. */
  hinted: boolean;
}

/** `shown`: how high what shows the drawing is, when lower than the drawing (`height`): it then moves down in it. */
export function useSvgZoom(width: number, height: number, most = 6, shown: number = height): SvgZoom {
  const [svg, setSvg] = useState<SVGSVGElement | null>(null);
  const [view, setView] = useState<View>(WHOLE);
  const [hinted, setHinted] = useState(false);
  // The view as it is now: while a zoom or a move goes on, ahead of `view` (what the page draws by), which catches up
  // once it settles; so each step moves the drawing alone, not the page drawn again (with many dots, slow).
  const now = useRef(view);
  const group = useRef<SVGGElement | null>(null);
  const pinnedGroup = useRef<SVGGElement | null>(null);
  const [box, setBox] = useState<HTMLElement | null>(null);
  // The box that scrolls it, at the drawing's place: as tall inside as the drawing is now, scrolled as far as it is
  // shown down.
  const scrolled = useCallback((next: View) => {
    if (!box) return;
    const tall = box.firstElementChild as HTMLElement | null;
    if (tall) tall.style.height = `${height * next.k}px`;
    if (Math.abs(box.scrollTop + next.y) > 0.5) box.scrollTop = -next.y;
  }, [box, height]);
  const frame = useRef(0);
  const settling = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const settle = useCallback((next: View) => {
    cancelAnimationFrame(frame.current);
    // None pending now: the next step asks a frame again (else a zoom right after a button's, or a fit, moved nothing
    // until it settled).
    frame.current = 0;
    clearTimeout(settling.current);
    now.current = next;
    svg?.removeAttribute("data-moving");
    setView(next);
  }, [svg]);
  const step = useCallback((next: View) => {
    now.current = next;
    // While it moves its blurs rest (each drawn again at every scale): marked on the drawing, they come back after.
    svg?.setAttribute("data-moving", "");
    if (!frame.current) {
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        const { k, x, y } = now.current;
        group.current?.setAttribute("transform", `translate(${x},${y}) scale(${k})`);
        // What is pinned follows across at once, as the drawing does (the page draws it again once it settles).
        pinnedGroup.current?.querySelectorAll(`[${PIN}]`).forEach((element) => {
          element.setAttribute("transform", pinnedTransform(now.current, Number(element.getAttribute(PIN))));
        });
        scrolled(now.current);
      });
    }
    clearTimeout(settling.current);
    settling.current = setTimeout(() => settle(now.current), SETTLED_MS);
  }, [svg, settle, scrolled]);
  useEffect(() => () => { cancelAnimationFrame(frame.current); clearTimeout(settling.current); }, []);
  useLayoutEffect(() => { scrolled(view); }, [scrolled, view]);

  /** `view` kept to the whole drawing: never smaller, never past an edge. */
  const kept = useCallback((next: View): View => {
    const k = Math.max(1, Math.min(most, next.k));
    return { k, x: Math.min(0, Math.max(width - width * k, next.x)), y: Math.min(0, Math.max(shown - height * k, next.y)) };
  }, [width, height, shown, most]);
  /** Zoomed by `factor` at `at` (the drawing's box: px from its corner), what is there staying there. */
  const zoomAt = useCallback((factor: number, at: { x: number; y: number }) => {
    const from = now.current;
    const k = Math.max(1, Math.min(most, from.k * factor));
    step(kept({ k, x: at.x - ((at.x - from.x) * k) / from.k, y: at.y - ((at.y - from.y) * k) / from.k }));
  }, [kept, most, step]);

  // Fitted again when what it draws changes size: not when its page is only shown again (a page tab come back to
  // runs its effects again), which leaves it zoomed as it was.
  const fitted = useRef<{ width: number; height: number } | null>(null);
  useEffect(() => {
    const before = fitted.current;
    fitted.current = { width, height };
    if (before && before.width === width && before.height === height) return;
    settle(WHOLE);
  }, [width, height]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!svg) return;
    const inBox = (event: { clientX: number; clientY: number }) => {
      const box = svg.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) {
        // A plain wheel scrolls: the drawing in its box while it has further to go, else the page.
        if (box && box.scrollHeight > box.clientHeight + 1) return;
        setHinted(true);
        clearTimeout(timer);
        timer = setTimeout(() => setHinted(false), HINT_MS);
        return;
      }
      event.preventDefault();
      // A wheel's notch and a pinch's many small steps alike: neither too fast nor too slow.
      const delta = event.deltaY * (event.deltaMode === 1 ? 33 : event.deltaMode ? 500 : 1);
      zoomAt(2 ** (-Math.sign(delta) * Math.min(Math.abs(delta), 50) * 0.01), inBox(event));
    };
    // Pointers down on it: one moves the drawing (once past `DRAG_FROM`), two pinch it.
    const pointers = new Map<number, { x: number; y: number }>();
    let press: { x: number; y: number; view: View; moved: boolean } | null = null;
    let pinch: { distance: number; view: View } | null = null;
    const spread = () => {
      const [a, b] = [...pointers.values()];
      return Math.hypot(a!.x - b!.x, a!.y - b!.y);
    };
    const onDown = (event: PointerEvent) => {
      if (event.button !== 0 || event.ctrlKey || (event.target as Element | null)?.closest?.("[data-no-pan]")) return;
      pointers.set(event.pointerId, inBox(event));
      if (pointers.size === 2) { pinch = { distance: spread(), view: now.current }; press = null; return; }
      press = { ...inBox(event), view: now.current, moved: false };
    };
    const onMove = (event: PointerEvent) => {
      if (!pointers.has(event.pointerId)) return;
      pointers.set(event.pointerId, inBox(event));
      if (pinch && pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const middle = { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 };
        const from = pinch.view;
        const k = Math.max(1, Math.min(most, from.k * (spread() / Math.max(1, pinch.distance))));
        step(kept({ k, x: middle.x - ((middle.x - from.x) * k) / from.k, y: middle.y - ((middle.y - from.y) * k) / from.k }));
        return;
      }
      if (!press) return;
      const at = inBox(event);
      if (!press.moved && Math.hypot(at.x - press.x, at.y - press.y) < DRAG_FROM) return;
      if (!press.moved) { press.moved = true; svg.setPointerCapture?.(event.pointerId); }
      step(kept({ ...press.view, x: press.view.x + at.x - press.x, y: press.view.y + at.y - press.y }));
    };
    const onUp = (event: PointerEvent) => {
      pointers.delete(event.pointerId);
      if (pointers.size < 2) pinch = null;
      if (press?.moved) {
        // A drag is not a click on what it began over: the click that ends it (if one comes, at once) is let go.
        const swallow = (click: MouseEvent) => { click.stopPropagation(); click.preventDefault(); };
        svg.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => svg.removeEventListener("click", swallow, { capture: true }), 0);
      }
      press = null;
    };
    const onDouble = (event: MouseEvent) => {
      if ((event.target as Element | null)?.closest?.("[data-no-pan], [role='button']")) return;
      settle(WHOLE);
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    svg.addEventListener("pointerdown", onDown);
    svg.addEventListener("pointermove", onMove);
    svg.addEventListener("pointerup", onUp);
    svg.addEventListener("pointercancel", onUp);
    svg.addEventListener("dblclick", onDouble);
    return () => {
      clearTimeout(timer);
      svg.removeEventListener("wheel", onWheel);
      svg.removeEventListener("pointerdown", onDown);
      svg.removeEventListener("pointermove", onMove);
      svg.removeEventListener("pointerup", onUp);
      svg.removeEventListener("pointercancel", onUp);
      svg.removeEventListener("dblclick", onDouble);
    };
  }, [svg, box, kept, zoomAt, most, step, settle]);

  // Scrolled by its bar (or a wheel, or the keys): the drawing is shown as far down.
  useEffect(() => {
    if (!box) return;
    const onScroll = () => {
      const y = -box.scrollTop;
      if (Math.abs(y - now.current.y) > 0.5) step(kept({ ...now.current, y }));
    };
    box.addEventListener("scroll", onScroll, { passive: true });
    return () => box.removeEventListener("scroll", onScroll);
  }, [box, kept, step]);

  const fit = useCallback(() => settle(WHOLE), [settle]);
  // A button's zoom is one step: shown at once.
  const zoomBy = useCallback((factor: number) => {
    zoomAt(factor, { x: width / 2, y: shown / 2 });
    settle(now.current);
  }, [zoomAt, settle, width, shown]);
  const local = useCallback((clientX: number, clientY: number) => {
    const box = svg?.getBoundingClientRect();
    const { k, x, y } = now.current;
    return { x: (clientX - (box?.left ?? 0) - x) / k, y: (clientY - (box?.top ?? 0) - y) / k };
  }, [svg]);
  const setGroup = useCallback((element: SVGGElement | null) => { group.current = element; }, []);
  const setPinned = useCallback((element: SVGGElement | null) => { pinnedGroup.current = element; }, []);
  const pin = useCallback((x: number) => ({ [PIN]: x, transform: pinnedTransform(view, x) }) as { "data-pin-x": number; transform: string },
    [view]);

  return {
    ref: setSvg, transform: `translate(${view.x},${view.y}) scale(${view.k})`, group: setGroup, zoomed: view.k > 1.001, scale: view.k,
    fit, zoomBy, local, hinted, pinned: setPinned, pin, scroller: setBox,
  };
}

/** Zoom in, out, and the whole again; and the hint a plain wheel brings. Placed by `style` over the drawing. */
export function ZoomButtons({ zoom: zoomed, style, label }: { zoom: SvgZoom; style: CSSProperties; label: string }) {
  return (
    <div style={{ position: "absolute", ...style }} className="svg-zoom">
      <Group gap={4} wrap="nowrap" role="group" aria-label={`Zoom ${label}`}>
        <Tooltip label="Zoom in (or Ctrl/⌘ and the wheel, or pinch)" withinPortal={false}>
          <ActionIcon size="sm" variant="default" aria-label="Zoom in" onClick={() => zoomed.zoomBy(1.5)}>+</ActionIcon>
        </Tooltip>
        <ActionIcon size="sm" variant="default" aria-label="Zoom out" disabled={!zoomed.zoomed} onClick={() => zoomed.zoomBy(1 / 1.5)}>−</ActionIcon>
        <ActionIcon size="sm" variant="default" aria-label="Fit the whole" disabled={!zoomed.zoomed} onClick={zoomed.fit}
          title="The whole again (or double-click)" style={{ width: "auto", padding: "0 6px", fontSize: 11 }}>fit</ActionIcon>
      </Group>
      {/* Under the buttons, from the side they are placed by, not moving them. */}
      {zoomed.hinted && (
        <div role="status" style={{ position: "absolute", top: "calc(100% + 4px)", ...(style.left !== undefined ? { left: 0 } : { right: 0 }),
          whiteSpace: "nowrap", fontSize: 11, padding: "2px 6px", borderRadius: 4, background: "rgba(5, 6, 11, 0.9)",
          color: "#c8d3f5", border: "1px solid rgba(92, 225, 255, 0.35)" }}>
          Ctrl/⌘ and scroll, or pinch, to zoom · drag to move
        </div>
      )}
    </div>
  );
}
