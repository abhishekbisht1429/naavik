/** The canvas's line router: orthogonal routes between pins, after Wybrow,
 * Marriott and Stuckey, *Orthogonal Connector Routing* (2009), with the
 * canvas's frames as one-way walls. Pure.
 *
 * 1. **Corridors.** Candidate runs lie on lines at the cards' edges (padded
 *    by `margin`), in the middle of every gap between two edges (of cards
 *    and frames), and through each pin and the end of its stub.
 * 2. **Search.** Each wire, one at a time in the order given, is the
 *    cheapest path over those lines: length, a cost per bend, more for
 *    doubling back; never through a card (a violation), kept off its margin;
 *    each frame round only one of its ends crossed once, the right way (out
 *    of one round its source, into one round its target), any other frame
 *    edge a violation; running on or crossing a line already placed costs.
 * 3. **Nudging.** Runs of different routes on one line, overlapping, are
 *    spread apart across the free width of their corridor (`spacing` apart
 *    where there is room), in the order that keeps them from crossing.
 *
 * Wires of one `bundle` are one line until they part: they may lie on each
 * other, and what they share is moved as one.
 *
 * A route that cannot avoid a violation is the one with the fewest, and is
 * reported `pinched`. */

import { LINE_GAP, type Point } from "./routes";

export type PinSide = "left" | "right" | "top" | "bottom";

export interface Rect {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One end of a wire: a pin on `node`'s `side`, which the wire leaves (or enters) straight. */
export interface WireEnd {
  x: number;
  y: number;
  side: PinSide;
  node: string;
}

export interface Wire {
  id: string;
  from: WireEnd;
  to: WireEnd;
  /** The frames round its source and not its target: crossed once, outward. */
  outOf: string[];
  /** The frames round its target and not its source: crossed once, inward. */
  into: string[];
  /** The wires it may run on, out of the same pin: parts of one line. */
  bundle?: string;
}

/** The frames a wire between two ends crosses: those round one of them and not the other. A pin on a
 * frame's own top or bottom is on one of its bars, inside it; on its left or right, outside it. */
export function framesCrossed(from: Pick<WireEnd, "node" | "side">, to: Pick<WireEnd, "node" | "side">, frames: Rect[],
  framesRound: (node: string) => string[]): Pick<Wire, "outOf" | "into"> {
  const round = ({ node, side }: Pick<WireEnd, "node" | "side">) => [
    ...((side === "top" || side === "bottom") && frames.some((frame) => frame.id === node) ? [node] : []), ...framesRound(node)];
  const [source, target] = [round(from), round(to)];
  return { outOf: source.filter((frame) => !target.includes(frame)), into: target.filter((frame) => !source.includes(frame)) };
}

export interface RouterInput {
  cards: Rect[];
  frames: Rect[];
  wires: Wire[];
  /** Routes already drawn: kept off, and crossed as little as may be. */
  placed?: Point[][];
  /** Those of them that are of a bundle: its wires may run on them. */
  parts?: { bundle: string; points: Point[] }[];
  margin?: number;
  spacing?: number;
}

export interface RoutedWire {
  points: Point[];
  /** It could not keep every rule (no room): drawn as such. */
  pinched: boolean;
}

const VECTOR: Record<PinSide, { x: number; y: number }> = {
  left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 },
};
/** Directions of travel: 0 right, 1 left, 2 down, 3 up. */
const DIRECTION = (dx: number, dy: number) => (dx > 0 ? 0 : dx < 0 ? 1 : dy > 0 ? 2 : 3);
const OPPOSITE = [1, 0, 3, 2];
const travel = (side: PinSide) => DIRECTION(VECTOR[side].x, VECTOR[side].y);

const STUB = 8;
const BEND = 30;
const FOLD = 200;
const VIOLATION = 1e5;
const MARGIN_COST = 6;
/** How near a frame's edge a run may lie along it before it costs: off it, the corridors between nested frames' edges. */
const FRAME_MARGIN = 10;
/** For each length of a line inside a frame it crosses: straight out of (and into) frames, then along outside them. */
const INSIDE_COST = 1;
const OVERLAP_COST = 16;
const CROSSING_COST = 25;

/** Whether `p` is strictly inside `rect` (grown by `grow`). */
const inside = (p: { x: number; y: number }, rect: Rect, grow = 0) =>
  p.x > rect.x - grow + 0.5 && p.x < rect.x + rect.width + grow - 0.5 && p.y > rect.y - grow + 0.5 && p.y < rect.y + rect.height + grow - 0.5;

/** How long the axis-parallel run `p`-`q` is inside `rect` (grown by `grow`). */
function lengthInside(p: Point, q: Point, rect: Rect, grow: number): number {
  const left = rect.x - grow + 0.5;
  const right = rect.x + rect.width + grow - 0.5;
  const top = rect.y - grow + 0.5;
  const bottom = rect.y + rect.height + grow - 0.5;
  if (Math.abs(p.y - q.y) < 0.5) {
    if (p.y <= top || p.y >= bottom) return 0;
    return Math.max(0, Math.min(right, Math.max(p.x, q.x)) - Math.max(left, Math.min(p.x, q.x)));
  }
  if (p.x <= left || p.x >= right) return 0;
  return Math.max(0, Math.min(bottom, Math.max(p.y, q.y)) - Math.max(top, Math.min(p.y, q.y)));
}

/** The first of `runs` (sorted by where they lie) at or past `at`. */
function firstAt(runs: Run[], at: number): number {
  let [low, high] = [0, runs.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (runs[middle]!.at < at) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** How long the axis-parallel run `p`-`q` lies along one of `rect`'s edges, within `near` of it. */
function alongEdges(p: Point, q: Point, rect: Rect, near: number): number {
  if (Math.abs(p.y - q.y) < 0.5) {
    const overlap = Math.min(rect.x + rect.width, Math.max(p.x, q.x)) - Math.max(rect.x, Math.min(p.x, q.x));
    return overlap > 0 && (Math.abs(rect.y - p.y) < near || Math.abs(rect.y + rect.height - p.y) < near) ? overlap : 0;
  }
  const overlap = Math.min(rect.y + rect.height, Math.max(p.y, q.y)) - Math.max(rect.y, Math.min(p.y, q.y));
  return overlap > 0 && (Math.abs(rect.x - p.x) < near || Math.abs(rect.x + rect.width - p.x) < near) ? overlap : 0;
}

interface Run {
  horizontal: boolean;
  at: number;
  from: number;
  to: number;
}

function runsOf(points: Point[]): Run[] {
  const runs: Run[] = [];
  for (let at = 1; at < points.length; at += 1) {
    const [a, b] = [points[at - 1]!, points[at]!];
    if (Math.abs(a.y - b.y) < 0.5 && Math.abs(a.x - b.x) >= 0.5) runs.push({ horizontal: true, at: a.y, from: Math.min(a.x, b.x), to: Math.max(a.x, b.x) });
    else if (Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) >= 0.5) runs.push({ horizontal: false, at: a.x, from: Math.min(a.y, b.y), to: Math.max(a.y, b.y) });
  }
  return runs;
}

/** The route without repeated points and corners that do not turn (doubling back kept). */
export function simplify(points: Point[]): Point[] {
  const way = (a: Point, b: Point) => `${Math.sign(Math.round(b.x - a.x))},${Math.sign(Math.round(b.y - a.y))}`;
  let route = points;
  for (;;) {
    const kept = route.filter((point, at) => at === 0 || Math.abs(point.x - route[at - 1]!.x) > 0.5 || Math.abs(point.y - route[at - 1]!.y) > 0.5);
    const next = kept.filter((point, at) => at === 0 || at === kept.length - 1 || way(kept[at - 1]!, point) !== way(point, kept[at + 1]!));
    if (next.length === route.length) return next;
    route = next;
  }
}

/** The rules a route breaks: runs through a card, frame edges crossed the wrong way or not at all needed. */
export function violations(points: Point[], wire: Pick<Wire, "outOf" | "into"> & { from: { node: string }; to: { node: string } },
  cards: Rect[], frames: Rect[]): number {
  let count = 0;
  for (let at = 1; at < points.length; at += 1) count += segmentViolations(points[at - 1]!, points[at]!, wire, cards, frames);
  return count;
}

function segmentViolations(p: Point, q: Point, wire: Pick<Wire, "outOf" | "into">, cards: Rect[], frames: Rect[]): number {
  let count = 0;
  for (const card of cards) if (lengthInside(p, q, card, 0) > 0.5) count += 1;
  for (const frame of frames) {
    const a = inside(p, frame);
    const b = inside(q, frame);
    if (a === b) {
      // Along the run, out and back in (a run that passes through a frame it is outside of).
      if (!a && lengthInside(p, q, frame, 0) > 0.5) count += 2;
      continue;
    }
    if (a && !b && !wire.outOf.includes(frame.id)) count += 1;
    if (!a && b && !wire.into.includes(frame.id)) count += 1;
  }
  return count;
}

/** A binary heap of states by cost (ties: the lower state first), in flat arrays. */
class Heap {
  private costs: number[] = [];
  private states: number[] = [];
  /** The cost of the state last popped. */
  cost = 0;
  get size() { return this.states.length; }
  private less(a: number, b: number) {
    const costs = this.costs;
    return costs[a]! < costs[b]! || (costs[a] === costs[b] && this.states[a]! < this.states[b]!);
  }
  private swap(a: number, b: number) {
    const costs = this.costs;
    const states = this.states;
    const cost = costs[a]!;
    const state = states[a]!;
    costs[a] = costs[b]!;
    states[a] = states[b]!;
    costs[b] = cost;
    states[b] = state;
  }
  push(cost: number, state: number) {
    this.costs.push(cost);
    this.states.push(state);
    for (let at = this.states.length - 1; at > 0;) {
      const parent = (at - 1) >> 1;
      if (!this.less(at, parent)) break;
      this.swap(at, parent);
      at = parent;
    }
  }
  /** The cheapest state; its cost in `cost`. */
  pop(): number {
    const costs = this.costs;
    const states = this.states;
    const state = states[0]!;
    this.cost = costs[0]!;
    const lastCost = costs.pop()!;
    const lastState = states.pop()!;
    if (states.length) {
      costs[0] = lastCost;
      states[0] = lastState;
      for (let at = 0; ;) {
        const l = at * 2 + 1;
        let next = at;
        if (l < states.length && this.less(l, next)) next = l;
        if (l + 1 < states.length && this.less(l + 1, next)) next = l + 1;
        if (next === at) break;
        this.swap(at, next);
        at = next;
      }
    }
    return state;
  }
}

/** The four moves on the grid, as [dx, dy]. */
const MOVES: readonly (readonly [number, number])[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/** The lines runs may lie on: padded card edges, the middle of every gap, the given ones. */
function lines(edges: number[], padded: number[], through: number[], exact: number[], low: number, high: number): number[] {
  const sorted = [...new Set(edges.map((value) => Math.round(value * 2) / 2))].sort((a, b) => a - b);
  const middles = sorted.slice(1).flatMap((value, at) => (value - sorted[at]! > 1 ? [(value + sorted[at]!) / 2] : []));
  const all = [...padded, ...middles, ...through, sorted[0]! - 40, sorted.at(-1)! + 40];
  // Where the route's ends are, exactly (its runs out of the pins straight); none just beside them.
  const rounded = [...new Set(all.map((value) => Math.round(value * 2) / 2))]
    .filter((value) => value >= low && value <= high && exact.every((end) => Math.abs(end - value) >= 0.5));
  return [...new Set([...rounded, ...exact])].sort((a, b) => a - b);
}

function routeOne(wire: Wire, cards: Rect[], frames: Rect[], placed: Run[], own: Point[][], margin: number, spacing: number,
  region: number): RoutedWire | null {
  const out = VECTOR[wire.from.side];
  const back = VECTOR[wire.to.side];
  const start = { x: wire.from.x + out.x * STUB, y: wire.from.y + out.y * STUB };
  const goal = { x: wire.to.x + back.x * STUB, y: wire.to.y + back.y * STUB };
  // A frame it joins is a wall only to a wire from inside it (which may leave it, for a pin on its outside, never come back).
  const walls = frames.filter((frame) => (frame.id !== wire.from.node && frame.id !== wire.to.node)
    || wire.outOf.includes(frame.id) || wire.into.includes(frame.id));
  // As far aside as past the frames it crosses, either way.
  const crossed = walls.filter((frame) => wire.outOf.includes(frame.id) || wire.into.includes(frame.id));
  const left = Math.min(start.x, goal.x, ...crossed.map((frame) => frame.x)) - region;
  const right = Math.max(start.x, goal.x, ...crossed.map((frame) => frame.x + frame.width)) + region;
  const [top, bottom] = [Math.min(start.y, goal.y) - region, Math.max(start.y, goal.y) + region];
  const near = (rect: Rect) => rect.x < right && rect.x + rect.width > left && rect.y < bottom && rect.y + rect.height > top;
  const nearCards = cards.filter(near);
  const nearWalls = walls.filter(near);
  // Beside each line already drawn here, a spacing off it: the free lanes next to the taken ones.
  const nearRuns = placed.filter((run) => (run.horizontal ? run.at >= top && run.at <= bottom && run.to >= left && run.from <= right
    : run.at >= left && run.at <= right && run.to >= top && run.from <= bottom));
  const besideX = nearRuns.filter((run) => !run.horizontal).flatMap((run) => [run.at - spacing, run.at + spacing]);
  const besideY = nearRuns.filter((run) => run.horizontal).flatMap((run) => [run.at - spacing, run.at + spacing]);
  // The lines of its bundle, where it may go along: on them it costs its length alone (they are there already).
  const ownRuns = own.flatMap(runsOf);
  const onOwn = (horizontal: boolean, at: number, from: number, to: number) => ownRuns.some((run) =>
    run.horizontal === horizontal && Math.abs(run.at - at) < 0.5 && run.from <= from + 0.5 && run.to >= to - 0.5);
  const xs = lines([...nearCards.flatMap((c) => [c.x, c.x + c.width]), ...nearWalls.flatMap((f) => [f.x, f.x + f.width]), start.x, goal.x],
    nearCards.flatMap((c) => [c.x - margin, c.x + c.width + margin]), [...besideX, ...own.flat().map((point) => point.x)], [start.x, goal.x], left, right);
  const ys = lines([...nearCards.flatMap((c) => [c.y, c.y + c.height]), ...nearWalls.flatMap((f) => [f.y, f.y + f.height]), start.y, goal.y],
    nearCards.flatMap((c) => [c.y - margin, c.y + c.height + margin]), [...besideY, ...own.flat().map((point) => point.y)], [start.y, goal.y], top, bottom);
  const [nx, ny] = [xs.length, ys.length];
  const ix = (value: number) => xs.indexOf(value);
  const iy = (value: number) => ys.indexOf(value);
  const [sx, sy, gx, gy] = [ix(start.x), iy(start.y), ix(goal.x), iy(goal.y)];
  if (sx < 0 || sy < 0 || gx < 0 || gy < 0) return null;
  // The runs drawn here, each way, by where they lie: those near a run found by halving.
  const byAt = (a: Run, b: Run) => a.at - b.at;
  const placedHorizontal = nearRuns.filter((run) => run.horizontal).sort(byAt);
  const placedVertical = nearRuns.filter((run) => !run.horizontal).sort(byAt);
  const lineCost = (p: Point, q: Point, someCards = nearCards, someWalls = nearWalls): number => {
    const length = Math.abs(p.x - q.x) + Math.abs(p.y - q.y);
    const broken = segmentViolations(p, q, wire, someCards, someWalls) * VIOLATION;
    if (ownRuns.length && !broken && onOwn(Math.abs(p.y - q.y) < 0.5, Math.abs(p.y - q.y) < 0.5 ? p.y : p.x,
      Math.abs(p.y - q.y) < 0.5 ? Math.min(p.x, q.x) : Math.min(p.y, q.y), Math.abs(p.y - q.y) < 0.5 ? Math.max(p.x, q.x) : Math.max(p.y, q.y))) return length;
    let cost = length + broken;
    for (const card of someCards) cost += lengthInside(p, q, card, margin) * MARGIN_COST;
    for (const wall of someWalls) cost += alongEdges(p, q, wall, FRAME_MARGIN) * MARGIN_COST;
    for (const frame of crossed) cost += lengthInside(p, q, frame, 0) * INSIDE_COST;
    const horizontal = Math.abs(p.y - q.y) < 0.5;
    const at = horizontal ? p.y : p.x;
    const from = horizontal ? Math.min(p.x, q.x) : Math.min(p.y, q.y);
    const to = horizontal ? Math.max(p.x, q.x) : Math.max(p.y, q.y);
    const parallel = horizontal ? placedHorizontal : placedVertical;
    const across = horizontal ? placedVertical : placedHorizontal;
    // On a run already drawn, or nearer than the spacing: as good as on it.
    for (let index = firstAt(parallel, at - spacing + 0.5); index < parallel.length && parallel[index]!.at < at + spacing - 0.5; index += 1) {
      const run = parallel[index]!;
      cost += Math.max(0, Math.min(run.to, to) - Math.max(run.from, from)) * OVERLAP_COST;
    }
    for (let index = firstAt(across, from + 0.5); index < across.length && across[index]!.at < to - 0.5; index += 1) {
      const run = across[index]!;
      if (run.at > from + 0.5 && at > run.from + 0.5 && at < run.to - 0.5) cost += CROSSING_COST;
    }
    return cost;
  };
  // States: (cell, direction of arrival); 4: the start, arrived along the pin's side.
  // The cards and frames a run on each grid line can touch (lie in, near, or cross the edges of).
  const spans = (low: number, high: number, value: number, grow: number) => value > low - grow - 0.5 && value < high + grow + 0.5;
  const rowCards = ys.map((y) => nearCards.filter((card) => spans(card.y, card.y + card.height, y, margin)));
  const columnCards = xs.map((x) => nearCards.filter((card) => spans(card.x, card.x + card.width, x, margin)));
  const rowWalls = ys.map((y) => nearWalls.filter((wall) => spans(wall.y, wall.y + wall.height, y, FRAME_MARGIN)));
  const columnWalls = xs.map((x) => nearWalls.filter((wall) => spans(wall.x, wall.x + wall.width, x, FRAME_MARGIN)));
  // Each grid run's cost, found once, per way along it (frames are crossed one way only).
  const runCost = new Float64Array(nx * ny * 4).fill(NaN);
  const costBetween = (x: number, y: number, tx: number, ty: number): number => {
    const key = (y * nx + x) * 4 + DIRECTION(tx - x, ty - y);
    if (Number.isNaN(runCost[key]!)) {
      const across = ty !== y;
      runCost[key] = lineCost({ x: xs[x]!, y: ys[y]! }, { x: xs[tx]!, y: ys[ty]! },
        across ? columnCards[x]! : rowCards[y]!, across ? columnWalls[x]! : rowWalls[y]!);
    }
    return runCost[key]!;
  };
  const states = nx * ny * 5;
  const best = new Float64Array(states).fill(Infinity);
  const previous = new Int32Array(states).fill(-1);
  const cell = (x: number, y: number) => y * nx + x;
  const first = cell(sx, sy) * 5 + 4;
  // Length to go, and a bend at least where it is level with the goal neither way.
  const heuristic = (x: number, y: number) => Math.abs(xs[x]! - goal.x) + Math.abs(ys[y]! - goal.y) + (x !== gx && y !== gy ? BEND : 0);
  // Out of the pin: the stub itself, checked as any run.
  best[first] = lineCost(wire.from, start);
  const heap = new Heap();
  heap.push(best[first]! + heuristic(sx, sy), first);
  const startDirection = travel(wire.from.side);
  const arrival = OPPOSITE[travel(wire.to.side)]!;
  const lastCost = lineCost(goal, wire.to);
  let found = -1;
  let pops = 0;
  let foundCost = Infinity;
  while (heap.size) {
    const state = heap.pop();
    const estimate = heap.cost;
    pops += 1;
    const cost = best[state]!;
    if (estimate - heuristic((state / 5 | 0) % nx, (state / 5 / nx) | 0) > cost + 1e-6) continue;
    if (estimate >= foundCost) break;
    const here = (state / 5) | 0;
    const [x, y] = [here % nx, (here / nx) | 0];
    const direction = state % 5 === 4 ? startDirection : state % 5;
    if (x === gx && y === gy) {
      const total = cost + lastCost + (direction === arrival ? 0 : direction === OPPOSITE[arrival] ? FOLD : BEND);
      if (total < foundCost) {
        foundCost = total;
        found = state;
      }
    }
    for (const [mx, my] of MOVES) {
      const [tx, ty] = [x + mx, y + my];
      if (tx < 0 || ty < 0 || tx >= nx || ty >= ny) continue;
      const next = DIRECTION(mx, my);
      const turn = next === direction ? 0 : next === OPPOSITE[direction] ? FOLD : BEND;
      const total = cost + turn + costBetween(x, y, tx, ty);
      const target = cell(tx, ty) * 5 + next;
      if (total < best[target]! - 1e-9) {
        best[target] = total;
        previous[target] = state;
        heap.push(total + heuristic(tx, ty), target);
      }
    }
  }
  if (found < 0) return null;
  const path: Point[] = [];
  for (let state = found; state >= 0; state = previous[state]!) {
    const here = (state / 5) | 0;
    path.push({ x: xs[here % nx]!, y: ys[(here / nx) | 0]! });
  }
  const points = simplify([{ x: wire.from.x, y: wire.from.y }, ...path.reverse(), { x: wire.to.x, y: wire.to.y }]);
  return { points, pinched: violations(points, wire, cards, walls) > 0 };
}

/** The cards a wire keeps off: all but one it joins inside of (its own pin within it). */
const cardsFor = (wire: Wire, cards: Rect[]) => cards.filter((card) =>
  ![wire.from, wire.to].some((end) => end.node === card.id && inside(end, card)));

/** Each wire routed, in the order given, clear of the cards, its frames
 * crossed once each, apart from the routes placed before it; then nudged
 * apart from each other and from `placed`. */
export function routeWires(input: RouterInput): Map<string, RoutedWire> {
  const margin = input.margin ?? 18;
  const spacing = input.spacing ?? LINE_GAP;
  const placed = (input.placed ?? []).flatMap(runsOf);
  const laid: { bundle?: string; points: Point[] }[] = [...(input.parts ?? [])];
  const routed = new Map<string, RoutedWire>();
  for (const wire of input.wires) {
    const cards = cardsFor(wire, input.cards);
    const ofItsBundle = (item: { bundle?: string }) => item.bundle !== undefined && item.bundle === wire.bundle;
    const others = [...placed, ...laid.filter((item) => !ofItsBundle(item)).flatMap((item) => runsOf(item.points))];
    const own = laid.filter(ofItsBundle).map((item) => item.points);
    // Near its ends first; the whole canvas when that finds no clear way.
    let found = routeOne(wire, cards, input.frames, others, own, margin, spacing, 160);
    if (!found || found.pinched) {
      const wide = routeOne(wire, cards, input.frames, others, own, margin, spacing, 1e5);
      if (wide && (!found || !wide.pinched)) found = wide;
    }
    const result = found ?? { points: simplify([wire.from, wire.to]), pinched: true };
    routed.set(wire.id, result);
    laid.push({ bundle: wire.bundle, points: result.points });
  }
  const all = [...(input.placed ?? []).map((points) => ({ points, movable: false })),
    ...(input.parts ?? []).map((part) => ({ ...part, movable: false })),
    ...input.wires.map(({ id, bundle }) => ({ points: routed.get(id)!.points, movable: true, bundle }))];
  // Spread apart, a bundle may come near another: again, the two together.
  for (let pass = 0; pass < 3; pass += 1) nudge(all, [...input.cards, ...input.frames], spacing);
  return routed;
}

/** Runs of different routes on one line, overlapping, spread across their
 * corridor (between the nearest card or frame edges on either side):
 * `spacing` apart where there is room, closer where not, never on one line;
 * ordered by which way each goes at its ends, so that they do not cross.
 * Only `movable` routes move (in place); a route's first and last runs, at
 * its pins, never do. Runs of one `bundle` on one line stay on it: one run. */
export function nudge(routes: { points: Point[]; movable: boolean; bundle?: string }[], walls: Rect[], spacing: number): void {
  for (const horizontal of [false, true]) {
    const along = (p: Point) => (horizontal ? p.x : p.y);
    const across = (p: Point) => (horizontal ? p.y : p.x);
    type Segment = { route: number; index: number; at: number; from: number; to: number; key: number; movable: boolean };
    const segments: Segment[] = [];
    routes.forEach(({ points, movable }, route) => {
      for (let index = 1; index < points.length - 2; index += 1) {
        const [a, b] = [points[index]!, points[index + 1]!];
        if (Math.abs(across(a) - across(b)) > 0.5 || Math.abs(along(a) - along(b)) < 0.5) continue;
        const before = across(points[index - 1]!) - across(a);
        const after = across(points[index + 2]!) - across(a);
        segments.push({ route, index, at: across(a), from: Math.min(along(a), along(b)), to: Math.max(along(a), along(b)),
          key: Math.sign(Math.round(before)) + Math.sign(Math.round(after)), movable });
      }
    });
    segments.sort((a, b) => a.at - b.at || a.from - b.from || a.route - b.route);
    const done = new Set<Segment>();
    for (const segment of segments) {
      if (done.has(segment)) continue;
      const group = [segment];
      for (let grew = true; grew;) {
        grew = false;
        for (const other of segments) {
          if (done.has(other) || group.includes(other)) continue;
          if (group.some((member) => Math.abs(member.at - other.at) < spacing - 0.5
            && Math.min(member.to, other.to) - Math.max(member.from, other.from) > 0.5)) {
            group.push(other);
            grew = true;
          }
        }
      }
      group.forEach((member) => done.add(member));
      if (group.length < 2 || !group.some((member) => member.movable)) continue;
      const [from, to] = [Math.min(...group.map((member) => member.from)), Math.max(...group.map((member) => member.to))];
      const [lowest, highest] = [Math.min(...group.map((member) => member.at)), Math.max(...group.map((member) => member.at))];
      const centre = (lowest + highest) / 2;
      // The corridor: up to the nearest wall edge on either side, along the group's extent.
      let low = -Infinity;
      let high = Infinity;
      for (const wall of walls) {
        const [wallFrom, wallTo] = horizontal ? [wall.x, wall.x + wall.width] : [wall.y, wall.y + wall.height];
        if (wallTo <= from + 0.5 || wallFrom >= to - 0.5) continue;
        for (const edge of horizontal ? [wall.y, wall.y + wall.height] : [wall.x, wall.x + wall.width]) {
          if (edge < lowest - 0.5) low = Math.max(low, edge);
          if (edge > highest + 0.5) high = Math.min(high, edge);
        }
      }
      // What a bundle shares takes one place: a run's that stays where it is, else its first's, the others moved with it.
      const sameRun = (a: Segment, b: Segment) => routes[a.route]!.bundle !== undefined && routes[a.route]!.bundle === routes[b.route]!.bundle
        && Math.abs(a.at - b.at) < 0.5;
      const ordered = [...group].sort((a, b) => Number(a.movable) - Number(b.movable) || a.key - b.key || a.route - b.route)
        .filter((member, at, all) => !all.slice(0, at).some((other) => sameRun(member, other)))
        .sort((a, b) => a.key - b.key || a.route - b.route);
      if (ordered.length < 2) continue;
      const alike = new Map(ordered.map((member) => [member, group.filter((other) => other === member || sameRun(member, other))]));
      const fixed = ordered.filter((member) => !member.movable).map((member) => member.at);
      const room = Math.min(high - low, 1e6);
      const gap = Math.min(spacing, room / (ordered.length + 1));
      let positions: number[];
      if (fixed.length === 0) {
        positions = ordered.map((_, at) => centre + (at - (ordered.length - 1) / 2) * gap);
        const shift = Math.max(0, low + gap - positions[0]!) - Math.max(0, positions.at(-1)! - (high - gap));
        positions = positions.map((value) => value + shift);
      } else {
        // The fixed keep their place; the movable take the nearest free places, on the side their way
        // leads: free of the group's fixed runs and of every other run alongside them.
        const alongside = segments.filter((other) => !group.includes(other)
          && Math.min(other.to, to) - Math.max(other.from, from) > 0.5).map((other) => other.at);
        const taken = [...fixed, ...alongside];
        positions = ordered.map((member) => {
          if (!member.movable) return member.at;
          for (let step = 0; step < 64; step += 1) {
            for (const sign of member.key < 0 ? [-1, 1] : [1, -1]) {
              const place = member.at + sign * step * gap;
              if (place <= low || place >= high) continue;
              if (taken.every((value) => Math.abs(value - place) >= gap - 0.01)) {
                taken.push(place);
                return place;
              }
            }
          }
          return member.at;
        });
      }
      ordered.forEach((member, at) => {
        if (!member.movable) return;
        for (const { route, index: first } of alike.get(member)!) {
          const points = routes[route]!.points;
          for (const index of [first, first + 1]) {
            points[index] = horizontal ? { ...points[index]!, y: positions[at]! } : { ...points[index]!, x: positions[at]! };
          }
        }
      });
    }
  }
}

/** A route as laid out (`laid`, its first and last points anchored to the
 * nodes it joins) and its points moved with their nodes (`moved`). */
export interface LaidRoute {
  id: string;
  laid: Point[];
  moved: Point[];
  /** As its wire's (`Wire`). */
  bundle?: string;
}

const sideLeaving = (a: Point, b: Point): PinSide =>
  Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? (b.x >= a.x ? "right" : "left") : (b.y >= a.y ? "bottom" : "top");

/** Whether a route is drawn as laid out: nothing it joins moved (or all of it moved alike), and no moved card now lies on it. */
function asLaid({ laid, moved }: LaidRoute, movedRects: Rect[]): boolean {
  const [dx, dy] = [moved[0]!.x - laid[0]!.x, moved[0]!.y - laid[0]!.y];
  const alike = moved.every((point, at) => Math.abs(point.x - laid[at]!.x - dx) < 0.5 && Math.abs(point.y - laid[at]!.y - dy) < 0.5);
  const ends = new Set([laid[0]!.anchor, laid.at(-1)!.anchor]);
  const covered = movedRects.some((card) => !ends.has(card.id)
    && moved.slice(1).some((point, at) => lengthInside(moved[at]!, point, card, 0) > 0.5));
  return laid.length < 2 || (alike && !covered);
}

/** The routes drawn now: each as laid out where nothing it joins moved (or
 * all of it moved alike), and no moved card now lies on it; the others
 * routed again (`routeWires`) between their pins where they are now, leaving
 * and entering them as laid out, round `cards`, through `frames` as walls
 * (`framesRound`: the frames round a node), kept off the routes left as
 * they were and off those already drawn (`placed`). */
export function rerouteMoved(routes: LaidRoute[], cards: Rect[], movedCards: Set<string>, frames: Rect[],
  framesRound: (node: string) => string[], placed: Point[][] = []): Map<string, RoutedWire> {
  const drawn = new Map<string, RoutedWire>();
  const again: LaidRoute[] = [];
  const movedRects = cards.filter((card) => movedCards.has(card.id));
  for (const route of routes) {
    if (asLaid(route, movedRects)) drawn.set(route.id, { points: route.moved, pinched: false });
    else again.push(route);
  }
  if (again.length === 0) return drawn;
  const wires: Wire[] = [...again].sort((a, b) => (a.id < b.id ? -1 : 1)).map(({ id, laid, moved, bundle }) => {
    const [source, target] = [laid[0]!.anchor ?? "", laid.at(-1)!.anchor ?? ""];
    const leaving = sideLeaving(laid[0]!, laid[1]!);
    const arriving = sideLeaving(laid.at(-2)!, laid.at(-1)!);
    const entered: PinSide = ({ right: "left", left: "right", bottom: "top", top: "bottom" } as const)[arriving];
    return {
      id,
      bundle,
      from: { x: moved[0]!.x, y: moved[0]!.y, side: leaving, node: source },
      to: { x: moved.at(-1)!.x, y: moved.at(-1)!.y, side: entered, node: target },
      ...framesCrossed({ node: source, side: leaving }, { node: target, side: entered }, frames, framesRound),
    };
  });
  const parts = routes.flatMap(({ id, bundle }) => (bundle && drawn.has(id) ? [{ bundle, points: drawn.get(id)!.points }] : []));
  const single = routes.flatMap(({ id, bundle }) => (!bundle && drawn.has(id) ? [drawn.get(id)!.points] : []));
  const routed = routeWires({ cards, frames, wires, placed: [...placed, ...single], parts });
  for (const [id, item] of routed) drawn.set(id, item);
  return drawn;
}

/** What `rerouteMoved` reads, as plain data (so that it can be compared by
 * what it says, and handed to a worker): `moved`, the cards not where they
 * were laid out; `round`, the frames round each node, innermost first. */
export interface RoutingInput {
  routes: LaidRoute[];
  cards: Rect[];
  moved: string[];
  frames: Rect[];
  round: Record<string, string[]>;
  placed?: Point[][];
}

/** Whether any of an input's routes is routed again: if none, `routesOf` is quick (each is as laid out). */
export function routedAgain(input: RoutingInput): boolean {
  const movedRects = input.cards.filter((card) => input.moved.includes(card.id));
  return input.routes.some((route) => !asLaid(route, movedRects));
}

/** `rerouteMoved` for an input. */
export function routesOf(input: RoutingInput): Map<string, RoutedWire> {
  return rerouteMoved(input.routes, input.cards, new Set(input.moved), input.frames,
    (node) => (Object.hasOwn(input.round, node) ? input.round[node]! : []), input.placed);
}

/** A route whose ends moved by `start` and `end`: the same turns, its first
 * and last runs reaching to where the ends are now, every run still
 * straight. Quick, for while something is dragged: what it runs through is
 * not looked at (`rerouteMoved` does, once it rests). */
export function stretched(points: Point[], start: { x: number; y: number }, end: { x: number; y: number }): Point[] {
  if (points.length < 2) return points;
  const by = (point: Point, x: number, y: number): Point => ({ ...point, x: point.x + x, y: point.y + y });
  const near = (a: number, b: number) => Math.abs(a - b) < 0.5;
  if (near(start.x, end.x) && near(start.y, end.y))
    return near(start.x, 0) && near(start.y, 0) ? points : points.map((point) => by(point, start.x, start.y));
  const out = points.map((point) => ({ ...point }));
  const last = out.length - 1;
  const across = (a: Point, b: Point) => Math.abs(a.y - b.y) <= Math.abs(a.x - b.x);
  const [firstAcross, lastAcross] = [across(points[0]!, points[1]!), across(points[last - 1]!, points[last]!)];
  out[0] = by(out[0]!, start.x, start.y);
  out[last] = by(out[last]!, end.x, end.y);
  if (last === 1) {
    // One straight run: turned halfway.
    const [a, b] = [out[0]!, out[1]!];
    const middle = firstAcross ? (a.x + b.x) / 2 : (a.y + b.y) / 2;
    return firstAcross ? [a, { x: middle, y: a.y }, { x: middle, y: b.y }, b] : [a, { x: a.x, y: middle }, { x: b.x, y: middle }, b];
  }
  if (firstAcross) out[1]!.y = out[0]!.y;
  else out[1]!.x = out[0]!.x;
  if (lastAcross) out[last - 1]!.y = out[last]!.y;
  else out[last - 1]!.x = out[last]!.x;
  return out;
}
