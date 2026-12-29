/** When the canvas's lines are routed: only when what the router reads says
 * something else (never for pointing at a card or selecting one); stretched
 * while a card is dragged and routed when it is dropped; those shown only
 * while a card is pointed at, over the others; in a worker where there is
 * one, in place where not, the same routes either way. The canvas is drawn
 * by React Flow, which jsdom lets measure nothing: what it measures with is
 * stood in for here. */

import { MantineProvider } from "@mantine/core";
import { act, cleanup, fireEvent, render, renderHook, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import SessionCanvas from "./SessionCanvas";
import { canvasLayout, type ExecutionGraph } from "./canvas";
import { type LaidRoute, type Rect, rerouteMoved, routedAgain, type RoutedWire, routesOf, type RoutingInput } from "./orthogonal";
import { overlaps, type Point } from "./routes";
import { useRoutes } from "./useRoutes";

/** A worker as `useRoutes` uses one: asked, it answers when the test says (`answer`), unless stopped before. */
class FakeWorker {
  static made: FakeWorker[] = [];
  /** The inputs workers were asked to route. */
  static asked: RoutingInput[] = [];
  /** Every worker still at it answers. */
  static answer() {
    act(() => {
      for (const worker of FakeWorker.made) {
        const input = worker.routing;
        worker.routing = null;
        if (input) worker.onmessage?.({ data: routesOf(input) } as MessageEvent<Map<string, RoutedWire>>);
      }
    });
  }
  onmessage: ((event: MessageEvent<Map<string, RoutedWire>>) => void) | null = null;
  onerror: (() => void) | null = null;
  private routing: RoutingInput | null = null;
  constructor() { FakeWorker.made.push(this); }
  postMessage(input: RoutingInput) {
    // As a worker is handed it: a copy.
    this.routing = structuredClone(input);
    FakeWorker.asked.push(this.routing);
  }
  terminate() { this.routing = null; }
}
const withWorker = () => vi.stubGlobal("Worker", FakeWorker);
beforeEach(() => {
  FakeWorker.made = [];
  FakeWorker.asked = [];
});
afterEach(() => vi.unstubAllGlobals());

const rect = (id: string, x: number, y: number, width: number, height: number): Rect => ({ id, x, y, width, height });
const straight = (points: Point[]) =>
  points.slice(1).every((point, at) => Math.abs(point.x - points[at]!.x) < 0.5 || Math.abs(point.y - points[at]!.y) < 0.5);

/** Two cards side by side with a line between them, a third below with a line to the first; the second moved down
 * by `down`, so that its line is routed again. */
function moved(down: number): RoutingInput {
  const cards = [rect("a", 0, 0, 100, 40), rect("b", 300, down, 100, 40), rect("c", 0, 200, 100, 40)];
  const ab: Point[] = [{ x: 100, y: 20, anchor: "a" }, { x: 300, y: 20, anchor: "b" }];
  const ca: Point[] = [{ x: 100, y: 220, anchor: "c" }, { x: 130, y: 220 }, { x: 130, y: 30 }, { x: 100, y: 30, anchor: "a" }];
  const routes: LaidRoute[] = [
    { id: "ab", laid: ab, moved: ab.map((point) => (point.anchor === "b" ? { ...point, y: point.y + down } : point)) },
    { id: "ca", laid: ca, moved: ca },
  ];
  return { routes, cards, moved: down ? ["b"] : [], frames: [rect("frame", -50, -50, 250, 400)], round: { a: ["frame"], c: ["frame"] } };
}

describe("the router asked with plain data", () => {
  it("routes as it does asked with the frames round a node as a function, also once copied to a worker", () => {
    const input = moved(120);
    const round = (node: string) => (node === "a" || node === "c" ? ["frame"] : []);
    const expected = rerouteMoved(input.routes, input.cards, new Set(["b"]), input.frames, round);
    expect(routedAgain(input)).toBe(true);
    expect(routesOf(input)).toEqual(expected);
    expect(routesOf(structuredClone(input))).toEqual(expected);
    expect(routesOf(JSON.parse(JSON.stringify(input)) as RoutingInput)).toEqual(expected);
    // Routed again out of its frame; the other as laid out.
    expect(expected.get("ab")).toMatchObject({ pinched: false });
    expect(expected.get("ab")!.points).not.toEqual(input.routes[0]!.moved);
    expect(expected.get("ca")!.points).toEqual(input.routes[1]!.moved);
  });

  it("has nothing to route where nothing moved: every line as laid out", () => {
    const input = moved(0);
    expect(routedAgain(input)).toBe(false);
    expect([...routesOf(input)].map(([id, wire]) => [id, wire.points])).toEqual(input.routes.map((route) => [route.id, route.laid]));
  });

  it("keeps a line routed again off the lines already drawn, which it is told of", () => {
    const input = moved(120);
    const alone = routesOf(input).get("ab")!.points;
    // A line drawn where it would run by itself: over it, it runs elsewhere.
    const over = routesOf({ ...input, placed: [alone] }).get("ab")!;
    expect(over.pinched).toBe(false);
    expect(straight(over.points)).toBe(true);
    expect(over.points).not.toEqual(alone);
    expect(overlaps([over.points.slice(1, -1), alone.slice(1, -1)])).toBe(0);
  });
});

describe("routes kept for what the router read", () => {
  it("are the same routes, not routed again, for an input that says the same; others for one that says something else", () => {
    const { result, rerender } = renderHook((input: RoutingInput) => useRoutes(input), { initialProps: moved(120) });
    const first = result.current;
    expect(first.routes).toEqual(routesOf(moved(120)));
    rerender(moved(120));
    expect(result.current).toBe(first);
    rerender(moved(160));
    expect(result.current.routes).toEqual(routesOf(moved(160)));
    expect(result.current.routes).not.toEqual(first.routes);
    // Back where it was: as routed then.
    rerender(moved(120));
    expect(result.current).toBe(first);
  });

  it("are found by a worker where there is one: till it answers, the routes before, with the input they were for", () => {
    withWorker();
    const { result, rerender } = renderHook((input: RoutingInput) => useRoutes(input), { initialProps: moved(0) });
    // Nothing to route: known at once, the worker not asked.
    expect(result.current.routes).toEqual(routesOf(moved(0)));
    expect(FakeWorker.asked).toEqual([]);
    const before = result.current;
    rerender(moved(120));
    expect(result.current).toBe(before);
    expect(FakeWorker.asked).toEqual([moved(120)]);
    FakeWorker.answer();
    expect(result.current.routes).toEqual(routesOf(moved(120)));
    expect(result.current.of).toEqual(moved(120));
    // Known from here on: asked nothing again.
    rerender(moved(0));
    rerender(moved(120));
    expect(result.current.routes).toEqual(routesOf(moved(120)));
    expect(FakeWorker.asked).toHaveLength(1);
  });

  it("are never those of an input that is no longer the one drawn", () => {
    withWorker();
    const { result, rerender } = renderHook((input: RoutingInput) => useRoutes(input), { initialProps: moved(0) });
    const seen = [result.current];
    rerender(moved(120));
    // Before the worker answers, something else is to be drawn.
    rerender(moved(160));
    seen.push(result.current);
    FakeWorker.answer();
    seen.push(result.current);
    FakeWorker.answer();
    seen.push(result.current);
    expect(result.current.routes).toEqual(routesOf(moved(160)));
    for (const routed of seen) expect(routed.routes).not.toEqual(routesOf(moved(120)));
  });
});

const node = (name: string, category: string, extra: Record<string, unknown> = {}) => ({
  name, id: name, component: name, category, requires: [], wraps: [], activates: [], reads: [], writes: [],
  cadence: null, keys_unknown: null, cadence_unknown: false, ...extra });

/** Three components in the session's panel, two steps in a hook's frame: what the steps and the optimizer need
 * is always drawn; what `train` brings along (`data`), only while one of the two is pointed at. */
const GRAPH = {
  session_type: "training", max_iterations: 10, epochs: null, planned: true, problems: [],
  nodes: [node("optimizer", "resource"), node("model", "resource", { tier: null }), node("data", "resource"),
    node("logger", "hook", { tier: "default" }), node("train", "step"), node("evaluate", "step")],
  edges: [
    { source: "train", target: "optimizer", kind: "requires", asked: "optimizer" },
    { source: "optimizer", target: "model", kind: "requires", asked: "model" },
    { source: "evaluate", target: "model", kind: "requires", asked: "model" },
    { source: "train", target: "data", kind: "companion", asked: "data" },
  ],
  role_bindings: [], consumer_bindings: [], imported: [], dataflow: [], setup: [],
  pre_iteration: [{ node: "logger", method: "pre_iteration_callback" }],
  steps: [{ node: "train", method: "step" }, { node: "evaluate", method: "step" }],
  post_iteration: [{ node: "logger", method: "post_iteration_callback" }],
  teardown: [], text: "",
} as unknown as ExecutionGraph;
const LAYOUT = canvasLayout({ graph: GRAPH, base: { kind: "mapping", entries: [] } as never, sessionFile: "session.yaml", components: [], files: undefined, changed: [] });
const ALWAYS = LAYOUT.edges.filter((edge) => !edge.onRequest).map((edge) => edge.id);
const ASKED = LAYOUT.edges.find((edge) => edge.onRequest)!.id;
const KEPT = "naavik.canvas.v1:session.yaml";

const VIEW = { width: 1200, height: 900 };
const real = {
  observer: globalThis.ResizeObserver,
  width: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")!,
  height: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!,
  rect: Element.prototype.getBoundingClientRect,
  matrix: Object.getOwnPropertyDescriptor(globalThis, "DOMMatrixReadOnly"),
};

describe("the lines of a canvas", () => {
  // What React Flow measures with: every node as large as it is styled, the canvas as large as `VIEW`, unzoomed.
  beforeAll(() => {
    globalThis.ResizeObserver = class {
      constructor(private readonly seen: ResizeObserverCallback) {}
      observe(target: Element) { setTimeout(() => this.seen([{ target } as ResizeObserverEntry], this)); }
      unobserve() {}
      disconnect() {}
    };
    const size = (side: "width" | "height") => function size(this: HTMLElement) {
      return this.classList.contains("react-flow") ? VIEW[side] : parseFloat(this.style[side]) || 10;
    };
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: size("width") });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: size("height") });
    Element.prototype.getBoundingClientRect = function rect(this: Element) {
      const [width, height] = this.classList.contains("react-flow") ? [VIEW.width, VIEW.height] : [0, 0];
      return { x: 0, y: 0, left: 0, top: 0, width, height, right: width, bottom: height, toJSON: () => ({}) };
    };
    Object.defineProperty(globalThis, "DOMMatrixReadOnly", { configurable: true, writable: true, value: class { m22 = 1; } });
  });
  afterAll(() => {
    globalThis.ResizeObserver = real.observer;
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", real.width);
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", real.height);
    Element.prototype.getBoundingClientRect = real.rect;
    if (real.matrix) Object.defineProperty(globalThis, "DOMMatrixReadOnly", real.matrix);
    else delete (globalThis as { DOMMatrixReadOnly?: unknown }).DOMMatrixReadOnly;
  });
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);

  /** Each line drawn, by its edge: its path. */
  const lines = (): Record<string, string> => Object.fromEntries([...document.querySelectorAll(".react-flow__edge")]
    .map((edge) => [edge.getAttribute("data-id")!, edge.querySelector("path.react-flow__edge-path")!.getAttribute("d")!]));
  const always = () => Object.fromEntries(Object.entries(lines()).filter(([id]) => ALWAYS.includes(id)));
  /** A drawn path's points: its ends and its corners (each rounded: a curve about it). */
  const corners = (path: string): Point[] => {
    const numbers = (text: string) => text.trim().split(/\s+/).map(Number);
    const parts = [...path.matchAll(/([MLQ])([^MLQ]+)/g)].map(([, kind, text]) => ({ kind, at: numbers(text!) }));
    return parts.filter(({ kind }, index) => kind === "Q" || index === 0 || index === parts.length - 1).map(({ at }) => ({ x: at[0]!, y: at[1]! }));
  };
  const card = (id: string) => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!;
  /** The canvas drawn, its lines too. */
  const open = async () => {
    render(<MantineProvider><SessionCanvas session="session.yaml" nodes={LAYOUT.nodes} edges={LAYOUT.edges} onOpen={() => {}} /></MantineProvider>);
    await waitFor(() => expect(Object.keys(lines()).sort()).toEqual([...ALWAYS].sort()));
  };
  /** A mouse event as a browser sends one (React Flow's drag reads its window). */
  const mouse = (target: Element, type: string, x = 300, y = 300) => act(() => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
    Object.defineProperty(event, "view", { value: window });
    target.dispatchEvent(event);
  });
  /** `id` grabbed and dragged right and down, not let go of. */
  const drag = (id: string, by: number) => {
    mouse(card(id), "mousedown");
    for (const part of [0.5, 1]) mouse(document.body, "mousemove", 300 + by * part, 300 + by * part * 0.5);
  };
  const drop = () => mouse(document.body, "mouseup");
  const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  it.each([["nothing moved", null], ["a card moved", { optimizer: { parent: "panel-own", x: 60, y: 170 } }]])(
    "stay as drawn when a card is pointed at or selected: %s", async (_, kept) => {
      withWorker();
      if (kept) localStorage.setItem(KEPT, JSON.stringify(kept));
      await open();
      FakeWorker.answer();
      const [drawn, asked] = [lines(), FakeWorker.asked.length];
      expect(asked).toBe(kept ? 1 : 0);
      for (const id of ["optimizer", "model", "evaluate", "train"]) {
        fireEvent.mouseEnter(card(id));
        expect(always()).toEqual(drawn);
        fireEvent.mouseLeave(card(id));
        expect(lines()).toEqual(drawn);
      }
      for (const type of ["mousedown", "mouseup", "click"]) mouse(card("model"), type);
      await waitFor(() => expect(card("model").className).toContain("selected"));
      await wait(50);
      expect(lines()).toEqual(drawn);
      // The router was asked nothing more.
      expect(FakeWorker.asked).toHaveLength(asked);
    }, 20_000);

  it("stretch with a card dragged, also while it pauses, and are routed when it is dropped: as a canvas opened with it there", async () => {
    await open();
    const laid = lines();
    drag("optimizer", 400);
    const stretched = lines();
    expect(card("optimizer").className).toContain("dragging");
    expect(stretched["requires-train-optimizer-optimizer"]).not.toBe(laid["requires-train-optimizer-optimizer"]);
    expect(stretched["requires-evaluate-model-model"]).toBe(laid["requires-evaluate-model-model"]);
    await wait(400);
    expect(lines()).toEqual(stretched);
    drop();
    await waitFor(() => expect(lines()).not.toEqual(stretched));
    const routed = lines();
    for (const path of Object.values(routed)) expect(straight(corners(path))).toBe(true);
    expect(localStorage.getItem(KEPT)).toContain("optimizer");
    cleanup();
    await open();
    expect(lines()).toEqual(routed);
  }, 20_000);

  it.each([["in place", false], ["by a worker", true]])(
    "shown only while a card is pointed at are routed over the others, which stay as drawn: %s", async (_, worker) => {
      if (worker) withWorker();
      // What `train` brings along, moved: its line is routed again.
      localStorage.setItem(KEPT, JSON.stringify({ data: { parent: "panel-own", x: 300, y: 130 }, optimizer: { parent: "panel-own", x: 130, y: 170 } }));
      await open();
      FakeWorker.answer();
      const [drawn, asked] = [lines(), FakeWorker.asked.length];
      fireEvent.mouseEnter(card("train"));
      FakeWorker.answer();
      expect(Object.keys(lines()).sort()).toEqual([...ALWAYS, ASKED].sort());
      expect(always()).toEqual(drawn);
      const over = corners(lines()[ASKED]!);
      expect(straight(over)).toBe(true);
      expect(overlaps([over.slice(1, -1), ...Object.values(drawn).map((path) => corners(path).slice(1, -1))])).toBe(0);
      // Only that line was routed.
      expect(FakeWorker.asked.slice(asked).map((input) => input.routes.map((route) => route.id))).toEqual(worker ? [[ASKED]] : []);
      fireEvent.mouseLeave(card("train"));
      expect(lines()).toEqual(drawn);
    }, 20_000);

  it("stay stretched after a drop until the worker has routed them: then as routed in place; a place left before that is never drawn", async () => {
    withWorker();
    await open();
    expect(FakeWorker.asked).toEqual([]);
    drag("optimizer", 300);
    drop();
    await wait(50);
    // Dropped again elsewhere before the worker answered.
    drag("optimizer", 100);
    const stretched = lines();
    drop();
    await wait(50);
    expect(lines()).toEqual(stretched);
    FakeWorker.answer();
    await waitFor(() => expect(lines()).not.toEqual(stretched));
    const routed = lines();
    FakeWorker.answer();
    expect(lines()).toEqual(routed);
    // In place, with no worker: the same.
    cleanup();
    vi.unstubAllGlobals();
    await open();
    expect(lines()).toEqual(routed);
  }, 20_000);
});
