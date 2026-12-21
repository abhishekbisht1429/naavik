/** The graph laid out in a Poincaré disk (the Disk layout): the hyperbolic plane drawn in a circle. Each tier, however
 * many dots it has, fits on its band round the middle, and the dot in the middle is large while the rest shrink
 * towards the edge, all still in sight.
 *
 * The layout (`diskLayout`) is the same each time for a scene. A dot's tier gives its band: its hyperbolic distance
 * from the middle, the deepest near the edge. The dots hang from a tree, each from a parent in a tier above (the one
 * sharing the most rings with it, then the one with the fewest children so far), each subtree given a slice of its
 * parent's turn by its size. A dot's children are ordered by where their other parents are; one with several parents
 * is drawn towards them within its slice; the dots of a band keep apart. A dot of no tier is a band below its
 * nearest one of a tier. Lines are geodesics (arcs meeting the edge square on); a ring is a sector: the bands its dots
 * are in, across the turns they cover.
 *
 * Reading: a click on a dot selects it and brings it to the middle (a Möbius move, gliding unless the reader asked for
 * less motion); dragging the empty disk moves the middle with the pointer; the wheel and the zoom buttons magnify the
 * disk; "everything in sight" goes back to the first view. A dot's size, and whether its name is written, follow the
 * local scale (1 - |z|²): names are written near the middle and the edge stays quiet. It starts with the dot (or the
 * ring) of the page the reader is at in the middle. */
import { canvasDrawn } from "../../canvas";
import type { GraphScene, SceneDot, SceneLook, SceneRing } from "../scene";
import { alpha, lessMotion, NAME_FONT, overDrawing, paintNeonDot, ringStyle, TOUCH } from "./neon";
import type { DrawingStart, GraphDrawing, GraphRenderer, NameAt, Places } from "./renderer";

/** A point of the disk (its radius is 1). */
export interface Z { x: number; y: number }

/** How near the edge the deepest band lies with the middle at the root, by how many bands there are. */
const EDGE = [0.6, 0.85, 0.93, 0.96, 0.97] as const;
/** A subtree's slice of its parent's turn grows with its size to this power. */
const WEIGHT_POWER = 0.8;
/** How far a dot with several parents is drawn towards them, within its slice. */
const PULL = 0.6;
/** The least hyperbolic distance between the dots of a band (as room allows). */
const SPACING = 0.3;
/** A dot in the middle is this much its size in the scene. */
const GROW = 1.7;
/** A dot's name is written where the local scale is at least this; one the scene names, at least `named`. */
const NAMED_FROM = { any: 0.42, named: 0.2 } as const;
/** How near and far the disk may be magnified. */
const ZOOM = { least: 0.6, most: 12 } as const;
const GLIDE_MS = 600;
/** The disk's margin inside the drawing, in pixels. */
const MARGIN = 12;

const len2 = (z: Z) => z.x * z.x + z.y * z.y;
const negative = (z: Z): Z => ({ x: -z.x, y: -z.y });
const ORIGIN: Z = { x: 0, y: 0 };

/** The Möbius move bringing `a` to the middle: z -> (z - a) / (1 - conj(a) z). The move by -a undoes it. */
export function moved(z: Z, a: Z): Z {
  const nx = z.x - a.x, ny = z.y - a.y;
  const dx = 1 - (a.x * z.x + a.y * z.y), dy = -(a.x * z.y - a.y * z.x);
  const d = dx * dx + dy * dy;
  return { x: (nx * dx + ny * dy) / d, y: (ny * dx - nx * dy) / d };
}

/** The hyperbolic distance between two points of the disk. */
export function distance(a: Z, b: Z): number {
  return 2 * Math.atanh(Math.min(1 - 1e-12, Math.sqrt(len2(moved(a, b)))));
}

function circumcentre(a: Z, b: Z, c: Z): Z | null {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-12) return null;
  const [la, lb, lc] = [len2(a), len2(b), len2(c)];
  return { x: (la * (b.y - c.y) + lb * (c.y - a.y) + lc * (a.y - b.y)) / d, y: (la * (c.x - b.x) + lb * (a.x - c.x) + lc * (b.x - a.x)) / d };
}

/** The hyperbolic middle of some points (Einstein's midpoint, through the Klein model). */
function midpoint(points: Z[]): Z {
  let [sx, sy, sw] = [0, 0, 0];
  for (const p of points) {
    const s = 2 / (1 + len2(p));
    const k = { x: p.x * s, y: p.y * s };
    const g = 1 / Math.sqrt(Math.max(1e-12, 1 - len2(k)));
    [sx, sy, sw] = [sx + g * k.x, sy + g * k.y, sw + g];
  }
  if (sw === 0) return ORIGIN;
  const k = { x: sx / sw, y: sy / sw };
  const s = 1 / (1 + Math.sqrt(Math.max(0, 1 - len2(k))));
  return { x: k.x * s, y: k.y * s };
}

const byName = (p: string, q: string) => (p < q ? -1 : p > q ? 1 : 0);
const TURN = 2 * Math.PI;

/** Where each dot of a scene is in the disk, and its band. */
export interface DiskLayout {
  /** Each dot's point. */
  at: Map<string, Z>;
  /** Each dot's hyperbolic distance from the middle and its turn (radians). */
  polar: Map<string, { rho: number; turn: number }>;
  /** Each band's radius in the disk, the first the nearest the middle. */
  bands: number[];
  /** The hyperbolic distance from one band to the next. */
  step: number;
}

/** Lays a scene out in the disk (see the module's comment); the same each time for a scene. */
export function diskLayout(scene: GraphScene): DiskLayout {
  const ids = scene.dots.map((dot) => dot.id);
  const byId = new Map(scene.dots.map((dot) => [dot.id, dot]));
  const joined = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const line of scene.lines) {
    if (!byId.has(line.source) || !byId.has(line.target) || line.source === line.target) continue;
    joined.get(line.source)!.push(line.target);
    joined.get(line.target)!.push(line.source);
  }
  // Bands: by tier, the first tier shown the first band; a dot of no tier a band below its nearest one of a tier.
  const tiers = scene.dots.flatMap((dot) => (dot.tier === null ? [] : [dot.tier]));
  const least = tiers.length > 0 ? Math.min(...tiers) : 0;
  const level = new Map<string, number>();
  for (const dot of scene.dots) if (dot.tier !== null) level.set(dot.id, dot.tier - least + 1);
  let reached = [...level.keys()].sort(byName);
  while (reached.length > 0) {
    const next: string[] = [];
    for (const id of reached) {
      for (const other of joined.get(id)!) if (!level.has(other)) { level.set(other, level.get(id)! + 1); next.push(other); }
    }
    reached = next.sort(byName);
  }
  for (const id of ids) if (!level.has(id)) level.set(id, 1);

  const parents = new Map<string, string[]>(ids.map((id) => [id, []]));
  const children = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const id of ids) {
    for (const other of joined.get(id)!) {
      if (level.get(other)! < level.get(id)! && !parents.get(id)!.includes(other)) {
        parents.get(id)!.push(other);
        children.get(other)!.push(id);
      }
    }
  }
  const order = [...ids].sort((p, q) => level.get(p)! - level.get(q)! || byName(p, q));
  const shared = (p: SceneDot, q: SceneDot) => {
    let n = 0;
    while (n < p.rings.length && n < q.rings.length && p.rings[n] === q.rings[n]) n += 1;
    return n;
  };
  // The tree: each dot hangs from the parent sharing the most rings with it, then the one with the fewest so far.
  const parentOf = new Map<string, string>();
  const kids = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const id of order) {
    const options = parents.get(id)!;
    if (options.length === 0) continue;
    const dot = byId.get(id)!;
    const best = [...options].sort((p, q) => shared(byId.get(q)!, dot) - shared(byId.get(p)!, dot)
      || kids.get(p)!.length - kids.get(q)!.length || byName(p, q))[0]!;
    parentOf.set(id, best);
    kids.get(best)!.push(id);
  }
  const size = new Map<string, number>();
  for (const id of [...order].reverse()) size.set(id, 1 + kids.get(id)!.reduce((sum, kid) => sum + size.get(kid)!, 0));
  const weight = (id: string) => size.get(id)! ** WEIGHT_POWER;

  // The roots in a chain, each next to the one it shares the most below with (by size alone when there are many).
  const roots = order.filter((id) => !parentOf.has(id));
  const rootOrder: string[] = [];
  if (roots.length > 60) rootOrder.push(...[...roots].sort((p, q) => size.get(q)! - size.get(p)! || byName(p, q)));
  else {
    const below = new Map<string, Set<string>>();
    for (const id of [...order].reverse()) {
      const all = new Set<string>();
      for (const child of children.get(id)!) { all.add(child); for (const each of below.get(child)!) all.add(each); }
      below.set(id, all);
    }
    const left = new Set(roots);
    let last: string | null = null;
    while (left.size > 0) {
      let pick = "";
      let score = -1;
      for (const id of [...left].sort(byName)) {
        let common = 0;
        if (last !== null) for (const each of below.get(id)!) if (below.get(last)!.has(each)) common += 1;
        const value = common * 1e6 + size.get(id)!;
        if (value > score) { score = value; pick = id; }
      }
      rootOrder.push(pick);
      left.delete(pick);
      last = pick;
    }
  }

  const slice = new Map<string, [number, number]>();
  const angle = new Map<string, number>();
  const split = (shared: string[], lo: number, hi: number) => {
    const total = shared.reduce((sum, id) => sum + weight(id), 0);
    let at = lo;
    for (const id of shared) {
      const span = ((hi - lo) * weight(id)) / total;
      slice.set(id, [at, at + span]);
      angle.set(id, at + span / 2);
      at += span;
    }
  };
  // The first root at the top.
  split(rootOrder, -Math.PI / 2, (3 * Math.PI) / 2);
  /** Where a dot's parents placed so far are, as a turn from `from` (-pi..pi); 0 for none. */
  const towards = (id: string, from: number, without: string | null) => {
    const others = parents.get(id)!.filter((p) => p !== without && angle.has(p));
    if (others.length === 0) return 0;
    const sx = others.reduce((sum, p) => sum + Math.cos(angle.get(p)! - from), 0);
    const sy = others.reduce((sum, p) => sum + Math.sin(angle.get(p)! - from), 0);
    return Math.atan2(sy, sx);
  };
  for (const id of order) {
    const own = kids.get(id)!;
    if (own.length === 0) continue;
    const centre = angle.get(id)!;
    const key = new Map(own.map((kid) => [kid, towards(kid, centre, id)]));
    split([...own].sort((p, q) => key.get(p)! - key.get(q)! || byName(p, q)), ...slice.get(id)!);
    for (const kid of own) {
      if (parents.get(kid)!.length < 2) continue;
      const [lo, hi] = slice.get(kid)!;
      const middle = angle.get(kid)!;
      angle.set(kid, middle + PULL * Math.max(lo - middle, Math.min(hi - middle, towards(kid, middle, null))));
    }
  }

  const deepest = Math.max(1, ...level.values());
  const step = (2 * Math.atanh(EDGE[Math.min(deepest, EDGE.length) - 1]!)) / deepest;
  // Each band keeps its dots apart, in their order round it.
  for (let band = 1; band <= deepest; band += 1) {
    const onIt = order.filter((id) => level.get(id) === band).sort((p, q) => angle.get(p)! - angle.get(q)! || byName(p, q));
    const n = onIt.length;
    if (n < 2) continue;
    const gap = Math.min((0.85 * TURN) / n, SPACING / Math.sinh(band * step));
    const turns = onIt.map((id) => angle.get(id)!);
    for (let pass = 0; pass < 200; pass += 1) {
      let pushed = false;
      for (let i = 0; i < n; i += 1) {
        const j = (i + 1) % n;
        const apart = turns[j]! - turns[i]! + (j === 0 ? TURN : 0);
        if (apart < gap - 1e-9) {
          const push = (gap - apart) / 2;
          turns[i] = turns[i]! - push;
          turns[j] = turns[j]! + push;
          pushed = true;
        }
      }
      if (!pushed) break;
    }
    onIt.forEach((id, i) => angle.set(id, turns[i]!));
  }

  const bands = Array.from({ length: deepest }, (_, at) => Math.tanh(((at + 1) * step) / 2));
  const at = new Map<string, Z>();
  const polar = new Map<string, { rho: number; turn: number }>();
  for (const id of order) {
    const r = bands[level.get(id)! - 1]!;
    const turn = angle.get(id)!;
    at.set(id, { x: r * Math.cos(turn), y: r * Math.sin(turn) });
    polar.set(id, { rho: level.get(id)! * step, turn });
  }
  return { at, bands, polar, step };
}

/** The smallest arc of turns holding all of `turns`: [from, to], to >= from. */
function covered(turns: number[]): [number, number] {
  const sorted = turns.map((t) => ((t % TURN) + TURN) % TURN).sort((p, q) => p - q);
  let widest = TURN - sorted.at(-1)! + sorted[0]!;
  let after = 0;
  for (let i = 1; i < sorted.length; i += 1) if (sorted[i]! - sorted[i - 1]! > widest) { widest = sorted[i]! - sorted[i - 1]!; after = i; }
  return [sorted[after]!, after === 0 ? sorted.at(-1)! : sorted[after - 1]! + TURN];
}

/** A ring drawn as a sector of the disk: its bands (hyperbolic distances from the middle) and turns. */
interface Sector {
  ring: SceneRing;
  depth: number;
  members: string[];
  rho: [number, number];
  turn: [number, number];
}

function sectorsOf(scene: GraphScene, layout: DiskLayout): Sector[] {
  const parentOf = new Map(scene.rings.map((ring) => [ring.id, ring.parent]));
  const depthOf = (id: string) => {
    let depth = 0;
    for (let up = parentOf.get(id) ?? null; up; up = parentOf.get(up) ?? null) depth += 1;
    return depth;
  };
  const members = new Map<string, string[]>(scene.rings.map((ring) => [ring.id, []]));
  for (const dot of scene.dots) for (const ring of dot.rings) members.get(ring)?.push(dot.id);
  const depths = new Map(scene.rings.map((ring) => [ring.id, depthOf(ring.id)]));
  const deepest = Math.max(0, ...depths.values());
  const sectors: Sector[] = [];
  for (const ring of scene.rings) {
    const own = members.get(ring.id)!;
    if (own.length === 0) continue;
    // Padded more the further out it is, so a sector holds the sectors inside it.
    const out = deepest - depths.get(ring.id)!;
    const rhos = own.map((id) => layout.polar.get(id)!.rho);
    const pad = (0.22 + 0.1 * out) * layout.step;
    const rho: [number, number] = [Math.max(0.02, Math.min(...rhos) - pad), Math.max(...rhos) + pad];
    const [from, to] = covered(own.map((id) => layout.polar.get(id)!.turn));
    const across = Math.min(0.3, (0.12 + 0.1 * out) / Math.sinh(rho[0] + 0.5 * layout.step));
    // A ring round every dot of the drawing is the whole disk: not drawn as a sector.
    if (own.length === scene.dots.length && to - from + 2 * across >= TURN * 0.95) continue;
    sectors.push({ ring, depth: depths.get(ring.id)!, members: own, rho, turn: [from - across, Math.min(to + across, from - across + TURN)] });
  }
  return sectors.sort((a, b) => a.depth - b.depth);
}

const polarPoint = (rho: number, turn: number): Z => ({ x: Math.tanh(rho / 2) * Math.cos(turn), y: Math.tanh(rho / 2) * Math.sin(turn) });

function mount(element: HTMLElement, _start: DrawingStart = {}): GraphDrawing {
  const position = element.style.position;
  if (getComputedStyle(element).position === "static") element.style.position = "relative";
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "position: absolute; inset: 0; width: 100%; height: 100%; display: block; cursor: grab; touch-action: none";
  element.append(canvas);
  const over = overDrawing(element);
  const context = canvas.getContext("2d")!;

  const listeners = { hover: new Set<(id: string | null) => void>(), select: new Set<(id: string | null, apart: boolean) => void>(),
    open: new Set<(id: string) => void>() };
  const tell = <T extends unknown[]>(set: Set<(...values: T) => void>, ...values: T) => { for (const listener of set) listener(...values); };

  let scene: GraphScene | null = null;
  let look: SceneLook | null = null;
  let layout: DiskLayout = { at: new Map(), polar: new Map(), bands: [], step: 1 };
  let sectors: Sector[] = [];
  let byId = new Map<string, SceneDot>();
  /** The point of the layout in the middle, and the dot or ring it is (null: the root). */
  let focus: Z = ORIGIN;
  let focusedId: string | null = null;
  /** The disk magnified `zoom` times, its middle `pan` pixels from the drawing's. */
  let zoom = 1;
  let pan = { x: 0, y: 0 };
  let hovered: string | null = null;
  let written: NameAt[] = [];
  /** Where each dot was drawn last: its middle and radius on the screen. */
  let drawnAt = new Map<string, { x: number; y: number; r: number }>();
  let frame = 0;
  let gliding = 0;
  let disposed = false;
  let first = true;

  const size = () => ({ width: canvas.clientWidth, height: canvas.clientHeight });
  const disk = () => {
    const { width, height } = size();
    return { x: width / 2 + pan.x, y: height / 2 + pan.y, r: Math.max(10, (Math.min(width, height) / 2 - MARGIN) * zoom) };
  };
  const screen = (w: Z) => { const d = disk(); return { x: d.x + d.r * w.x, y: d.y + d.r * w.y }; };
  /** The point of the view (the layout moved to the focus) under a screen point. */
  const viewed = (x: number, y: number): Z => { const d = disk(); return { x: (x - d.x) / d.r, y: (y - d.y) / d.r }; };
  const shownAt = (z: Z) => moved(z, focus);

  function schedule(): void {
    if (frame === 0 && !disposed) frame = requestAnimationFrame(() => { frame = 0; paint(); });
  }

  /** The point of the layout `id` is at: a dot's, or the middle of a ring's dots. */
  function pointOf(id: string): Z | null {
    const dot = layout.at.get(id);
    if (dot) return dot;
    const sector = sectors.find((each) => each.ring.id === id);
    return sector ? midpoint(sector.members.map((member) => layout.at.get(member)!)) : null;
  }

  /** Brings `target` to the middle: gliding along the geodesic, unless the reader asked for less motion. */
  function goTo(target: Z, instantly = false): void {
    const from = focus;
    const there = moved(target, from);
    const reach = Math.sqrt(len2(there));
    const run = ++gliding;
    if (instantly || lessMotion() || reach < 1e-9) { focus = target; schedule(); return; }
    const hyperbolic = Math.atanh(Math.min(1 - 1e-9, reach));
    const began = performance.now();
    const step = (now: number) => {
      if (run !== gliding || disposed) return;
      const t = Math.min(1, (now - began) / GLIDE_MS);
      const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      const along = Math.tanh(eased * hyperbolic) / reach;
      focus = moved({ x: there.x * along, y: there.y * along }, negative(from));
      paint();
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function dotAt(x: number, y: number): string | null {
    let found: string | null = null;
    let nearest = Infinity;
    for (const [id, at] of drawnAt) {
      const apart = Math.hypot(at.x - x, at.y - y);
      if (apart <= at.r + TOUCH && apart < nearest) { found = id; nearest = apart; }
    }
    return found;
  }

  /** The innermost ring whose sector holds the screen point. */
  function ringAt(x: number, y: number): SceneRing | null {
    const w = viewed(x, y);
    if (len2(w) >= 1) return null;
    const z = moved(w, negative(focus));
    const rho = 2 * Math.atanh(Math.min(1 - 1e-12, Math.sqrt(len2(z))));
    const turn = Math.atan2(z.y, z.x);
    let found: Sector | null = null;
    for (const sector of sectors) {
      const into = ((turn - sector.turn[0]) % TURN + TURN) % TURN;
      if (rho >= sector.rho[0] && rho <= sector.rho[1] && into <= sector.turn[1] - sector.turn[0]) found = sector;
    }
    return found?.ring ?? null;
  }

  const pointer = (event: MouseEvent) => {
    const box = canvas.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top] as const;
  };

  let held: { x: number; y: number; moved: boolean } | null = null;
  let draggedJustNow = false;

  function onDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    const [x, y] = pointer(event);
    if (dotAt(x, y) !== null) return;
    held = { x, y, moved: false };
    canvas.setPointerCapture?.(event.pointerId);
  }

  function onMove(event: PointerEvent): void {
    const [x, y] = pointer(event);
    if (held) {
      if (!held.moved && Math.hypot(x - held.x, y - held.y) < 3) return;
      if (!held.moved) { held.moved = true; ++gliding; over.say(null); canvas.style.cursor = "grabbing"; }
      // The point under the pointer before is moved to the point under it now (both kept inside the disk).
      const inside = (w: Z) => { const r = Math.sqrt(len2(w)); return r < 0.97 ? w : { x: (w.x / r) * 0.97, y: (w.y / r) * 0.97 }; };
      const [was, now] = [inside(viewed(held.x, held.y)), inside(viewed(x, y))];
      focus = moved(moved(negative(now), negative(was)), negative(focus));
      focusedId = null;
      held = { x, y, moved: true };
      schedule();
      return;
    }
    const dot = dotAt(x, y);
    if (dot !== hovered) { hovered = dot; tell(listeners.hover, dot); }
    const ring = dot ? null : ringAt(x, y);
    canvas.style.cursor = dot ? "pointer" : "grab";
    over.say(dot ? byId.get(dot)!.says : ring && ring.name !== "" ? [ring.name] : null, x, y);
    schedule();
  }

  function onUp(): void {
    if (held?.moved) draggedJustNow = true;
    held = null;
    canvas.style.cursor = "grab";
  }

  function onLeave(): void {
    if (held) return;
    if (hovered) tell(listeners.hover, null);
    hovered = null;
    over.say(null);
    schedule();
  }

  function onClick(event: MouseEvent): void {
    if (draggedJustNow) { draggedJustNow = false; return; }
    const [x, y] = pointer(event);
    const dot = dotAt(x, y);
    tell(listeners.select, dot, event.metaKey || event.ctrlKey);
    if (dot) { focusedId = dot; goTo(layout.at.get(dot)!); }
  }

  function onDoubleClick(event: MouseEvent): void {
    const [x, y] = pointer(event);
    const dot = dotAt(x, y);
    if (dot) tell(listeners.open, dot);
  }

  /** Magnifies the disk `factor` times about the screen point (x, y). */
  function magnify(factor: number, x: number, y: number): void {
    const next = Math.max(ZOOM.least, Math.min(ZOOM.most, zoom * factor));
    const d = disk();
    const scale = next / zoom;
    const { width, height } = size();
    pan = { x: x - (x - d.x) * scale - width / 2, y: y - (y - d.y) * scale - height / 2 };
    zoom = next;
    schedule();
  }

  function onWheel(event: WheelEvent): void {
    event.preventDefault();
    const [x, y] = pointer(event);
    magnify(Math.exp(-event.deltaY * 0.0015), x, y);
  }

  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointercancel", onUp);
  canvas.addEventListener("pointerleave", onLeave);
  canvas.addEventListener("click", onClick);
  canvas.addEventListener("dblclick", onDoubleClick);
  canvas.addEventListener("wheel", onWheel, { passive: false });

  // -- drawing -------------------------------------------------------------------------------

  /** From the current point `a`, along the circle through a, m and b, to b (a straight line when they are in one). */
  function arcThrough(a: Z, m: Z, b: Z): void {
    const centre = circumcentre(a, m, b);
    const d = disk();
    if (centre === null || Math.hypot(a.x - centre.x, a.y - centre.y) * d.r > 1e5) { const end = screen(b); context.lineTo(end.x, end.y); return; }
    const turnOf = (z: Z) => Math.atan2(z.y - centre.y, z.x - centre.x);
    const [from, mid, to] = [turnOf(a), turnOf(m), turnOf(b)];
    const ahead = (t: number) => (((t - from) % TURN) + TURN) % TURN;
    context.arc(d.x + d.r * centre.x, d.y + d.r * centre.y, d.r * Math.hypot(a.x - centre.x, a.y - centre.y), from, to, ahead(mid) > ahead(to));
  }

  /** From the current point `u`, along the geodesic to v. */
  function geodesicTo(u: Z, v: Z): void {
    const far = len2(u) > len2(v) ? u : v;
    const centre = Math.abs(u.x * v.y - u.y * v.x) < 1e-9 || len2(far) < 1e-9 ? null
      : circumcentre(u, v, { x: far.x / len2(far), y: far.y / len2(far) });
    const d = disk();
    if (centre === null || Math.hypot(u.x - centre.x, u.y - centre.y) * d.r > 1e5) { const end = screen(v); context.lineTo(end.x, end.y); return; }
    const from = Math.atan2(u.y - centre.y, u.x - centre.x);
    let turn = Math.atan2(v.y - centre.y, v.x - centre.x) - from;
    while (turn > Math.PI) turn -= TURN;
    while (turn < -Math.PI) turn += TURN;
    context.arc(d.x + d.r * centre.x, d.y + d.r * centre.y, d.r * Math.hypot(u.x - centre.x, u.y - centre.y), from, from + turn, turn < 0);
  }

  function paint(): void {
    const { width, height } = size();
    const ratio = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.fillStyle = look?.background ?? "#05060b";
    context.fillRect(0, 0, width, height);
    written = [];
    drawnAt = new Map();
    if (!look || !scene) return;
    const d = disk();
    context.beginPath();
    context.arc(d.x, d.y, d.r, 0, TURN);
    context.fillStyle = alpha(look.surface, 0.35);
    context.fill();
    context.strokeStyle = alpha(look.line, 0.35);
    context.lineWidth = 1.5;
    context.stroke();

    const where = new Map([...layout.at].map(([id, z]) => [id, shownAt(z)]));
    const scale = (id: string) => 1 - len2(where.get(id)!);

    // The bands: circles round the root, moved with the middle (a circle stays a circle).
    context.save();
    context.setLineDash([2, 5]);
    context.strokeStyle = alpha(look.line, 0.16);
    context.lineWidth = 1;
    for (const r of layout.bands) {
      const points = [0, TURN / 3, (2 * TURN) / 3].map((t) => shownAt({ x: r * Math.cos(t), y: r * Math.sin(t) }));
      const centre = circumcentre(points[0]!, points[1]!, points[2]!);
      if (centre === null) continue;
      context.beginPath();
      context.arc(d.x + d.r * centre.x, d.y + d.r * centre.y, d.r * Math.hypot(points[0]!.x - centre.x, points[0]!.y - centre.y), 0, TURN);
      context.stroke();
    }
    context.restore();

    // The rings, as sectors, the outermost first.
    const ringNames: { ring: SceneRing; x: number; y: number; edge: number; depth: number }[] = [];
    for (const sector of sectors) {
      const [rho0, rho1] = sector.rho;
      const [t0, t1] = sector.turn;
      const point = (rho: number, t: number) => shownAt(polarPoint(rho, t));
      const [a, b, c, e] = [point(rho0, t0), point(rho0, t1), point(rho1, t1), point(rho1, t0)];
      const across = d.r * Math.max(Math.hypot(a.x - c.x, a.y - c.y), Math.hypot(b.x - e.x, b.y - e.y));
      if (across < 6) continue;
      const style = ringStyle(sector.depth);
      const here = sector.ring.mark === "here";
      context.save();
      context.shadowColor = sector.ring.colour;
      context.shadowBlur = Math.min(here ? style.glow * 2 : style.glow, across / 6);
      context.strokeStyle = alpha(sector.ring.colour, (here ? 1 : style.outline) * Math.min(1, across / 40));
      context.fillStyle = alpha(sector.ring.colour, 0.035);
      context.lineWidth = Math.min(style.line + (here ? 2 : 0), Math.max(0.6, across / 40));
      context.beginPath();
      const start = screen(a);
      context.moveTo(start.x, start.y);
      arcThrough(a, point(rho0, (t0 + t1) / 2), b);
      geodesicTo(b, c);
      arcThrough(c, point(rho1, (t0 + t1) / 2), e);
      geodesicTo(e, a);
      context.closePath();
      context.fill();
      context.stroke();
      context.restore();
      const label = screen(point(rho0 + 0.3 * layout.step, (t0 + t1) / 2));
      ringNames.push({ ring: sector.ring, x: label.x, y: label.y + 4, edge: d.r * Math.hypot(a.x - b.x, a.y - b.y), depth: sector.depth });
    }

    // The lines, as geodesics: fainter away from the middle.
    for (const line of scene.lines) {
      const [u, v] = [where.get(line.source), where.get(line.target)];
      if (!u || !v) continue;
      const near = Math.sqrt(Math.max(0, (1 - len2(u)) * (1 - len2(v))));
      const lit = hovered !== null && (line.source === hovered || line.target === hovered);
      context.strokeStyle = alpha(look.line, line.dimmed ? 0.06 : lit ? 0.9 : 0.05 + 0.45 * near);
      context.lineWidth = 1;
      context.setLineDash(line.dashed ? [3, 3] : []);
      context.beginPath();
      const start = screen(u);
      context.moveTo(start.x, start.y);
      geodesicTo(u, v);
      context.stroke();
    }
    context.setLineDash([]);

    // The dots, the nearest the middle last (on top), sized by the local scale.
    const grown = Math.sqrt(zoom);
    for (const dot of [...scene.dots].sort((p, q) => scale(p.id) - scale(q.id))) {
      const at = screen(where.get(dot.id)!);
      const r = Math.max(1.2, (dot.size / 2) * scale(dot.id) * GROW * grown);
      paintNeonDot(context, at.x, at.y, r, dot, dot.id === hovered, look, true);
      drawnAt.set(dot.id, { ...at, r });
    }
    const here = scene.dots.find((dot) => dot.mark === "here");
    over.pulseAt(here ? { ...drawnAt.get(here.id)!, colour: here.colour } : null);

    paintNames(ringNames, scale);
  }

  /** The rings' names (the largest first), then the dots' (the nearest the middle first), each only where it is free;
   * the rings' kept off the dots. */
  function paintNames(ringNames: { ring: SceneRing; x: number; y: number; edge: number; depth: number }[],
    scale: (id: string) => number): void {
    if (!look || !scene) return;
    const boxes: { left: number; right: number; top: number; bottom: number }[] = [];
    const free = (box: { left: number; right: number; top: number; bottom: number }) =>
      !boxes.some((o) => box.left < o.right && o.left < box.right && box.top < o.bottom && o.top < box.bottom);
    for (const at of drawnAt.values()) if (at.r >= 3) boxes.push({ left: at.x - at.r - 3, right: at.x + at.r + 3, top: at.y - at.r - 3, bottom: at.y + at.r + 3 });
    const dotBoxes = boxes.length;
    for (const name of [...ringNames].sort((p, q) => q.edge - p.edge)) {
      if (name.ring.name === "") continue;
      const style = ringStyle(name.depth);
      context.font = style.font;
      const width = context.measureText(name.ring.name).width;
      if (name.edge < width * 0.9) continue;
      const box = { left: name.x - width / 2 - 2, right: name.x + width / 2 + 2, top: name.y - style.size, bottom: name.y + 3 };
      if (!free(box)) continue;
      boxes.push(box);
      context.fillStyle = alpha(name.ring.colour, style.name);
      context.textAlign = "center";
      context.fillText(name.ring.name, name.x, name.y);
      context.textAlign = "start";
      written.push({ text: name.ring.name, of: "ring", id: name.ring.id, curved: false, ...box });
    }
    boxes.splice(0, dotBoxes);
    context.font = NAME_FONT;
    const ordered = [...scene.dots].sort((p, q) => Number(q.id === hovered) - Number(p.id === hovered) || Number(q.lit) - Number(p.lit)
      || scale(q.id) - scale(p.id));
    for (const dot of ordered) {
      const local = scale(dot.id);
      const asked = dot.id === hovered || dot.lit || local >= (dot.named ? NAMED_FROM.named : NAMED_FROM.any);
      if (!asked || dot.name === "") continue;
      const at = drawnAt.get(dot.id)!;
      const width = context.measureText(dot.name).width;
      const box = { left: at.x + at.r + 4, right: at.x + at.r + 4 + width, top: at.y - 8, bottom: at.y + 6 };
      if (dot.id !== hovered && !free(box)) continue;
      boxes.push(box);
      const opacity = dot.id === hovered || dot.lit ? 1 : Math.min(1, 0.35 + (local - NAMED_FROM.named) * 2);
      context.fillStyle = alpha(look.text, dot.dimmed ? opacity * 0.4 : opacity);
      context.fillText(dot.name, box.left, at.y + 4);
      written.push({ text: dot.name, of: "dot", id: dot.id, curved: false, ...box });
    }
  }

  return {
    draw(next) {
      scene = next;
      look = next.look;
      over.setLook(look);
      byId = new Map(next.dots.map((dot) => [dot.id, dot]));
      layout = diskLayout(next);
      sectors = sectorsOf(next, layout);
      if (first) {
        // At first, the dot or the ring of the page the reader is at in the middle.
        first = false;
        const here = next.dots.find((dot) => dot.mark === "here")?.id ?? next.rings.find((ring) => ring.mark === "here")?.id ?? null;
        focusedId = here;
        focus = (here && pointOf(here)) || ORIGIN;
      } else if (focusedId !== null) focus = pointOf(focusedId) ?? focus;
      if (hovered !== null && !byId.has(hovered)) hovered = null;
      schedule();
    },
    view: {
      zoomBy: (factor) => { const { width, height } = size(); magnify(factor, width / 2, height / 2); },
      focus: (id, _near, keepZoom) => {
        const target = pointOf(id);
        if (!target) return;
        focusedId = id;
        if (!keepZoom) { zoom = 1; pan = { x: 0, y: 0 }; }
        goTo(target);
      },
      reset: () => { zoom = 1; pan = { x: 0, y: 0 }; focusedId = null; goTo(ORIGIN); },
      setForces: () => schedule(),
      relayout: () => {
        if (!scene) return;
        layout = diskLayout(scene);
        sectors = sectorsOf(scene, layout);
        focus = focusedId === null ? ORIGIN : pointOf(focusedId) ?? ORIGIN;
        schedule();
      },
    },
    whereIs(id) {
      const z = layout.at.get(id);
      if (!z) return null;
      const at = screen(shownAt(z));
      return { left: at.x, top: at.y };
    },
    whereIsRing(id) {
      const sector = sectors.find((each) => each.ring.id === id);
      if (!sector) return null;
      const middle = screen(shownAt(midpoint(sector.members.map((member) => layout.at.get(member)!))));
      const corners = [sector.rho[0], sector.rho[1]].flatMap((rho) => sector.turn.map((t) => screen(shownAt(polarPoint(rho, t)))));
      return { left: middle.x, top: middle.y, radius: Math.max(...corners.map((corner) => Math.hypot(corner.x - middle.x, corner.y - middle.y))) };
    },
    places: (): Places => new Map([...layout.at].map(([id, z]) => [id, { x: z.x, y: z.y }])),
    namesWritten: () => written,
    onHover: (listener) => { listeners.hover.add(listener); return () => { listeners.hover.delete(listener); }; },
    onSelect: (listener) => { listeners.select.add(listener); return () => { listeners.select.delete(listener); }; },
    onOpen: (listener) => { listeners.open.add(listener); return () => { listeners.open.delete(listener); }; },
    resize: () => schedule(),
    dispose() {
      disposed = true;
      if (frame !== 0) cancelAnimationFrame(frame);
      canvas.remove();
      over.remove();
      element.style.position = position;
    },
  };
}

export const poincareDisk: GraphRenderer = { name: "poincare-disk", available: canvasDrawn, mount };
