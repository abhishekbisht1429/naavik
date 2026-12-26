/** Where the mission ring puts each configuration: on the ring of its level
 * (1: a starting point, n: n − 1 settings changed from its own), at the angle
 * of a radial tree (each starting point's configurations grown out from it:
 * the leaves spread evenly round the circle, a configuration between those
 * that grew from it); how each link is drawn (along its ring when both
 * ends are on one, else straight); and where each of its texts is written,
 * none over another (`placeRingTexts`). Pure. */

import { type NameAsked, type NameBox, type NameLine, type NameTaken, placeNames, placesRound } from "../../../ui/graphs";

export interface RingNode {
  level: number;
  /** The configuration it grew from (null: a starting point). */
  parent: number | null;
  /** Its starting point. */
  start: number;
  /** How many runs it holds (its size). */
  runs: number;
}

export interface PlacedDot {
  x: number;
  y: number;
  /** Radians, 0 to the right, clockwise (the screen's y down). */
  angle: number;
  /** Its radius. */
  r: number;
}

export interface RingLayout {
  cx: number;
  cy: number;
  /** The mission's ring's radius. */
  outer: number;
  /** The radius of each level's ring, from level 1 (index 0). */
  rings: number[];
  /** The middle's radius (what every session file shares). */
  middle: number;
  dots: PlacedDot[];
}

/** The angle the first starting point is put at: to the left, as the eye starts. */
const FIRST_ANGLE = Math.PI;

/** Each configuration's place in a `width` × `height` drawing; siblings in the order `order` gives (lower first). */
export function ringLayout(nodes: readonly RingNode[], width: number, height: number,
  order: (a: number, b: number) => number = (a, b) => a - b): RingLayout {
  const { cx, cy, outer } = ringCircle(width, height);
  const levels = Math.max(1, ...nodes.map((node) => node.level));
  const middle = Math.min(27, outer * 0.12);
  const first = Math.min(outer * 0.3, middle + 58);
  const last = outer - 34;
  const step = levels > 1 ? (last - first) / (levels - 1) : 0;
  const rings = Array.from({ length: levels }, (_, index) => first + index * step);

  const children = new Map<number, number[]>();
  const roots: number[] = [];
  nodes.forEach((node, index) => {
    if (node.parent === null || node.parent === index || nodes[node.parent] === undefined) roots.push(index);
    else children.set(node.parent, [...(children.get(node.parent) ?? []), index]);
  });
  roots.sort((a, b) => nodes[a]!.start - nodes[b]!.start || order(a, b));
  for (const list of children.values()) list.sort(order);

  const leaves = new Map<number, number>();
  const count = (index: number, seen: Set<number>): number => {
    if (seen.has(index)) return 1;
    seen.add(index);
    const mine = children.get(index) ?? [];
    const total = mine.length ? mine.reduce((sum, child) => sum + count(child, seen), 0) : 1;
    leaves.set(index, total);
    return total;
  };
  const seen = new Set<number>();
  const all = roots.reduce((sum, root) => sum + count(root, seen), 0) || 1;
  const slot = (2 * Math.PI) / all;
  const angles = new Map<number, number>();
  const place = (index: number, from: number): void => {
    const mine = children.get(index) ?? [];
    if (!mine.length) { angles.set(index, from + slot / 2); return; }
    let at = from;
    for (const child of mine) { place(child, at); at += (leaves.get(child) ?? 1) * slot; }
    angles.set(index, (angles.get(mine[0]!)! + angles.get(mine[mine.length - 1]!)!) / 2);
  };
  let at = 0;
  for (const root of roots) { place(root, at); at += (leaves.get(root) ?? 1) * slot; }
  // The first starting point to the left.
  const turn = roots.length ? FIRST_ANGLE - angles.get(roots[0]!)! : 0;

  // Dots shrink to fit the most crowded ring.
  const perRing = rings.map((_, level) => nodes.filter((node) => node.level === level + 1).length);
  const room = Math.min(...rings.map((radius, level) => (perRing[level] ? (2 * Math.PI * radius) / perRing[level]! : Infinity)), slot * last);
  // And to fit between rings: two dots at one angle on neighbouring rings, with the marks round them, apart.
  const between = levels > 1 ? Math.max(0.12, (step / 2 - 9) / 17) : 1;
  const scale = Math.min(1, Math.max(0.35, room / 34), between);
  const dots = nodes.map((node, index) => {
    const angle = normal((angles.get(index) ?? 0) + turn);
    const radius = rings[Math.max(0, node.level - 1)]!;
    const r = (node.runs === 0 ? 12 : Math.min(17, 10 + 1.5 * node.runs)) * scale;
    return { x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle), angle, r };
  });
  return { cx, cy, outer, rings, middle, dots };
}

/** The mission's ring in a `width` × `height` drawing: its middle and its radius. */
function ringCircle(width: number, height: number): { cx: number; cy: number; outer: number } {
  return { cx: width / 2, cy: height / 2 + 4, outer: Math.max(60, Math.min(width, height) / 2 - 28) };
}

export interface Size {
  width: number;
  height: number;
}

/** How far the keys stay from the mission's ring (its glow). */
const KEY_GAP = 10;

/** How high a drawing `width` wide is that holds the ring, laid out in its top `height`, and the keys in its bottom
 * corners (`left`, `right`: how far each reaches from its corner, sideways and up): `height` where they are clear of
 * the mission's ring beside it; more where the ring would run over one, which is under it then. */
export function heightWithKeys(width: number, height: number, keys: { left?: Size | null; right?: Size | null }): number {
  const { cx, cy, outer } = ringCircle(width, height);
  const clear = outer + KEY_GAP;
  // `across`: how far the key's near edge is from the ring's middle, sideways (none: it reaches under the middle).
  const needs = (key: Size | null | undefined, across: number) => (!key || across >= clear ? height
    : Math.ceil(cy + Math.sqrt(clear * clear - Math.max(0, across) ** 2) + key.height));
  return Math.max(height, needs(keys.left, cx - (keys.left?.width ?? 0)), needs(keys.right, width - (keys.right?.width ?? 0) - cx));
}

function normal(angle: number): number {
  const turn = 2 * Math.PI;
  return ((angle % turn) + turn) % turn;
}

export interface LinkShape {
  /** The SVG path of its line: from its start to its tip, or to its arrowhead's back when it has one. */
  d: string;
  /** Where it ends (its arrowhead's point, when it has one) and the way it points there (a unit vector). */
  tip: { x: number; y: number; ux: number; uy: number };
  /** Where its arrowhead's back is, its line ending there (null: it has no arrowhead). */
  back: { x: number; y: number } | null;
  /** Where its words go first: its middle, and the way off it (a unit vector) if they must move. */
  middle: { x: number; y: number; nx: number; ny: number };
  /** Its length. */
  length: number;
  /** Points along it, from its start to its tip: what it passes, its arrowhead with its line (an arc: closely
   * enough to follow it). */
  points: { x: number; y: number }[];
}

/** How far round a dot its own marks are (its runs' arcs), and the selected one's (the ring round it): nothing is
 * written over them, and no link is drawn over them. */
const MARKS = 4;
const SELECTED_MARKS = 11;
/** From there to the point of an arrowhead that arrives at the dot: clear of the marks' own width. */
const HEAD_GAP = 3;
/** How long an arrowhead is, from its back to its point, and how far its back reaches to either side. */
const HEAD = 7;
const HEAD_WIDE = HEAD * 0.6;

/** How far from its middle a dot of radius `r` is drawn: its disc and the marks round it, the selected one's too. */
export function marksEnd(r: number, selected: boolean): number {
  return r + (selected ? SELECTED_MARKS : MARKS);
}

/** What a link is drawn with: the dot selected (its marks reach further), and whether it has an arrowhead. */
export interface LinkEnds {
  selected?: number | null;
  head?: boolean;
}

/** A link from `from` to `to`: along their ring when both are on one (the short way round), else straight. Its line
 * starts where `from`'s marks end; it ends there at `to`, or, with an arrowhead, its point stops just short of
 * `to`'s marks and its line at the head's back. Two dots with no room between their marks for that: each end as
 * much nearer its dot as the room is short. */
export function linkShape(layout: RingLayout, from: number, to: number, levels: readonly number[], ends: LinkEnds = {}): LinkShape {
  const [a, b] = [layout.dots[from]!, layout.dots[to]!];
  // How far from each dot's middle the link keeps, and how long its head is.
  const kept = [marksEnd(a.r, ends.selected === from), marksEnd(b.r, ends.selected === to) + (ends.head ? HEAD_GAP : 0), ends.head ? HEAD : 0] as const;
  /** Those three as they fit in `room`, each given in what `room` is measured in. */
  const fitted = (room: number, [start, end, head]: readonly [number, number, number]) => {
    const fits = Math.min(1, room / (start + end + head));
    return [start * fits, end * fits, head * fits] as const;
  };
  if (levels[from] === levels[to]) {
    const radius = layout.rings[levels[from]! - 1]!;
    let delta = normal(b.angle - a.angle);
    if (delta > Math.PI) delta -= 2 * Math.PI;
    const way = delta >= 0 ? 1 : -1;
    // How far round the ring a point is that is `reach` away, straight.
    const round = (reach: number) => 2 * Math.asin(Math.min(1, reach / (2 * radius)));
    const [before, after, head] = fitted(Math.abs(delta), [round(kept[0]), round(kept[1]), round(kept[2])]);
    const start = a.angle + way * before;
    // The same way round as it is drawn: its end told from its start, not from the other dot's own angle.
    const end = a.angle + delta - way * after;
    const at = (angle: number): [number, number] => [layout.cx + radius * Math.cos(angle), layout.cy + radius * Math.sin(angle)];
    const [[sx, sy], [bx, by], [ex, ey]] = [at(start), at(end - way * head), at(end)];
    // A head lies straight from its back to its point, both on the ring; a line without one ends along the ring.
    const chord = Math.hypot(ex - bx, ey - by);
    const tangent = end + (way * Math.PI) / 2;
    const [ux, uy] = chord > 1e-9 ? [(ex - bx) / chord, (ey - by) / chord] : [Math.cos(tangent), Math.sin(tangent)];
    const half = a.angle + delta / 2;
    return {
      // The short way round: never the large arc.
      d: `M${sx},${sy} A${radius},${radius} 0 0 ${way > 0 ? 1 : 0} ${bx},${by}`,
      tip: { x: ex, y: ey, ux, uy },
      back: ends.head ? { x: bx, y: by } : null,
      middle: { x: layout.cx + radius * Math.cos(half), y: layout.cy + radius * Math.sin(half), nx: Math.cos(half), ny: Math.sin(half) },
      length: Math.abs(delta) * radius,
      points: arcPoints(layout.cx, layout.cy, radius, start, end),
    };
  }
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const [ux, uy] = [(b.x - a.x) / length, (b.y - a.y) / length];
  const [before, after, head] = fitted(length, kept);
  const [sx, sy] = [a.x + ux * before, a.y + uy * before];
  const [ex, ey] = [b.x - ux * after, b.y - uy * after];
  const [mx, my] = [(sx + ex) / 2, (sy + ey) / 2];
  // Off the line away from the middle of the drawing.
  const away = (mx - layout.cx) * -uy + (my - layout.cy) * ux >= 0 ? 1 : -1;
  return {
    d: `M${sx},${sy} L${ex - ux * head},${ey - uy * head}`,
    tip: { x: ex, y: ey, ux, uy },
    back: ends.head ? { x: ex - ux * head, y: ey - uy * head } : null,
    middle: { x: mx, y: my, nx: -uy * away, ny: ux * away },
    length: Math.hypot(ex - sx, ey - sy),
    points: [{ x: sx, y: sy }, { x: ex, y: ey }],
  };
}

/** How far from the middle's marks a pair's arc keeps, and how far past the ring its two dots share its top is. */
const PAIR_CLEAR = 14;
const PAIR_OFF_RING = 16;
/** How many straight pieces a pair's arc is followed by. */
const PAIR_PARTS = 16;

/** The arc that joins a pair of dots compared with each other (`from`, `to`): bowed to the side of their straight
 * line that is away from the middle, so that it is told from a link (which runs straight, or along a ring) and
 * passes clear of the middle, and no further out than the mission's ring. It starts and ends where its dots'
 * marks end (`selected`: that dot's reach further); it has no arrowhead. */
export function pairArc(layout: RingLayout, from: number, to: number, selected: number | null = null): LinkShape {
  const [a, b] = [layout.dots[from]!, layout.dots[to]!];
  const { cx, cy } = layout;
  const [mx, my] = [(a.x + b.x) / 2, (a.y + b.y) / 2];
  const chord = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  // The way it bows: square to the pair's line, to the side away from the middle.
  const side = (mx - cx) * -(b.y - a.y) + (my - cy) * (b.x - a.x) >= 0 ? 1 : -1;
  const [nx, ny] = [(-(b.y - a.y) / chord) * side, ((b.x - a.x) / chord) * side];
  const off = Math.hypot(mx - cx, my - cy);
  const along = (mx - cx) * nx + (my - cy) * ny;
  const [ra, rb] = [Math.hypot(a.x - cx, a.y - cy), Math.hypot(b.x - cx, b.y - cy)];
  // At most: its top inside the mission's ring. At least: past the ring both dots are on (their link is along it).
  const most = 2 * (-along + Math.sqrt(Math.max(0, along * along - off * off + (layout.outer - 5) ** 2)));
  const least = Math.abs(ra - rb) < 2 ? 2 * (ra + PAIR_OFF_RING - off) : 0;
  const clear = marksEnd(layout.middle, false) + PAIR_CLEAR;
  const drawn = (bow: number) => {
    const [px, py] = [mx + nx * bow, my + ny * bow];
    const end = (dot: PlacedDot, index: number) => {
      const reach = Math.hypot(px - dot.x, py - dot.y) || 1;
      const kept = Math.min(marksEnd(dot.r, selected === index), reach / 2);
      return { x: dot.x + ((px - dot.x) / reach) * kept, y: dot.y + ((py - dot.y) / reach) * kept };
    };
    const [start, tip] = [end(a, from), end(b, to)];
    const points = Array.from({ length: PAIR_PARTS + 1 }, (_, index) => {
      const t = index / PAIR_PARTS;
      return { x: (1 - t) ** 2 * start.x + 2 * t * (1 - t) * px + t * t * tip.x, y: (1 - t) ** 2 * start.y + 2 * t * (1 - t) * py + t * t * tip.y };
    });
    return { px, py, start, tip, points };
  };
  let bow = Math.min(most, Math.max(18, chord * 0.22, least));
  // A pair across the middle: bowed further, until it is clear of it.
  for (let tries = 0; tries < 6 && bow < most && drawn(bow).points.some((point) => Math.hypot(point.x - cx, point.y - cy) < clear); tries += 1) {
    bow = Math.min(most, bow * 1.5);
  }
  const { px, py, start, tip, points } = drawn(bow);
  const way = Math.hypot(tip.x - px, tip.y - py) || 1;
  const top = points[PAIR_PARTS / 2]!;
  return {
    d: `M${start.x},${start.y} Q${px},${py} ${tip.x},${tip.y}`,
    tip: { ...tip, ux: (tip.x - px) / way, uy: (tip.y - py) / way },
    back: null,
    middle: { x: top.x, y: top.y, nx, ny },
    length: points.slice(1).reduce((sum, point, index) => sum + Math.hypot(point.x - points[index]!.x, point.y - points[index]!.y), 0),
    points,
  };
}

/** Points along the arc round (`cx`, `cy`) from angle `from` to `to`: one about every `ARC_STEP` pixels. */
function arcPoints(cx: number, cy: number, radius: number, from: number, to: number): { x: number; y: number }[] {
  const parts = Math.max(1, Math.ceil((Math.abs(to - from) * radius) / ARC_STEP));
  return Array.from({ length: parts + 1 }, (_, index) => {
    const angle = from + ((to - from) * index) / parts;
    return { x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) };
  });
}

const ARC_STEP = 10;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What the ring writes, each as wide and high as it is drawn. */
export interface RingTexts {
  /** The mission's name on its ring: the ground it is written on. */
  mission: Size;
  /** "★ best" by the best dot (null: there is none). */
  best: ({ dot: number } & Size) | null;
  /** The dots' names, of the dots that have one. A starting dot's with its file under it: `alone`, its name's own
   * size, as it is written where the two have no place. */
  names: readonly ({ dot: number; alone?: Size } & Size)[];
  /** The changes written by links (the hovered dot's): each by its link's number, with that link's middle. */
  changes: readonly ({ link: number; middle: LinkShape["middle"] } & Size)[];
  /** Each ring's name, from the first ring. */
  rings: readonly Size[];
}

/** What the texts are written round, and what is looked at. */
export interface RingDrawn {
  hovered: number | null;
  selected: number | null;
  /** The starting dots: their names say their files, and a spoke joins each to the middle. */
  starts: readonly number[];
  /** The links drawn (one faded away is none): `path` those of the path to the best, which no name runs through;
   * through another, only a name with no place off it. */
  links: readonly { shape: LinkShape; path: boolean }[];
  /** What is drawn over the ring's corners (its keys). */
  keys: readonly Box[];
}

/** Where each text is written (by its dot, its link, its ring), as large as it is there; one with no free place is
 * not in it. */
export interface RingPlaces {
  mission: Box;
  best: Box | null;
  names: Map<number, Box>;
  changes: Map<number, Box>;
  rings: Map<number, Box>;
}

/** From a dot's marks to its name. */
const NAME_GAP = 2;
/** How near a line a name may come: the path to the best, and another; and how near the mission's ring any text. */
const LINE_REACH = 3;
const FAINT_REACH = 1.5;
/** How near an arrowhead's edge a name may come. */
const HEAD_CLEAR = 1;
const RING_GAP = 5;
/** The texts in the order they choose their places: what is first is never left out for what is after it. */
const FIRST = { fixed: 6, hovered: 5, selected: 4, change: 3, start: 2, ring: 1, name: 0 } as const;
/** Where a ring's name is first tried (up and to the left, on a line out from the middle), and how far round its
 * ring it then moves, to either side in turn. */
const RING_NAME_ANGLE = (208 * Math.PI) / 180;
const RING_NAME_STEP = (14 * Math.PI) / 180;
/** How far off its link's middle a change is tried: along the way off it, and slid along the link. */
const SHIFTS = [0, 13, -13, 26, -26, 40, -40, 56, -56, 74, -74, 94, -94];
const SLIDES = [0, 0.35, -0.35, 0.7, -0.7];

type RingText = { kind: "mission" } | { kind: "best" } | { kind: "name"; dot: number } | { kind: "change"; link: number } | { kind: "ring"; ring: number };

/** Where every text of the ring is written, none over another, over a dot (its marks with it), the middle or a key,
 * nor past the drawing's edge (`drawing`'s size): the mission's name on its ring; then, each at the first of its
 * places that is free and left out when none is, "★ best" (over its dot, else round it), the hovered dot's name and
 * the selected one's (under the dot, else round it), the changes (at their link's middle, else the nearest spot off
 * it), the starting dots' names, the rings' names (each on its ring, moved round it) and the other dots' names.
 * A name not on a ground of its own (all but the mission's and the changes) is inside the mission's ring and keeps
 * off the path to the best and every arrowhead, and off the other links and the spokes where it has a place clear of
 * them; a change crosses the mission's ring only where it has no place inside it. */
export function placeRingTexts(layout: RingLayout, texts: RingTexts, drawn: RingDrawn, drawing: Size): RingPlaces {
  const { cx, cy, outer, dots } = layout;
  const edges = (box: Box): NameBox => ({ left: box.x, right: box.x + box.width, top: box.y, bottom: box.y + box.height });
  const round = (x: number, y: number, r: number): NameBox => ({ left: x - r, right: x + r, top: y - r, bottom: y + r });
  const centred = (x: number, y: number, size: Size): NameBox => edges({ x: x - size.width / 2, y: y - size.height / 2, ...size });
  const marks = (dot: number) => marksEnd(dots[dot]!.r, dot === drawn.selected);
  const taken: NameTaken[] = [
    ...dots.map((dot, index) => round(dot.x, dot.y, marks(index))),
    round(cx, cy, marksEnd(layout.middle, false)),
    ...drawn.keys.map(edges),
    ...drawn.links.map(({ shape, path }): NameLine => ({ points: shape.points, reach: path ? LINE_REACH : FAINT_REACH, faint: !path })),
    // An arrowhead, of whatever link: as wide as it is, and no name over it.
    ...drawn.links.flatMap(({ shape }): NameLine[] => (shape.back ? [{ points: [shape.back, shape.tip], reach: HEAD_WIDE + HEAD_CLEAR }] : [])),
    ...drawn.starts.map((start): NameLine => ({ points: [{ x: cx, y: cy }, dots[start]!], reach: FAINT_REACH, faint: true })),
  ];
  const starts = new Set(drawn.starts);
  /** `place` is inside the mission's ring, clear of its line. */
  const within = (place: NameBox) => [place.left, place.right].every((x) => [place.top, place.bottom]
    .every((y) => Math.hypot(x - cx, y - cy) <= outer - RING_GAP));
  const roundDot = (dot: number, size: Size) => placesRound(dots[dot]!, marks(dot) + NAME_GAP, size.width, size.height).filter(within);
  const mission = centred(cx, cy - outer, texts.mission);
  const asked: NameAsked<RingText>[] = [{ of: { kind: "mission" }, places: [mission], givesWay: false, overLines: true, priority: FIRST.fixed }];
  if (texts.best) {
    const { x, y } = dots[texts.best.dot]!;
    // Over its dot first, then as a name is tried.
    const places = roundDot(texts.best.dot, texts.best);
    const over = places.filter((place) => place.bottom < y && place.left < x && place.right > x);
    asked.push({ of: { kind: "best" }, places: [...over, ...places.filter((place) => !over.includes(place))], givesWay: true, priority: FIRST.fixed });
  }
  for (const name of texts.names) {
    asked.push({
      of: { kind: "name", dot: name.dot }, places: [...roundDot(name.dot, name), ...(name.alone ? roundDot(name.dot, name.alone) : [])], givesWay: true,
      priority: name.dot === drawn.hovered ? FIRST.hovered : name.dot === drawn.selected ? FIRST.selected : starts.has(name.dot) ? FIRST.start : FIRST.name,
    });
  }
  for (const { link, middle, width, height } of texts.changes) {
    const near = SHIFTS.flatMap((shift) => SLIDES.map((slide) => ({ shift, slide: slide * width })))
      .sort((one, other) => Math.hypot(one.shift, one.slide) - Math.hypot(other.shift, other.slide))
      .map(({ shift, slide }) => centred(middle.x + middle.nx * shift - middle.ny * slide, middle.y + middle.ny * shift + middle.nx * slide, { width, height }));
    // On its own ground, it may cross the mission's ring: only where it has no place inside it.
    asked.push({ of: { kind: "change", link }, givesWay: true, overLines: true, priority: FIRST.change, places: [...near.filter(within), ...near.filter((place) => !within(place))] });
  }
  texts.rings.forEach((size, ring) => {
    const radius = layout.rings[ring]!;
    const turns = Math.floor(Math.PI / RING_NAME_STEP);
    const angles = [RING_NAME_ANGLE, ...Array.from({ length: turns }, (_, index) => [1, -1].map((side) => RING_NAME_ANGLE + side * (index + 1) * RING_NAME_STEP)).flat()];
    asked.push({
      of: { kind: "ring", ring }, givesWay: true, priority: FIRST.ring,
      places: angles.map((angle) => centred(cx + radius * Math.cos(angle), cy + radius * Math.sin(angle), size)),
    });
  });

  const sized = (at: NameBox): Box => ({ x: at.left, y: at.top, width: at.right - at.left, height: at.bottom - at.top });
  const places: RingPlaces = { mission: sized(mission), best: null, names: new Map(), changes: new Map(), rings: new Map() };
  for (const { of, at } of placeNames(asked, taken, drawing)) {
    const box = sized(at);
    if (of.kind === "mission") continue;
    if (of.kind === "best") places.best = box;
    else if (of.kind === "name") places.names.set(of.dot, box);
    else if (of.kind === "change") places.changes.set(of.link, box);
    else places.rings.set(of.ring, box);
  }
  return places;
}

/** The arrowhead of a link that ends at `tip`: a triangle, its point there, its back where the link's line ends. */
export function arrowhead(tip: LinkShape["tip"]): string {
  const { x, y, ux, uy } = tip;
  const [bx, by] = [x - ux * HEAD, y - uy * HEAD];
  return `M${x},${y} L${bx - uy * HEAD_WIDE},${by + ux * HEAD_WIDE} L${bx + uy * HEAD_WIDE},${by - ux * HEAD_WIDE}Z`;
}
