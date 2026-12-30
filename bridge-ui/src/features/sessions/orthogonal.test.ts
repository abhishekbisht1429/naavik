import { describe, expect, it } from "vitest";

import { canvasLayout, type ExecutionGraph } from "./canvas";
import { type LaidRoute, nudge, type Rect, rerouteMoved, routeWires, stretched, type Wire } from "./orthogonal";
import { overlaps, type Point, sharedLength } from "./routes";

const rect = (id: string, x: number, y: number, width: number, height: number): Rect => ({ id, x, y, width, height });
const straight = (points: Point[]) =>
  points.slice(1).every((point, at) => Math.abs(point.x - points[at]!.x) < 0.5 || Math.abs(point.y - points[at]!.y) < 0.5);
/** How many times the route passes `frame`'s edge. */
const crossings = (points: Point[], frame: Rect) => {
  const within = (p: Point) => p.x > frame.x && p.x < frame.x + frame.width && p.y > frame.y && p.y < frame.y + frame.height;
  let count = 0;
  let was: boolean | null = null;
  for (let at = 1; at < points.length; at += 1) {
    for (let t = 0; t <= 1; t += 0.01) {
      const now = within({ x: points[at - 1]!.x + (points[at]!.x - points[at - 1]!.x) * t, y: points[at - 1]!.y + (points[at]!.y - points[at - 1]!.y) * t });
      if (was !== null && now !== was) count += 1;
      was = now;
    }
  }
  return count;
};
/** The shortest distance from the route's runs (but its first and last, at its pins) to `card`. */
const clearance = (points: Point[], card: Rect) => {
  let least = Infinity;
  for (let at = 2; at < points.length - 1; at += 1) {
    const [a, b] = [points[at - 1]!, points[at]!];
    for (let t = 0; t <= 1; t += 0.05) {
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      const dx = Math.max(card.x - p.x, 0, p.x - card.x - card.width);
      const dy = Math.max(card.y - p.y, 0, p.y - card.y - card.height);
      least = Math.min(least, Math.max(dx, dy));
    }
  }
  return least;
};
const wire = (id: string, from: Wire["from"], to: Wire["to"], outOf: string[] = [], into: string[] = []): Wire => ({ id, from, to, outOf, into });

describe("a line routed between two pins", () => {
  const source = rect("a", 0, 0, 100, 40);
  const target = rect("b", 300, 200, 100, 40);

  it("leaves and enters its pins straight, at right angles throughout", () => {
    const routed = routeWires({ cards: [source, target], frames: [], wires: [
      wire("w", { x: 100, y: 20, side: "right", node: "a" }, { x: 350, y: 200, side: "top", node: "b" })] }).get("w")!;
    expect(routed.pinched).toBe(false);
    expect(straight(routed.points)).toBe(true);
    expect(routed.points[0]).toEqual({ x: 100, y: 20 });
    expect(routed.points[1]!.y).toBe(20);
    expect(routed.points.at(-1)).toEqual({ x: 350, y: 200 });
    expect(routed.points.at(-2)!.x).toBe(350);
  });

  it("goes round a card in its way, never through it, keeping clear of it", () => {
    const between = rect("between", 160, -40, 60, 200);
    const routed = routeWires({ cards: [source, target, between], frames: [], wires: [
      wire("w", { x: 100, y: 20, side: "right", node: "a" }, { x: 300, y: 220, side: "left", node: "b" })] }).get("w")!;
    expect(routed.pinched).toBe(false);
    expect(clearance(routed.points, between)).toBeGreaterThanOrEqual(8);
  });

  it("goes round a card that other wires join inside of, as the run order strip", () => {
    const strip = rect("strip", 180, -100, 34, 400);
    const routed = routeWires({ cards: [source, target, strip], frames: [], wires: [
      wire("marker", { x: 100, y: 10, side: "right", node: "a" }, { x: 197, y: 10, side: "left", node: "strip" }),
      wire("past", { x: 100, y: 30, side: "right", node: "a" }, { x: 300, y: 220, side: "left", node: "b" })] });
    expect(routed.get("marker")).toEqual({ points: [{ x: 100, y: 10 }, { x: 197, y: 10 }], pinched: false });
    expect(routed.get("past")!.pinched).toBe(false);
    expect(clearance(routed.get("past")!.points, strip)).toBeGreaterThan(0);
  });

  it("is at right angles exactly, wherever its pins are", () => {
    const routed = routeWires({ cards: [source, target], frames: [], wires: [
      wire("w", { x: 100, y: 20.3, side: "right", node: "a" }, { x: 351.333, y: 200, side: "top", node: "b" })] }).get("w")!;
    expect(routed.points.slice(1).every((point, at) => point.x === routed.points[at]!.x || point.y === routed.points[at]!.y)).toBe(true);
  });

  it("is the same route each time", () => {
    const input = () => ({ cards: [source, target, rect("between", 160, -40, 60, 200)], frames: [], wires: [
      wire("w", { x: 100, y: 20, side: "right", node: "a" }, { x: 300, y: 220, side: "left", node: "b" })] });
    expect(routeWires(input()).get("w")).toEqual(routeWires(input()).get("w"));
  });
});

describe("frames", () => {
  // A step in two nested frames; a resource above them all.
  const outer = rect("outer", 0, 100, 400, 300);
  const inner = rect("inner", 20, 140, 360, 240);
  const step = rect("step", 120, 220, 160, 40);
  const resource = rect("resource", 150, 0, 100, 40);

  it("crosses each frame round only one end exactly once, outward from the source's", () => {
    const routed = routeWires({ cards: [step, resource], frames: [outer, inner], wires: [
      wire("needs", { x: 120, y: 240, side: "left", node: "step" }, { x: 200, y: 40, side: "bottom", node: "resource" },
        ["inner", "outer"], [])] }).get("needs")!;
    expect(routed.pinched).toBe(false);
    expect(crossings(routed.points, inner)).toBe(1);
    expect(crossings(routed.points, outer)).toBe(1);
  });

  it("leaves nested frames the short way, whichever way it goes out of them", () => {
    // Out of the step's left, up and right into the resource: no detour round the frames' bottoms.
    const routed = routeWires({ cards: [step, rect("resource", -150, 0, 100, 40)], frames: [outer, inner], wires: [
      wire("needs", { x: 120, y: 240, side: "left", node: "step" }, { x: -100, y: 40, side: "bottom", node: "resource" },
        ["inner", "outer"], [])] }).get("needs")!;
    expect(routed.pinched).toBe(false);
    expect(Math.max(...routed.points.map((point) => point.y))).toBe(240);
    expect(routed.points.length).toBeLessThanOrEqual(4);
  });

  it("never leaves a frame round both its ends, even where that is shorter", () => {
    const below = rect("below", 120, 300, 160, 40);
    const routed = routeWires({ cards: [step, below], frames: [outer, inner], wires: [
      wire("side", { x: 120, y: 330, side: "left", node: "below" }, { x: 120, y: 230, side: "left", node: "step" })] }).get("side")!;
    expect(routed.pinched).toBe(false);
    expect(crossings(routed.points, inner)).toBe(0);
    expect(crossings(routed.points, outer)).toBe(0);
  });

  it("keeps inside a frame it ends in, off its edges", () => {
    // From the step down to the top of the outer frame's after bar, the inner frame (with its bar) near the outer's edges.
    const near = rect("inner", 12, 140, 376, 240);
    const bars = [{ ...near, y: 346, height: 34 }, { ...outer, y: 396, height: 34 }];
    const tall = { ...outer, height: 330 };
    const routed = routeWires({ cards: [step, ...bars], frames: [tall, near], wires: [
      wire("keys", { x: 250, y: 260, side: "bottom", node: "step" }, { x: 200, y: 396, side: "top", node: "outer" },
        ["inner", "outer"])] }).get("keys")!;
    expect(routed.pinched).toBe(false);
    expect(routed.points.every((point) => point.x > 5 && point.x < 395)).toBe(true);
  });

  it("goes round a frame round neither end rather than through it", () => {
    const frame = rect("frame", 150, -50, 60, 250);
    const routed = routeWires({ cards: [rect("a", 0, 0, 100, 40), rect("b", 300, 0, 100, 40)], frames: [frame], wires: [
      wire("w", { x: 100, y: 20, side: "right", node: "a" }, { x: 300, y: 20, side: "left", node: "b" })] }).get("w")!;
    expect(routed.pinched).toBe(false);
    expect(crossings(routed.points, frame)).toBe(0);
  });

  it("says so when there is no room to keep the rules", () => {
    // The target is shut in a frame the wire may not enter.
    const shut = rect("shut", 280, 180, 140, 80);
    const routed = routeWires({ cards: [source(), rect("b", 300, 200, 100, 40)], frames: [shut], wires: [
      wire("w", { x: 100, y: 20, side: "right", node: "a" }, { x: 350, y: 200, side: "top", node: "b" })] }).get("w")!;
    expect(routed.pinched).toBe(true);
    function source() { return rect("a", 0, 0, 100, 40); }
  });
});

describe("lines kept apart", () => {
  it("never runs two lines along one line: those sharing a corridor are spread across it", () => {
    // Three sources down the left, three targets down the right: their verticals share the corridor between.
    const cards = [0, 1, 2].flatMap((at) => [rect(`s${at}`, 0, at * 80, 100, 40), rect(`t${at}`, 400, 240 + at * 80, 100, 40)]);
    const wires = [0, 1, 2].map((at) => wire(`w${at}`, { x: 100, y: at * 80 + 20, side: "right", node: `s${at}` },
      { x: 400, y: 260 + at * 80, side: "left", node: `t${at}` }));
    const routed = routeWires({ cards, frames: [], wires });
    expect([...routed.values()].every((item) => !item.pinched)).toBe(true);
    expect(overlaps([...routed.values()].map((item) => item.points))).toBe(0);
  });

  it("keeps a new line off one already drawn", () => {
    const placed = [[{ x: 100, y: 20 }, { x: 200, y: 20 }, { x: 200, y: 220 }, { x: 300, y: 220 }]];
    const routed = routeWires({ cards: [rect("a", 0, 0, 100, 40), rect("b", 300, 200, 100, 40)], frames: [], placed, wires: [
      wire("w", { x: 100, y: 30, side: "right", node: "a" }, { x: 300, y: 230, side: "left", node: "b" })] });
    expect(overlaps([...placed, routed.get("w")!.points])).toBe(0);
    // What was drawn is left as it was.
    expect(placed[0]).toEqual([{ x: 100, y: 20 }, { x: 200, y: 20 }, { x: 200, y: 220 }, { x: 300, y: 220 }]);
  });

  it("keeps a new line off one drawn just beside where it would go", () => {
    // The target's pin is 1 px from a line already drawn up past it: the new line keeps the spacing off it.
    const placed = [[{ x: 99, y: 400 }, { x: 99, y: -100 }]];
    const routed = routeWires({ cards: [rect("a", 150, 300, 100, 40), rect("b", 50, 0, 100, 40)], frames: [], placed, wires: [
      wire("w", { x: 150, y: 320, side: "left", node: "a" }, { x: 100, y: 40, side: "bottom", node: "b" })] }).get("w")!;
    const verticals = routed.points.slice(1).flatMap((point, at) => (point.x === routed.points[at]!.x
      ? [{ x: point.x, length: Math.abs(point.y - routed.points[at]!.y) }] : []));
    expect(verticals.filter((run) => run.length > 20).every((run) => Math.abs(run.x - 99) >= 7.5)).toBe(true);
  });

  it("spreads runs on one line apart, in the order that keeps them from crossing, within their corridor", () => {
    // Two verticals on x = 50: one turning left at both ends, one turning right.
    const left = { points: [{ x: 50, y: -10 }, { x: 20, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 100 }, { x: 20, y: 100 }, { x: 20, y: 110 }], movable: true };
    const right = { points: [{ x: 50, y: -10 }, { x: 80, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 100 }, { x: 80, y: 100 }, { x: 80, y: 110 }], movable: true };
    nudge([left, right], [rect("wall-left", -100, -50, 130, 200), rect("wall-right", 70, -50, 100, 200)], 8);
    const [l, r] = [left.points[2]!.x, right.points[2]!.x];
    expect(l).toBeLessThan(r);
    expect(r - l).toBeGreaterThan(0);
    expect(l).toBeGreaterThan(30);
    expect(r).toBeLessThan(70);
  });
});

describe("routes as cards are dragged", () => {
  // Two cards side by side, a line between them; a third card below, with a line to the first.
  const cards = [rect("a", 0, 0, 100, 40), rect("b", 300, 0, 100, 40), rect("c", 0, 200, 100, 40)];
  const laidAB: Point[] = [{ x: 100, y: 20, anchor: "a" }, { x: 300, y: 20, anchor: "b" }];
  const laidCA: Point[] = [{ x: 100, y: 220, anchor: "c" }, { x: 130, y: 220 }, { x: 130, y: 30 }, { x: 100, y: 30, anchor: "a" }];
  const moveBy = (points: Point[], dx: number, dy: number, which: (point: Point, at: number) => boolean) =>
    points.map((point, at) => (which(point, at) ? { ...point, x: point.x + dx, y: point.y + dy } : point));
  const none = () => [];

  it("draws every route as laid out when nothing moved", () => {
    const routes: LaidRoute[] = [{ id: "ab", laid: laidAB, moved: laidAB }, { id: "ca", laid: laidCA, moved: laidCA }];
    const drawn = rerouteMoved(routes, cards, new Set(), [], none);
    expect(drawn.get("ab")).toEqual({ points: laidAB, pinched: false });
    expect(drawn.get("ca")).toEqual({ points: laidCA, pinched: false });
  });

  it("routes again only the lines a moved card's ends are on, round the cards where they are now", () => {
    const moved = cards.map((card) => (card.id === "b" ? { ...card, y: 120 } : card));
    const routes: LaidRoute[] = [
      { id: "ab", laid: laidAB, moved: moveBy(laidAB, 0, 120, (point) => point.anchor === "b") },
      { id: "ca", laid: laidCA, moved: laidCA },
    ];
    const drawn = rerouteMoved(routes, moved, new Set(["b"]), [], none);
    expect(drawn.get("ca")!.points).toEqual(laidCA);
    const ab = drawn.get("ab")!;
    expect(ab.pinched).toBe(false);
    expect(ab.points[0]).toMatchObject({ x: 100, y: 20 });
    expect(ab.points.at(-1)).toMatchObject({ x: 300, y: 140 });
    expect(straight(ab.points)).toBe(true);
    expect(overlaps([ab.points, laidCA])).toBe(0);
  });

  it("routes again a line a moved card now lies on, though neither of its ends moved", () => {
    // The third card dragged up onto the line between the first two.
    const moved = cards.map((card) => (card.id === "c" ? { ...card, x: 170, y: 0 } : card));
    const routes: LaidRoute[] = [
      { id: "ab", laid: laidAB, moved: laidAB },
      { id: "ca", laid: laidCA, moved: moveBy(laidCA, 170, -200, (point) => point.anchor === "c") },
    ];
    const drawn = rerouteMoved(routes, moved, new Set(["c"]), [], none);
    expect(drawn.get("ab")!.points).not.toEqual(laidAB);
    expect(clearance(drawn.get("ab")!.points, moved[2]!)).toBeGreaterThan(0);
  });

  it("says so when a card is dragged where its line has no room", () => {
    // The second card dragged onto the first: its pin inside it.
    const moved = cards.map((card) => (card.id === "b" ? { ...card, x: 20, y: 10 } : card));
    const routes: LaidRoute[] = [{ id: "ab", laid: laidAB, moved: moveBy(laidAB, -280, 10, (point) => point.anchor === "b") }];
    expect(rerouteMoved(routes, moved, new Set(["b"]), [], none).get("ab")!.pinched).toBe(true);
  });
});

describe("a step needing a step, laid out", () => {
  const node = (name: string, category: string, extra: Record<string, unknown> = {}) => ({
    name, id: name, component: name, category, requires: [], wraps: [], activates: [], reads: [], writes: [],
    cadence: null, keys_unknown: null, cadence_unknown: false, ...extra });
  const steps = ["load", "forward", "loss", "backward"];
  const graph = {
    session_type: "training", max_iterations: 10, epochs: null, planned: true, problems: [],
    nodes: [node("model", "resource", { tier: null }), node("outer", "hook", { tier: "default" }), node("inner", "hook", { tier: "default" }),
      ...steps.map((name) => node(name, "step"))],
    edges: [{ source: "backward", target: "forward", kind: "requires", asked: "forward" },
      { source: "loss", target: "model", kind: "requires", asked: "model" }],
    role_bindings: [], consumer_bindings: [], imported: [], dataflow: [], setup: [],
    pre_iteration: ["outer", "inner"].map((name) => ({ node: name, method: "pre_iteration_callback" })),
    steps: steps.map((name) => ({ node: name, method: "step" })),
    post_iteration: ["inner", "outer"].map((name) => ({ node: name, method: "post_iteration_callback" })),
    teardown: [], text: "",
  } as unknown as ExecutionGraph;
  const layout = canvasLayout({ graph, base: { kind: "mapping", entries: [] } as never, sessionFile: "session.yaml", components: [], files: undefined, changed: [] });
  const byId = new Map(layout.nodes.map((item) => [item.id, item]));
  const line = layout.edges.find((edge) => edge.source === "backward" && edge.target === "forward")!;

  it("stays inside the frames both steps are in", () => {
    for (const frame of ["outer", "inner"]) expect(crossings(line.route!, byId.get(frame)!)).toBe(0);
  });

  it("goes round the steps between, apart from their lines", () => {
    for (const name of ["loss"]) expect(clearance(line.route!, byId.get(name)!)).toBeGreaterThan(0);
    expect(overlaps(layout.edges.flatMap((edge) => (edge.route ? [edge.route] : [])))).toBe(0);
  });
});

describe("a wire out of a wide frame", () => {
  it("goes straight out of it on its pin's side, not across it past the card", () => {
    const frame = { id: "frame", x: 0, y: 0, width: 720, height: 400 };
    const card = { id: "step", x: 300, y: 150, width: 200, height: 80 };
    const target = { id: "resource", x: 60, y: -200, width: 100, height: 60 };
    const route = routeWires({ cards: [card, target, { ...frame, height: 40 }, { ...frame, y: 366, height: 34 }], frames: [frame], wires: [{ id: "w",
      from: { x: 500, y: 180, side: "right", node: "step" }, to: { x: 110, y: -140, side: "bottom", node: "resource" }, outOf: ["frame"], into: [] }] }).get("w")!;
    expect(route.pinched).toBe(false);
    expect(Math.max(...route.points.map((point) => point.x))).toBeGreaterThan(720);
    expect(Math.min(...route.points.filter((point) => point.y > 0).map((point) => point.x))).toBeGreaterThanOrEqual(500);
  });
});

describe("a route stretched while what it joins is dragged", () => {
  const straight = (points: { x: number; y: number }[]) => points.slice(1).every((point, at) =>
    Math.abs(point.x - points[at]!.x) < 0.01 || Math.abs(point.y - points[at]!.y) < 0.01);
  const shapes = [
    [{ x: 0, y: 0 }, { x: 100, y: 0 }],
    [{ x: 0, y: 0 }, { x: 0, y: 100 }],
    [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 80 }],
    [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 80 }, { x: 120, y: 80 }],
    [{ x: 0, y: 0 }, { x: 0, y: 30 }, { x: 50, y: 30 }, { x: 50, y: 80 }, { x: 120, y: 80 }],
  ];
  it("still ends where its ends are, every run straight", () => {
    for (const points of shapes) for (const [start, end] of [[{ x: 13, y: -7 }, { x: 0, y: 0 }], [{ x: 0, y: 0 }, { x: -9, y: 21 }], [{ x: 5, y: 6 }, { x: -8, y: 3 }]] as const) {
      const now = stretched(points, start, end);
      expect(now[0]).toMatchObject({ x: points[0]!.x + start.x, y: points[0]!.y + start.y });
      expect(now.at(-1)).toMatchObject({ x: points.at(-1)!.x + end.x, y: points.at(-1)!.y + end.y });
      expect(straight(now)).toBe(true);
    }
  });
  it("moves as it is with both ends, and is the same one when neither moved", () => {
    const points = shapes[3]!;
    expect(stretched(points, { x: 4, y: 5 }, { x: 4, y: 5 })).toEqual(points.map((point) => ({ x: point.x + 4, y: point.y + 5 })));
    expect(stretched(points, { x: 0, y: 0 }, { x: 0, y: 0 })).toBe(points);
  });
});

describe("wires of one bundle", () => {
  const cards = [rect("s", 0, 0, 100, 40), rect("t1", 300, 200, 100, 40), rect("t2", 300, 400, 100, 40)];
  const from = { x: 50, y: 40, side: "bottom" as const, node: "s" };
  const to = (node: string, y: number) => ({ x: 350, y, side: "top" as const, node });

  it("run on one line out of their pin, others apart from it", () => {
    const wires = [wire("far", from, to("t2", 400)), wire("near", from, to("t1", 200))];
    const bundled = routeWires({ cards, frames: [], wires: wires.map((item) => ({ ...item, bundle: "b" })) });
    const apart = routeWires({ cards, frames: [], wires });
    const shared = (routed: typeof apart) => sharedLength(routed.get("far")!.points, routed.get("near")!.points);
    expect(shared(bundled)).toBeGreaterThan(shared(apart));
    for (const { points, pinched } of bundled.values()) {
      expect(straight(points)).toBe(true);
      expect(pinched).toBe(false);
    }
  });

  it("are moved as one, off a line of another", () => {
    const along = (y: number, end: number): Point[] => [{ x: 0, y: 0 }, { x: 0, y }, { x: end, y }, { x: end, y: 300 }];
    const routes = [{ points: along(100, 200), movable: true, bundle: "b" }, { points: along(100, 260), movable: true, bundle: "b" },
      { points: [{ x: 20, y: 0 }, { x: 20, y: 100 }, { x: 180, y: 100 }, { x: 180, y: 0 }], movable: true }];
    nudge(routes, [], 14);
    expect(routes[0]!.points[1]!.y).toBe(routes[1]!.points[1]!.y);
    expect(Math.abs(routes[0]!.points[1]!.y - routes[2]!.points[1]!.y)).toBeGreaterThanOrEqual(13.5);
  });
});
