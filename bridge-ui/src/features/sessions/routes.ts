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
 *   out of the step's left or right side, up a track of its own on that side of the
 *   iteration, along a lane of its own in the gap above it, and up into
 *   the component -- straight, or, where a box below it is in the way, up
 *   a column of its own in the panel's margin and along a channel in the
 *   gap under it.
 *
 * - **between two in the iteration** (a step needing a step or a hook):
 *   out of the one's left or right side and into the other's same side (a
 *   first drawing: the layout routes it again, round the cards).
 *
 * Which side is the one with the fewest crossings, then the shortest way. On
 * a step's or a hook's side, what comes in is in its top half and what goes
 * out in its bottom half.
 *
 * Every route starts at the box that needs (its pin) and ends at what it
 * needs. A pin with no line (`stubs`) gets its point on its side too, among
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

/** A pin with no line (nothing fills it, or a spare output to drag from): its point on `node`'s `side`, no route. */
export interface Stub {
  id: string;
  node: string;
  side: "right" | "top" | "bottom";
  out?: boolean;
}

/** The side of the iteration's steps and hooks a line is on. */
export type FlankSide = "left" | "right";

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
  /** The top of the gap the lanes run in; the iteration's left and right sides. */
  laneTop: number;
  iterationLeft: number;
  iterationRight: number;
  /** Lines already placed: crossings with them count. */
  placed?: Point[][];
  /** The side of each lane and side link (by its id), when already chosen. */
  sides?: Map<string, FlankSide>;
  /** What the tracks and lanes move with (the outermost band or frame). */
  iteration?: string;
  /** The room at a frame's top its title takes. */
  headOf: (frame: string) => number;
}

/** The least between two lines running alongside each other, wherever there is room. */
export const LINE_GAP = 14;
const TRACK_START = 18;

/** `count` points evenly between `from` and `to`, neither end included. */
export function spread(from: number, to: number, count: number): number[] {
  return Array.from({ length: count }, (_, at) => from + ((to - from) * (at + 1)) / (count + 1));
}

/** How tall a gap between layers must be for `channels` channels. */
export function gapFor(channels: number): number {
  return LINE_GAP * (channels + 1) + 10;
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

// -- a line split off to several ends --------------------------------------------------------

/** How far two routes run on one line from where both start. */
export function sharedLength(a: Point[], b: Point[]): number {
  const same = (p: Point, q: Point) => Math.abs(p.x - q.x) < 0.5 && Math.abs(p.y - q.y) < 0.5;
  if (!a.length || !b.length || !same(a[0]!, b[0]!)) return 0;
  let [here, i, j, length] = [a[0]!, 1, 1, 0];
  while (i < a.length && j < b.length) {
    const [p, q] = [a[i]!, b[j]!];
    const [toP, toQ] = [Math.hypot(p.x - here.x, p.y - here.y), Math.hypot(q.x - here.x, q.y - here.y)];
    if (toP < 0.5) { i += 1; continue; }
    if (toQ < 0.5) { j += 1; continue; }
    if (Math.abs((p.x - here.x) / toP - (q.x - here.x) / toQ) > 0.01 || Math.abs((p.y - here.y) / toP - (q.y - here.y) / toQ) > 0.01) break;
    here = toP < toQ ? p : q;
    length += Math.min(toP, toQ);
  }
  return length;
}

/** `route` from `length` along it on. */
export function routeAfter(route: Point[], length: number): Point[] {
  let left = length;
  for (let at = 1; at < route.length; at += 1) {
    const [from, to] = [route[at - 1]!, route[at]!];
    const run = Math.hypot(to.x - from.x, to.y - from.y);
    if (left < run) return [{ x: from.x + ((to.x - from.x) * left) / run, y: from.y + ((to.y - from.y) * left) / run }, ...route.slice(at)];
    left -= run;
  }
  return route.slice(-1);
}

// -- the routing -----------------------------------------------------------------------------

type Side = "top" | "bottom" | "left" | "right";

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
 * outermost track), one rule for ordering a gap's channels, and the panels'
 * margin the columns are in. */
function routed(input: RouteInput, lanes: LaneLink[], rule: number, indirect: Set<string>, margin: "left" | "right",
  sides: Map<string, FlankSide>): Routed {
  const { boxes } = input;
  const flank = (id: string): FlankSide => sides.get(id) ?? "right";
  // Each lane's place among those on its side (first: the top lane).
  const beside = { left: lanes.filter((link) => flank(link.id) === "left"), right: lanes.filter((link) => flank(link.id) === "right") };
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
  const attached = new Map<string, { key: string; order: number }[]>();
  // On a left or right side, `out` says its half.
  const attach = (node: string, side: Side, key: string, order: number, out = false) => {
    const name = `${node}\u0000${side}\u0000${(side === "left" || side === "right") && out ? "out" : "in"}`;
    attached.set(name, [...(attached.get(name) ?? []), { key, order }]);
  };
  for (const shape of shapes) {
    const { link, up, passing } = shape;
    attach(link.source, up ? "top" : "bottom", `${link.id}\u0000from`, passing[0] ?? middle(boxes.get(link.target)!));
    attach(link.target, up ? "bottom" : "top", `${link.id}\u0000to`, -2e6 + (passing.at(-1) ?? middle(boxes.get(link.source)!)));
  }
  for (const link of lanes) {
    const at = lane.get(link.id)!;
    attach(link.framed, flank(link.id), `${link.id}\u0000from`, count - 1 - at, link.reversed);
    attach(link.member, "bottom", `${link.id}\u0000to`, indirect.has(link.id) ? (margin === "right" ? 1e6 - at : -3e6 + at)
      : flank(link.id) === "left" ? -2.5e6 + at : -1e6 - at);
  }
  const sideLinks = input.sideLinks ?? [];
  // What comes from above, above the lanes' (the nearest first); what comes from below, under them (the nearest last).
  const facing = (node: string, other: string) => {
    const down = boxes.get(other)!.y - boxes.get(node)!.y;
    return down < 0 ? -2e6 - down : 2e6 - down;
  };
  for (const link of sideLinks) {
    attach(link.consumer, flank(link.id), `${link.id}\u0000from`, facing(link.consumer, link.provider));
    attach(link.provider, flank(link.id), `${link.id}\u0000to`, facing(link.provider, link.consumer), true);
  }
  for (const stub of input.stubs ?? []) attach(stub.node, stub.side, `${stub.id}\u0000stub`, 3e6, stub.out);
  const ports = new Map<string, Point>();
  for (const [name, list] of attached) {
    const [node, side, half] = name.split("\u0000") as [string, Side, "in" | "out"];
    const box = boxes.get(node)!;
    list.sort((a, b) => a.order - b.order);
    if (side === "right" || side === "left") {
      const tall = (input.frames.has(node) ? input.headOf(node) : box.height) / 2;
      const x = side === "right" ? box.x + box.width : box.x;
      list.forEach(({ key }, at) => ports.set(key, { x, y: box.y + (half === "out" ? tall : 0) + (tall * (at + 0.5)) / list.length, anchor: node }));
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
    const side = flank(link.id);
    const out = TRACK_START + (beside[side].length - 1 - beside[side].indexOf(link)) * LINE_GAP;
    const track = side === "right" ? input.iterationRight + out : input.iterationLeft - out;
    const y = input.laneTop + at * LINE_GAP;
    const points: Point[] = [start, { x: track, y: start.y, anchor: input.iteration }, { x: track, y, anchor: input.iteration }];
    if (indirect.has(link.id)) {
      const panel = input.panelOf.get(link.member)!;
      const { box } = panels.get(panel)!;
      const inset = 6 + columns.get(link.id)! * LINE_GAP;
      const column = margin === "right" ? box.x + box.width - inset : box.x + inset;
      const channel = channels.get(`${link.id}\u0000lane`)!.y;
      points.push({ x: column, y, anchor: panel }, { x: column, y: channel, anchor: panel }, { x: end.x, y: channel, anchor: panel });
    } else {
      points.push({ x: end.x, y, anchor: input.iteration });
    }
    points.push(end);
    routes.set(link.id, link.reversed ? points.reverse() : points);
  }
  sideLinks.forEach((link) => {
    const start = ports.get(`${link.id}\u0000from`)!;
    const end = ports.get(`${link.id}\u0000to`)!;
    const track = flank(link.id) === "right" ? Math.max(start.x, end.x) + 12 : Math.min(start.x, end.x) - 12;
    routes.set(link.id, [start, { x: track, y: start.y, anchor: input.iteration }, { x: track, y: end.y, anchor: input.iteration }, end]);
  });
  const stubs = new Map((input.stubs ?? []).map((stub) => [stub.id, ports.get(`${stub.id}\u0000stub`)!]));
  return { routes, stubs };
}

/** The routes, and the point of each pin with no line. */
export interface Routed {
  routes: Map<string, Point[]>;
  stubs: Map<string, Point>;
}

/** The orderings of the lanes worth trying: by where they go, by where
 * they come from, and both ways round. */
function orderings(input: RouteInput, sides: Map<string, FlankSide>): LaneLink[][] {
  // How far along it goes, from its side.
  const to = (link: LaneLink) => (sides.get(link.id) === "left" ? -1 : 1) * middle(input.boxes.get(link.member)!);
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

const lengthOf = (points: Point[]) =>
  points.slice(1).reduce((sum, point, at) => sum + Math.abs(point.x - points[at]!.x) + Math.abs(point.y - points[at]!.y), 0);

/** Every link and lane routed: of the orderings tried, the one with the
 * fewest crossings, then the shortest (the first of those that tie); each
 * lane and side link on the side that leaves the fewest, unless given. */
export function routeEdges(input: RouteInput): Routed & { sides: Map<string, FlankSide> } {
  const indirect = new Set(input.lanes.filter((link) => blocked(input, link.member)).map((link) => link.id));
  const sides = new Map(input.sides ?? []);
  const placed = input.placed ?? [];
  type Found = { found: Routed; crossing: number; length: number; draw: (sides: Map<string, FlankSide>) => Found };
  const better = (a: Found, b: Found) => a.crossing < b.crossing || (a.crossing === b.crossing && a.length < b.length - 0.5);
  const drawing = (draw: () => Routed, again: Found["draw"]): Found => {
    const found = draw();
    const routes = [...found.routes.values()];
    return { found, crossing: crossings([...placed, ...routes]), length: routes.reduce((sum, points) => sum + lengthOf(points), 0), draw: again };
  };
  const search = (): Found => {
    let best: Found | undefined;
    orderings(input, sides).forEach((_, order) => {
      for (const margin of ["right", "left"] as const) {
        for (const rule of [0, 1, 2, 3]) {
          const draw = (on: Map<string, FlankSide>): Found => drawing(() => {
            const tried = orderings(input, on);
            return routed(input, tried[Math.min(order, tried.length - 1)]!, rule, indirect, margin, on);
          }, draw);
          const found = draw(sides);
          if (!best || better(found, best)) best = found;
        }
      }
    });
    return best!;
  };
  let best = search();
  if (!input.sides) {
    // One line at a time to its other side, kept where it is better, until none is.
    const ids = [...input.lanes, ...(input.sideLinks ?? [])].map((link) => link.id);
    for (let round = 0, moved = true; moved && round < 4; round += 1) {
      moved = false;
      for (const id of ids) {
        const before = sides.get(id) ?? "right";
        sides.set(id, before === "right" ? "left" : "right");
        const found = best.draw(sides);
        if (better(found, best)) {
          best = found;
          moved = true;
        } else sides.set(id, before);
      }
    }
    const again = search();
    if (better(again, best)) best = again;
  }
  return { ...best.found, sides };
}
