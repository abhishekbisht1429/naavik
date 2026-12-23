/** Where the mission ring puts each configuration: on the ring of its level
 * (1: a starting point, n: n − 1 settings changed from its own), at the angle
 * of a radial tree (each starting point's configurations grown out from it:
 * the leaves spread evenly round the circle, a configuration between those
 * that grew from it); and how each link is drawn (along its ring when both
 * ends are on one, else straight) and where its words go. Pure. */

import { type NameBox, placeNames } from "../../../ui/graphs";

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
  const cx = width / 2;
  const cy = height / 2 + 4;
  const outer = Math.max(60, Math.min(width, height) / 2 - 28);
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

function normal(angle: number): number {
  const turn = 2 * Math.PI;
  return ((angle % turn) + turn) % turn;
}

export interface LinkShape {
  /** The SVG path. */
  d: string;
  /** Where the arrowhead's tip is and the way it points (a unit vector). */
  tip: { x: number; y: number; ux: number; uy: number };
  /** Where its words go first: its middle, and the way off it (a unit vector) if they must move. */
  middle: { x: number; y: number; nx: number; ny: number };
  /** Its length. */
  length: number;
}

/** A link from `from` to `to`: along their ring when both are on one (the short way round), else straight. */
export function linkShape(layout: RingLayout, from: number, to: number, levels: readonly number[]): LinkShape {
  const [a, b] = [layout.dots[from]!, layout.dots[to]!];
  if (levels[from] === levels[to]) {
    const radius = layout.rings[levels[from]! - 1]!;
    let delta = normal(b.angle - a.angle);
    if (delta > Math.PI) delta -= 2 * Math.PI;
    const way = delta >= 0 ? 1 : -1;
    const start = a.angle + way * ((a.r + 4) / radius);
    const end = b.angle - way * ((b.r + 6) / radius);
    const [sx, sy] = [layout.cx + radius * Math.cos(start), layout.cy + radius * Math.sin(start)];
    const [ex, ey] = [layout.cx + radius * Math.cos(end), layout.cy + radius * Math.sin(end)];
    const tangent = end + (way * Math.PI) / 2;
    const half = a.angle + delta / 2;
    return {
      // The short way round: never the large arc.
      d: `M${sx},${sy} A${radius},${radius} 0 0 ${way > 0 ? 1 : 0} ${ex},${ey}`,
      tip: { x: ex, y: ey, ux: Math.cos(tangent), uy: Math.sin(tangent) },
      middle: { x: layout.cx + radius * Math.cos(half), y: layout.cy + radius * Math.sin(half), nx: Math.cos(half), ny: Math.sin(half) },
      length: Math.abs(delta) * radius,
    };
  }
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const [ux, uy] = [(b.x - a.x) / length, (b.y - a.y) / length];
  const [sx, sy] = [a.x + ux * (a.r + 4), a.y + uy * (a.r + 4)];
  const [ex, ey] = [b.x - ux * (b.r + 6), b.y - uy * (b.r + 6)];
  const [mx, my] = [(sx + ex) / 2, (sy + ey) / 2];
  // Off the line away from the middle of the drawing.
  const away = (mx - layout.cx) * -uy + (my - layout.cy) * ux >= 0 ? 1 : -1;
  return {
    d: `M${sx},${sy} L${ex},${ey}`,
    tip: { x: ex, y: ey, ux, uy },
    middle: { x: mx, y: my, nx: -uy * away, ny: ux * away },
    length: Math.hypot(ex - sx, ey - sy),
  };
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A dot's name to write (`index`: its dot), as wide and high as it takes, and whether it gives way. */
export interface DotName {
  index: number;
  width: number;
  height: number;
  givesWay: boolean;
}

/** How far round a dot its own marks reach (its ring, its runs' arcs): no other's name over them. */
const MARKS = 4;

/** Where each dot's name is written: under its dot, else over it, to its right or to its left, at the first place
 * clear of every dot and its marks, of `blocked` and of the names written before it (in the order given) and inside
 * the drawing; one that gives way is left out where none is (its dot says it when hovered), one that does not is
 * written under its dot. */
export function placeDotNames(asked: readonly DotName[], dots: readonly PlacedDot[], blocked: readonly Box[],
  drawing: { width: number; height: number }): Map<number, Box> {
  const edges = (box: Box): NameBox => ({ left: box.x, right: box.x + box.width, top: box.y, bottom: box.y + box.height });
  const taken = [...dots.map((dot) => edges({ x: dot.x - dot.r - MARKS, y: dot.y - dot.r - MARKS, width: 2 * (dot.r + MARKS), height: 2 * (dot.r + MARKS) })),
    ...blocked.map(edges)];
  const placesOf = ({ index, width, height }: DotName): NameBox[] => {
    const { x, y, r } = dots[index]!;
    const away = r + MARKS + 2;
    return [
      { x: x - width / 2, y: y + away, width, height },
      { x: x - width / 2, y: y - away - height, width, height },
      { x: x + away + 2, y: y - height / 2, width, height },
      { x: x - away - 2 - width, y: y - height / 2, width, height },
    ].map(edges);
  };
  const written = placeNames(asked.map((name) => ({ of: name.index, places: placesOf(name), givesWay: name.givesWay })), taken, drawing);
  return new Map(written.map(({ of, at }) => [of, { x: at.left, y: at.top, width: at.right - at.left, height: at.bottom - at.top }]));
}

/** Where each label goes: at its link's middle, else the nearest spot off it (along the link's normal, slid along the
 * link) that covers no dot, no `blocked` box (what is written by the dots) and no earlier label (labels first in
 * `labels` are placed first); with no such spot, the one covering least, dots counting most. */
export function placeLabels(labels: readonly { middle: LinkShape["middle"]; width: number; height: number }[],
  dots: readonly PlacedDot[], blocked: readonly Box[] = [], drawing?: { width: number; height: number }): Box[] {
  const placed: Box[] = [...blocked];
  const own: Box[] = [];
  const shared = (box: Box, other: Box) => Math.max(0, Math.min(box.x + box.width, other.x + other.width) - Math.max(box.x, other.x))
    * Math.max(0, Math.min(box.y + box.height, other.y + other.height) - Math.max(box.y, other.y));
  // Words over words are as unreadable as words over a dot: both weigh alike.
  // Words out of the drawing are not read at all: what of them is out weighs as words over words.
  const out = (box: Box) => (drawing ? box.width * box.height - shared(box, { x: 0, y: 0, ...drawing }) : 0);
  const covered = (box: Box) => out(box) + placed.reduce((sum, other) => sum + shared(box, other), 0)
    + dots.reduce((sum, dot) => sum + shared(box, { x: dot.x - dot.r - 2, y: dot.y - dot.r - 2, width: 2 * dot.r + 4, height: 2 * dot.r + 4 }), 0);
  for (const { middle, width, height } of labels) {
    const at = (shift: number, slide: number): Box => ({
      x: middle.x + middle.nx * shift - middle.ny * slide - width / 2,
      y: middle.y + middle.ny * shift + middle.nx * slide - height / 2, width, height,
    });
    const tries = SHIFTS.flatMap((shift) => [0, width * 0.35, -width * 0.35, width * 0.7, -width * 0.7].map((slide) => ({ shift, slide })))
      .sort((one, other) => Math.hypot(one.shift, one.slide) - Math.hypot(other.shift, other.slide));
    let chosen = at(0, 0);
    let least = Infinity;
    for (const { shift, slide } of tries) {
      const box = at(shift, slide);
      const cover = covered(box);
      if (cover < least) [chosen, least] = [box, cover];
      if (cover === 0) break;
    }
    placed.push(chosen);
    own.push(chosen);
  }
  return own;
}

const SHIFTS = [0, 13, -13, 26, -26, 40, -40, 56, -56, 74, -74, 94, -94];

/** The arrowhead at `tip`: a triangle pointing along it. */
export function arrowhead(tip: LinkShape["tip"], size = 7): string {
  const { x, y, ux, uy } = tip;
  return `M${x + ux * size},${y + uy * size} L${x - uy * (size * 0.6)},${y + ux * (size * 0.6)} L${x + uy * (size * 0.6)},${y - ux * (size * 0.6)}Z`;
}
