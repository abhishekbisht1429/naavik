/** The canvas's edges routed apart: every edge a path of its own, at a
 * point of its own on each box, so that no two run along one line; of the
 * few orderings that matter, the one with the fewest crossings. Pure.
 *
 * Two kinds are routed:
 * - **inside a panel**, between components the panel lays out in layers
 *   (what is needed above what needs it): up (or down) from the one box,
 *   crossing each gap between layers on a channel of its own, through the
 *   layers between at the place the layout kept for it, into the other;
 * - **between the iteration and a panel** (what a step or a hook needs):
 *   out of the step's left side, up a track of its own left of the
 *   iteration, along a lane of its own in the gap above it, and up into
 *   the component -- straight, or, where a box below it is in the way, up
 *   a column of its own in the panel's margin and along a channel in the
 *   gap under it.
 *
 * - **between two in the iteration** (a step needing a step or a hook):
 *   out of the one's left side, along a track of its own left of the
 *   iteration (beyond the lanes'), into the other's left side.
 *
 * Every route starts at the box that needs (its pin) and ends at what it
 * needs. A pin nothing fills (`stubs`) gets its point on its side too, among
 * the routed ones. Each point says the box it moves with (`anchor`), so a
 * route keeps its shape where a box is dragged. */

export interface Point {
  x: number;
  y: number;
  /** The node it moves with when that node is dragged. */
  anchor?: string;
}

export interface Box {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A panel as laid out in layers (0: the top one). */
export interface PanelShape {
  id: string;
  box: Box;
  /** Each member's layer. */
  rankOf: Map<string, number>;
  /** Each layer's top and bottom (of its tallest box). */
  ranks: { top: number; bottom: number }[];
  /** Where each link passes the layers between its ends: layer -> x. */
  passes: Map<string, Map<number, number>>;
}

/** An edge between two members of one panel, from what needs to what is needed. */
export interface Link {
  id: string;
  source: string;
  target: string;
}

/** An edge between the iteration (`framed`: a step or an iteration hook)
 * and a panel's member; `reversed`: drawn from the member. */
export interface LaneLink {
  id: string;
  framed: string;
  member: string;
  reversed: boolean;
}

/** A step needing a step or a hook: both in the iteration. */
export interface SideLink {
  id: string;
  consumer: string;
  provider: string;
}

/** A pin nothing fills: its point on `node`'s `side`, no route. */
export interface Stub {
  id: string;
  node: string;
  side: "left" | "top";
}

export interface RouteInput {
  boxes: Map<string, Box>;
  /** The iteration hooks drawn as frames (their ports are by their title). */
  frames: Set<string>;
  panels: PanelShape[];
  panelOf: Map<string, string>;
  links: Link[];
  lanes: LaneLink[];
  sideLinks?: SideLink[];
  stubs?: Stub[];
  /** The top of the gap the lanes run in; the iteration's left side. */
  laneTop: number;
  iterationLeft: number;
  /** What the tracks and lanes move with (the outermost band or frame). */
  iteration?: string;
  /** The room at a frame's top its title takes. */
  head: number;
}

export const LANE_GAP = 8;
const COLUMN_GAP = 7;
const TRACK_START = 18;
const CHANNEL_GAP = 9;

/** `count` points evenly between `from` and `to`, neither end included. */
export function spread(from: number, to: number, count: number): number[] {
  return Array.from({ length: count }, (_, at) => from + ((to - from) * (at + 1)) / (count + 1));
}

/** How tall a gap between layers must be for `channels` channels. */
export function gapFor(channels: number): number {
  return CHANNEL_GAP * (channels + 1) + 10;
}

// -- crossings and overlaps ------------------------------------------------------------------

interface Segment {
  route: number;
  horizontal: boolean;
  /** Its line (y of a horizontal one, x of a vertical one) and its extent. */
  at: number;
  from: number;
  to: number;
}

function segmentsOf(routes: Point[][]): Segment[] {
  const segments: Segment[] = [];
  routes.forEach((points, route) => {
    for (let at = 1; at < points.length; at += 1) {
      const [a, b] = [points[at - 1]!, points[at]!];
      if (Math.abs(a.y - b.y) < 0.5 && Math.abs(a.x - b.x) >= 0.5) {
        segments.push({ route, horizontal: true, at: a.y, from: Math.min(a.x, b.x), to: Math.max(a.x, b.x) });
      } else if (Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) >= 0.5) {
        segments.push({ route, horizontal: false, at: a.x, from: Math.min(a.y, b.y), to: Math.max(a.y, b.y) });
      }
    }
  });
  return segments;
}

/** How many times two of the routes cross (each a path of horizontal and
 * vertical segments). */
export function crossings(routes: Point[][]): number {
  const segments = segmentsOf(routes);
  const across = segments.filter((segment) => segment.horizontal);
  const up = segments.filter((segment) => !segment.horizontal);
  let count = 0;
  for (const h of across) {
    for (const v of up) {
      if (h.route !== v.route && v.at > h.from + 0.5 && v.at < h.to - 0.5 && h.at > v.from + 0.5 && h.at < v.to - 0.5) count += 1;
    }
  }
  return count;
}

/** How many times two of the routes run along one line. */
export function overlaps(routes: Point[][]): number {
  const segments = segmentsOf(routes);
  let count = 0;
  segments.forEach((a, at) => {
    for (const b of segments.slice(at + 1)) {
      if (a.route !== b.route && a.horizontal === b.horizontal && Math.abs(a.at - b.at) < 0.5) {
        if (Math.min(a.to, b.to) - Math.max(a.from, b.from) > 0.5) count += 1;
      }
    }
  });
  return count;
}

// -- the routing -----------------------------------------------------------------------------

type Side = "top" | "bottom" | "left";

const middle = (box: Box) => box.x + box.width / 2;

/** Whether a box in a lower layer of its panel stands under `member`. */
function blocked(input: RouteInput, member: string): boolean {
  const panel = input.panels.find((shape) => shape.id === input.panelOf.get(member));
  if (!panel) return false;
  const box = input.boxes.get(member)!;
  const rank = panel.rankOf.get(member)!;
  return [...panel.rankOf].some(([other, below]) => {
    const under = input.boxes.get(other)!;
    return below > rank && under.x < box.x + box.width && box.x < under.x + under.width;
  });
}

/** The routes for one ordering of the lanes (first: the top lane, on the
 * outermost track) and one rule for ordering a gap's channels. */
function routed(input: RouteInput, lanes: LaneLink[], rule: number, indirect: Set<string>): Routed {
  const { boxes } = input;
  const panels = new Map(input.panels.map((shape) => [shape.id, shape]));
  const lane = new Map(lanes.map((link, at) => [link.id, at]));
  const count = lanes.length;

  // Each link's layers, and where it passes those between its ends.
  const shapes = input.links.flatMap((link) => {
    const panel = panels.get(input.panelOf.get(link.source)!)!;
    const [from, to] = [panel.rankOf.get(link.source)!, panel.rankOf.get(link.target)!];
    if (from === to) return [];
    const step = from > to ? -1 : 1;
    const passing: number[] = [];
    for (let rank = from + step; rank !== to; rank += step) {
      passing.push(panel.passes.get(link.id)?.get(rank) ?? (middle(boxes.get(link.source)!) + middle(boxes.get(link.target)!)) / 2);
    }
    return [{ link, panel, from, to, up: from > to, passing }];
  });

  // The ports: each edge's point on each box, in the order that keeps them from crossing.
  const sides = new Map<string, { key: string; order: number }[]>();
  const attach = (node: string, side: Side, key: string, order: number) => {
    const name = `${node}\u0000${side}`;
    sides.set(name, [...(sides.get(name) ?? []), { key, order }]);
  };
  for (const shape of shapes) {
    const { link, up, passing } = shape;
    attach(link.source, up ? "top" : "bottom", `${link.id}\u0000from`, passing[0] ?? middle(boxes.get(link.target)!));
    attach(link.target, up ? "bottom" : "top", `${link.id}\u0000to`, 2e6 + (passing.at(-1) ?? middle(boxes.get(link.source)!)));
  }
  for (const link of lanes) {
    const at = lane.get(link.id)!;
    attach(link.framed, "left", `${link.id}\u0000from`, count - 1 - at);
    attach(link.member, "bottom", `${link.id}\u0000to`, (indirect.has(link.id) ? 0 : 1e6) + at);
  }
  const sideLinks = input.sideLinks ?? [];
  sideLinks.forEach((link, at) => {
    attach(link.consumer, "left", `${link.id}\u0000from`, 1e6 + at);
    attach(link.provider, "left", `${link.id}\u0000to`, 1e6 + at);
  });
  for (const stub of input.stubs ?? []) attach(stub.node, stub.side, `${stub.id}\u0000stub`, 3e6);
  const ports = new Map<string, Point>();
  for (const [name, list] of sides) {
    const [node, side] = name.split("\u0000") as [string, Side];
    const box = boxes.get(node)!;
    list.sort((a, b) => a.order - b.order);
    if (side === "left") {
      const bottom = input.frames.has(node) ? box.y + input.head : box.y + box.height;
      spread(box.y + 4, bottom - 4, list.length).forEach((y, at) => ports.set(list[at]!.key, { x: box.x, y, anchor: node }));
    } else {
      const y = side === "top" ? box.y : box.y + box.height;
      spread(box.x + 8, box.x + box.width - 8, list.length).forEach((x, at) => ports.set(list[at]!.key, { x, y, anchor: node }));
    }
  }

  // The channels: in each gap, the lanes' entries at the top, then the links'.
  const gaps = new Map<string, { key: string; order: number; lane: boolean }[]>();
  const enter = (panel: string, gap: number, key: string, order: number, isLane: boolean) => {
    const name = `${panel}\u0000${gap}`;
    gaps.set(name, [...(gaps.get(name) ?? []), { key, order, lane: isLane }]);
  };
  for (const shape of shapes) {
    const { link, panel, from, up, passing } = shape;
    const xs = [ports.get(`${link.id}\u0000from`)!.x, ...passing, ports.get(`${link.id}\u0000to`)!.x];
    xs.slice(1).forEach((end, at) => {
      const start = xs[at]!;
      const gap = up ? from - 1 - at : from + at;
      const order = [start, -start, end, -end][rule]!;
      enter(panel.id, gap, `${link.id}\u0000${at}`, order, false);
    });
  }
  for (const link of lanes) {
    if (!indirect.has(link.id)) continue;
    const panel = input.panelOf.get(link.member)!;
    enter(panel, panels.get(panel)!.rankOf.get(link.member)!, `${link.id}\u0000lane`, lane.get(link.id)!, true);
  }
  const channels = new Map<string, Point & { anchor: string }>();
  for (const [name, list] of gaps) {
    const [panelId, gap] = name.split("\u0000") as [string, string];
    const panel = panels.get(panelId)!;
    const [top, bottom] = [panel.ranks[Number(gap)]!.bottom, panel.ranks[Number(gap) + 1]!.top];
    list.sort((a, b) => Number(b.lane) - Number(a.lane) || a.order - b.order);
    spread(top, bottom, list.length).forEach((y, at) => channels.set(list[at]!.key, { x: 0, y, anchor: panelId }));
  }

  const routes = new Map<string, Point[]>();
  for (const shape of shapes) {
    const { link, panel, passing } = shape;
    const start = ports.get(`${link.id}\u0000from`)!;
    const end = ports.get(`${link.id}\u0000to`)!;
    const xs = [start.x, ...passing, end.x];
    const points: Point[] = [start];
    xs.slice(1).forEach((x, at) => {
      const y = channels.get(`${link.id}\u0000${at}`)!.y;
      points.push({ x: xs[at]!, y, anchor: panel.id }, { x, y, anchor: panel.id });
    });
    points.push(end);
    routes.set(link.id, points);
  }
  // The margin's columns, of each panel: the higher lane outermost.
  const columns = new Map<string, number>();
  for (const panel of input.panels) {
    lanes.filter((link) => indirect.has(link.id) && input.panelOf.get(link.member) === panel.id).forEach((link, at) => columns.set(link.id, at));
  }
  for (const link of lanes) {
    const at = lane.get(link.id)!;
    const start = ports.get(`${link.id}\u0000from`)!;
    const end = ports.get(`${link.id}\u0000to`)!;
    const track = input.iterationLeft - TRACK_START - (count - 1 - at) * LANE_GAP;
    const y = input.laneTop + at * LANE_GAP;
    const points: Point[] = [start, { x: track, y: start.y, anchor: input.iteration }, { x: track, y, anchor: input.iteration }];
    if (indirect.has(link.id)) {
      const panel = input.panelOf.get(link.member)!;
      const column = panels.get(panel)!.box.x + 6 + columns.get(link.id)! * COLUMN_GAP;
      const channel = channels.get(`${link.id}\u0000lane`)!.y;
      points.push({ x: column, y, anchor: panel }, { x: column, y: channel, anchor: panel }, { x: end.x, y: channel, anchor: panel });
    } else {
      points.push({ x: end.x, y, anchor: input.iteration });
    }
    points.push(end);
    routes.set(link.id, link.reversed ? points.reverse() : points);
  }
  sideLinks.forEach((link, at) => {
    const start = ports.get(`${link.id}\u0000from`)!;
    const end = ports.get(`${link.id}\u0000to`)!;
    const track = input.iterationLeft - TRACK_START - (count + at) * LANE_GAP;
    routes.set(link.id, [start, { x: track, y: start.y, anchor: input.iteration }, { x: track, y: end.y, anchor: input.iteration }, end]);
  });
  const stubs = new Map((input.stubs ?? []).map((stub) => [stub.id, ports.get(`${stub.id}\u0000stub`)!]));
  return { routes, stubs };
}

/** The routes, and the point of each pin nothing fills. */
export interface Routed {
  routes: Map<string, Point[]>;
  stubs: Map<string, Point>;
}

/** The orderings of the lanes worth trying: by where they go, by where
 * they come from, and both ways round. */
function orderings(input: RouteInput): LaneLink[][] {
  const to = (link: LaneLink) => middle(input.boxes.get(link.member)!);
  const from = (link: LaneLink) => input.boxes.get(link.framed)!.y;
  const sorted = (compare: (a: LaneLink, b: LaneLink) => number) => [...input.lanes].sort(compare);
  const candidates = [
    sorted((a, b) => to(a) - to(b) || from(b) - from(a)),
    sorted((a, b) => from(b) - from(a) || to(a) - to(b)),
    sorted((a, b) => to(b) - to(a) || from(b) - from(a)),
    sorted((a, b) => from(a) - from(b) || to(a) - to(b)),
  ];
  const seen = new Set<string>();
  return candidates.filter((order) => {
    const key = order.map((link) => link.id).join("\u0000");
    return !seen.has(key) && seen.add(key);
  });
}

/** Every link and lane routed: of the orderings tried, the one with the
 * fewest crossings (the first of those that tie). */
export function routeEdges(input: RouteInput): Routed {
  const indirect = new Set(input.lanes.filter((link) => blocked(input, link.member)).map((link) => link.id));
  let best: { found: Routed; crossing: number } | undefined;
  for (const lanes of orderings(input)) {
    for (const rule of [0, 1, 2, 3]) {
      const found = routed(input, lanes, rule, indirect);
      const crossing = crossings([...found.routes.values()]);
      if (!best || crossing < best.crossing) best = { found, crossing };
    }
  }
  return best?.found ?? routed(input, input.lanes, 0, indirect);
}

/** A route whose points moved with their nodes (`moved`, from `laid`), at
 * right angles still: a run no longer straight becomes a Z, leaving and
 * arriving the way it was laid out (down stays down, across stays across). */
export function squared(laid: Point[], moved: Point[]): Point[] {
  const out: Point[] = moved.length ? [moved[0]!] : [];
  for (let at = 1; at < moved.length; at += 1) {
    const [a, b] = [moved[at - 1]!, moved[at]!];
    if (Math.abs(a.x - b.x) > 0.5 && Math.abs(a.y - b.y) > 0.5) {
      const down = Math.abs(laid[at - 1]!.x - laid[at]!.x) <= Math.abs(laid[at - 1]!.y - laid[at]!.y);
      const middle = down ? (a.y + b.y) / 2 : (a.x + b.x) / 2;
      out.push(...(down ? [{ x: a.x, y: middle }, { x: b.x, y: middle }] : [{ x: middle, y: a.y }, { x: middle, y: b.y }]));
    }
    out.push(b);
  }
  return out;
}

// -- rerouting a route whose boxes moved ------------------------------------------------------

/** How far a route runs straight out of (and into) a box before it turns. */
const STUB = 14;
/** How far a route keeps clear of a box it goes round. */
const CLEARANCE = 10;

type Axis = { x: number; y: number };

/** The way a run goes (a unit along x or y); the first one not of zero length from `at`. */
function heading(points: Point[], from: number, step: 1 | -1): Axis {
  for (let at = from; at + step >= 0 && at + step < points.length; at += step) {
    const [a, b] = step === 1 ? [points[at]!, points[at + 1]!] : [points[at + step]!, points[at]!];
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) return Math.abs(dx) >= Math.abs(dy) ? { x: Math.sign(dx), y: 0 } : { x: 0, y: Math.sign(dy) };
  }
  return { x: 0, y: 1 };
}

/** The route without its repeated points and the corners that do not turn
 * (a run doubling back is kept: it is what `folds` counts). */
function simplified(points: Point[]): Point[] {
  const way = (a: Point, b: Point) => `${Math.sign(Math.round(b.x - a.x))},${Math.sign(Math.round(b.y - a.y))}`;
  let route = points;
  for (;;) {
    const kept = route.filter((point, at) => at === 0 || Math.abs(point.x - route[at - 1]!.x) > 0.5 || Math.abs(point.y - route[at - 1]!.y) > 0.5);
    const next = kept.filter((point, at) => at === 0 || at === kept.length - 1 || way(kept[at - 1]!, point) !== way(point, kept[at + 1]!));
    if (next.length === route.length) return next;
    route = next;
  }
}

/** How many times a route doubles back on itself (a run reversed by the next). */
export function folds(points: Point[]): number {
  const runs = points.slice(1).map((point, at) => ({ x: Math.sign(Math.round(point.x - points[at]!.x)), y: Math.sign(Math.round(point.y - points[at]!.y)) }))
    .filter((run) => run.x !== 0 || run.y !== 0);
  return runs.slice(1).filter((run, at) => run.x === -runs[at]!.x && run.y === -runs[at]!.y).length;
}

/** How many of the route's runs pass through one of `boxes` (not along or
 * out of an edge: a route leaves and enters its own boxes at one). */
export function blockedRuns(points: Point[], boxes: Box[]): number {
  let count = 0;
  for (let at = 1; at < points.length; at += 1) {
    const [a, b] = [points[at - 1]!, points[at]!];
    const [left, right, top, bottom] = [Math.min(a.x, b.x), Math.max(a.x, b.x), Math.min(a.y, b.y), Math.max(a.y, b.y)];
    if (boxes.some((box) => right > box.x + 1 && left < box.x + box.width - 1 && bottom > box.y + 1 && top < box.y + box.height - 1)) count += 1;
  }
  return count;
}

const length = (points: Point[]) => points.slice(1).reduce((sum, point, at) => sum + Math.abs(point.x - points[at]!.x) + Math.abs(point.y - points[at]!.y), 0);

/** The routes worth trying between two ends, each leaving `start` along
 * `out` and arriving at `end` along `into`: one turn, or two about a line
 * between them or just clear of a box in the way. */
function candidates(start: Point, out: Axis, end: Point, into: Axis, boxes: Box[]): Point[][] {
  const from = { x: start.x + out.x * STUB, y: start.y + out.y * STUB };
  const to = { x: end.x - into.x * STUB, y: end.y - into.y * STUB };
  const [left, right, top, bottom] = [Math.min(from.x, to.x) - 60, Math.max(from.x, to.x) + 60, Math.min(from.y, to.y) - 60, Math.max(from.y, to.y) + 60];
  const near = boxes.filter((box) => box.x < right && box.x + box.width > left && box.y < bottom && box.y + box.height > top);
  const xs = [(from.x + to.x) / 2, ...near.flatMap((box) => [box.x - CLEARANCE, box.x + box.width + CLEARANCE])];
  const ys = [(from.y + to.y) / 2, ...near.flatMap((box) => [box.y - CLEARANCE, box.y + box.height + CLEARANCE])];
  const middles: Point[][] = [
    [{ x: from.x, y: to.y }],
    [{ x: to.x, y: from.y }],
    ...xs.map((x) => [{ x, y: from.y }, { x, y: to.y }]),
    ...ys.map((y) => [{ x: from.x, y }, { x: to.x, y }]),
  ];
  return middles.map((middle) => simplified([start, from, ...middle, to, end]));
}

/** A laid-out route (`laid`) whose points moved with their boxes (`moved`):
 * as it was where nothing moved, or all of it moved alike; else its shape
 * kept, at right angles (`squared`), while that still runs clear of the
 * boxes, never doubles back and is not much longer than need be; else
 * routed afresh between its ends (which stay where they are on their boxes,
 * left and entered as laid out) round `boxes`: of the routes tried, the one
 * through the fewest boxes, then never doubling back, then the shortest with
 * the fewest turns, the first of those that tie. `boxes` are asked for only
 * then. */
export function rerouted(laid: Point[], moved: Point[], boxesNow: () => Box[]): Point[] {
  if (laid.length < 2) return moved;
  const [dx, dy] = [moved[0]!.x - laid[0]!.x, moved[0]!.y - laid[0]!.y];
  if (moved.every((point, at) => Math.abs(point.x - laid[at]!.x - dx) < 0.5 && Math.abs(point.y - laid[at]!.y - dy) < 0.5)) return moved;
  const boxes = boxesNow();
  const kept = squared(laid, moved);
  const start = moved[0]!;
  const end = moved.at(-1)!;
  const fresh = candidates(start, heading(laid, 0, 1), end, heading(laid, laid.length - 1, -1), boxes);
  const score = (points: Point[]) => blockedRuns(points, boxes) * 1e6 + folds(points) * 1e5 + length(points) + (points.length - 2) * 20;
  let best = fresh[0]!;
  for (const route of fresh.slice(1)) if (score(route) < score(best)) best = route;
  const clear = blockedRuns(kept, boxes) === 0 && folds(kept) === 0;
  return clear && length(kept) <= length(best) * 1.5 + 40 ? kept : best;
}
