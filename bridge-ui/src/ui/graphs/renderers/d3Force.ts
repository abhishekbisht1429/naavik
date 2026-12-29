/** The graph renderer, on d3: a scene's dots settle under d3-force (lines
 * as springs, dots pushing each other apart and colliding, every dot
 * pulling the rest in proportion to its lines like gravity, rings pulling
 * their dots together and pushing each other and outsiders apart, tiers
 * holding dots on their circles) and are drawn on a canvas: each dot a glowing
 * neon ring (a small dot at its middle when the scene gives one), faint
 * lines with arrows from rim to rim, rings round groups (the smallest
 * circle round their dots, `d3-hierarchy`; with tiers, round the middle of
 * what they hold) with their names along an arc. The
 * reader pans from anywhere and zooms at the pointer (d3-zoom), drags a dot
 * (its neighbours follow) or a ring by its outline (its group moves); a
 * hovered dot glows, says its name and lights its lines, and nothing dims.
 * Until the reader moves the view, it follows the dots as they first
 * settle. Every dot keeps room round itself (its radius and the forces'
 * space). A ring holding both dots of its own and rings keeps its own dots
 * in a lane round its inner rings. With tiers, where each tiered dot goes is
 * worked out once for a scene, not left to the forces: each ring's (and the
 * graph's) dots and inner rings by tier, innermost ring first, on circles
 * round the ring's middle (its first tier in the middle, the hierarchy's
 * branches going out round it), so no ring overlaps another; the forces
 * bring the dots there and hold them. Inner rings are drawn
 * thinner, their names smaller, and a ring's name only along its arc. The
 * pulls holding a dot to its ring and band keep holding as the layout
 * cools, as the pushes do. The only file that knows d3. A dot keeps its
 * place across scenes, and one graph settles the same way each time
 * (nothing is left to chance), or stays where it was in a drawing before. */

import { drag } from "d3-drag";
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationLinkDatum,
  type SimulationNodeDatum } from "d3-force";
import { packEnclose } from "d3-hierarchy";
import { select } from "d3-selection";
import { zoom, zoomIdentity, type ZoomTransform } from "d3-zoom";

import { canvasDrawn } from "../../canvas";
import { LINE_DASHES } from "../look";
import { apartFrom, type Point, routeRound } from "./routes";
import { DEFAULT_FORCES, type Forces, type GraphScene, type SceneDot, type SceneLine, type SceneLook, type SceneRing } from "../scene";
import { type Box, type NameAsked, placeNames } from "../names";
import { alpha, lessMotion, NAME_FONT, overDrawing, paintNeonDot, paintRingGlow, paintTagGlow, RING_STYLES, TOUCH } from "./neon";
import { radialOrder, spreadRound } from "./hierarchy";
import type { DrawingStart, GlowAt, GraphDrawing, GraphRenderer, NameAt } from "./renderer";

interface Dot extends SimulationNodeDatum {
  id: string;
  scene: SceneDot;
  /** Its radius in the layout's pixels. */
  r: number;
  /** Its lines drawn: how hard it pulls the others. */
  lines: number;
  /** Put in another ring or tier by the newest scene. */
  moved: boolean;
}

interface Line extends SimulationLinkDatum<Dot> {
  source: Dot;
  target: Dot;
  scene: SceneLine;
  /** The way it was last drawn, middle to middle on the screen, bent round the rings holding neither end; and its
   * ends then (`drawnFrom`), so a painting with nothing moved (a hover) does not work it out again. */
  drawn?: Point[];
  drawnFrom?: readonly [number, number, number, number];
}

/** The lane round a ring's inner rings that its own dots keep to: its middle, its edges' distances from it, and
 * the room one of its dots takes across. */
interface Lane {
  x: number;
  y: number;
  inner: number;
  outer: number;
  slot: number;
}

interface Ring {
  scene: SceneRing;
  depth: number;
  /** When it holds both dots of its own and rings, without tiers: the lane its own dots keep to; else null. */
  lane: Lane | null;
  /** Every dot inside it, its inner rings' too. */
  dots: Dot[];
  /** Its own dots (in no ring inside it) and the rings just inside it. */
  own: Dot[];
  inner: Ring[];
  x: number;
  y: number;
  r: number;
}

/** A place in the layout. */
interface Spot {
  x: number;
  y: number;
}

/** A scope laid out by tier (`arrangeTiers`): where each tiered dot goes and where each ring's middle goes, from the
 * middle of the scope's own ring, and that ring's radius. */
interface Laid {
  places: Map<Dot, Spot>;
  middles: Map<Ring, Spot>;
  r: number;
}

/** Room between a ring and what it holds, by depth (outermost first), and between two rings. */
const RING_MARGIN = [22, 20, 16] as const;
const RINGS_APART = 14;
/** Between a ring's inner rings and the lane round them. */
const LANE_GAP = 10;
/** How a tiered dot is brought to its place: it glides there, as a critically damped spring of `rate` (per step, at the
 * default pull to its tier; in proportion to it otherwise) would take it: from rest, quickening, then slowing as it
 * comes in, never past it (about 0.7 s to come most of the way, wherever it was let go or the tiers switched on; a
 * fixed share of the way each step made it jump back). Its own speed in the layout is dropped each step, at every
 * heat until the layout rests: one motion, which lines and pushes never bend (let go to a softer pull keeping that
 * speed, they swung it out and back, a second motion a second after the first). But while the reader holds a dot or
 * a ring, pulled there (`pull` of the way, times the strength and the heat, at least `hold` heat) keeping its speed:
 * what the held one pushes gives way (rings kept apart, dots not on one another) and comes back when it is let go. */
const PLACING = { rate: 0.09, pull: 0.4, hold: 0.3 } as const;
/** How far clear of a ring's edge a line bent round it goes, in screen pixels. */
const ROUTE_MARGIN = 4;
/** With tiers (`circlesOf`): how much of a turn a circle's pieces may take together (`fill`); how many close circles a
 * crowded tier may take (`tried`), each one past the first counted as `extraCircle` more of the scope's radius (one
 * circle reads far more plainly than staggered ones, so a tier takes another only to save a good deal of room), and
 * the room between them past the thickest piece (`step`); and between one tier's circle and the next, in a ring and
 * among the dots in no ring. */
const CIRCLES = { fill: 0.85, tried: 6, extraCircle: 0.25, step: 10, gap: { ring: 14, graph: 60 } } as const;
const TURN = 2 * Math.PI;
/** The least heat the pulls holding a dot to its ring and its band act with: they keep holding as the layout cools. */
const HOLD = 0.05;
/** How the layout ends. Below `from` heat every dot's movement slows together, the friction rising from the layout's
 * own (`FRICTION`) until none is left at the heat it stops at (d3's least, about 0.6 s on), so the dots come to rest
 * rather than halt while the holds above still pull them; it ends sooner once no dot moves `rest` or more a step.
 * Not while a dot is held: the heat is kept up then. */
const ENDING = { from: 0.0025, rest: 0.05 } as const;
const FRICTION = 0.35;
/** How far from its ring's middle a dot may be before that hold acts on it, per square root of the ring's dots, in
 * the room one takes across: a ring stays roomy, but its dots are not pulled out of it, leaving it large and empty. */
const ROOMY = 1.3;

/** How near `focus` may go (how many times the layout's size), and how far. */
const FOCUS_ZOOM = { nearest: 1.6, furthest: 0.55 } as const;
const GLIDE_MS = 450;
/** The longest the dots are settled for before they are shown (the page stands still meanwhile): a graph taking
 * longer settles on in sight. */
const SETTLE_MS = 800;


/** A number from 0 to 1 for `text`, always the same one. */
function chance(text: string): number {
  let hash = 2166136261;
  for (let at = 0; at < text.length; at += 1) hash = Math.imul(hash ^ text.charCodeAt(at), 16777619);
  return ((hash ^ (hash >>> 15)) >>> 0) / 2 ** 32;
}

function ringMargin(depth: number): number {
  return RING_MARGIN[Math.min(depth, RING_MARGIN.length - 1)]!;
}

function mount(element: HTMLElement, start: DrawingStart = {}): GraphDrawing {
  const position = element.style.position;
  if (getComputedStyle(element).position === "static") element.style.position = "relative";
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "position: absolute; inset: 0; width: 100%; height: 100%; display: block; cursor: grab; touch-action: none";
  element.append(canvas);
  // The words said beside the pointer, and the light going out from the dot of the page the reader is at.
  const over = overDrawing(element);
  const context = canvas.getContext("2d")!;

  const listeners = { hover: new Set<(id: string | null) => void>(), select: new Set<(id: string | null, apart: boolean) => void>(),
    open: new Set<(id: string) => void>() };
  const tell = <T extends unknown[]>(set: Set<(...values: T) => void>, ...values: T) => { for (const listener of set) listener(...values); };

  let look: SceneLook | null = null;
  let forces: Forces | null = null;
  /** The room each dot keeps round itself, past its radius (the forces' space). */
  let space = DEFAULT_FORCES.space;
  const roomOf = (dot: Dot) => dot.r + space;
  let dots: Dot[] = [];
  let byId = new Map<string, Dot>();
  let lines: Line[] = [];
  let rings: Ring[] = [];
  let ringById = new Map<string, Ring>();
  /** The rings beside those a dot is in (by the rings it is in, innermost last), in `rings`' order, as found. */
  let besideOf = new Map<string, Ring[]>();
  let shape = "";
  let view: ZoomTransform = zoomIdentity;
  let hovered: Dot | null = null;
  let hoveredLine: Line | null = null;
  /** The rings as the last painting had them on the screen (the lines were bent round these). */
  let circlesDrawn: { id: string; x: number; y: number; r: number }[] = [];
  /** What the last frame wrote: every name, and where. */
  let written: NameAt[] = [];
  /** This frame's glows round dots in lit tags. */
  let glows: GlowAt[] = [];
  /** This frame's ring names written along their arcs (the room they take). */
  let arcNames: Box[] = [];
  /** The view follows the dots until the reader (or a control) moves it: all of them, or what it was put on (`focus`). */
  let following = true;
  /** The reader holds a dot or a ring (dragging it). */
  let holding = false;
  /** With tiers, each tiered dot's speed gliding to its place (`tierForce`): none at first, and none again when the
   * reader takes hold of a dot or a ring, so all set off from rest when it is let go. */
  let homing = new WeakMap<Dot, { x: number; y: number }>();
  let followed: { id: string; near: string[] } | null = null;
  let frame = 0;
  /** The glide the view is in (its frame); 0: none. */
  let gliding = 0;
  /** The view was put somewhere before: it glides from there. */
  let lookedAt = false;
  let disposed = false;

  const size = () => ({ width: canvas.clientWidth, height: canvas.clientHeight });
  /** Whether anything of a box (`left` to `right`, `top` to `bottom` on the screen) is on a drawing `width` by
   * `height`: what is wholly off it is not drawn, so a big graph zoomed in draws only the part seen. */
  const onDrawing = (left: number, right: number, top: number, bottom: number, { width, height }: { width: number; height: number }) =>
    right >= 0 && left <= width && bottom >= 0 && top <= height;
  /** How far past a dot's edge its drawing reaches: its glow, a lit tag's glow round it. */
  const DOT_REACH = 40;
  /** How far past a ring's outline its drawing reaches: its light (the most a ring's is, marked) and its name. */
  const RING_REACH = 60;
  /** How far beside its dot a dot's name may reach. */
  const NAME_REACH = 600;

  // -- rings ---------------------------------------------------------------------------------

  /** Each ring the smallest circle round its own dots, the rings inside it and its lane, plus its margin:
   * innermost first. With tiers, a ring laid out by tier is instead round the middle of its hierarchy (where
   * `arrangeTiers` put it, moved as far as its dots are on the whole from their places), so its first tier stays in
   * its middle and its circles round it. */
  function enclose(): void {
    const laid = (forces?.pullToTier ?? 0) > 0 ? tierLayout() : null;
    for (const ring of [...rings].sort((a, b) => b.depth - a.depth)) {
      ring.lane = laneOf(ring);
      if (laid && onHierarchy(ring, laid)) continue;
      const circles = [...ring.own.map((dot) => ({ x: dot.x ?? 0, y: dot.y ?? 0, r: roomOf(dot) })),
        ...ring.inner.map((each) => ({ x: each.x, y: each.y, r: each.r })),
        ...(ring.lane ? [{ x: ring.lane.x, y: ring.lane.y, r: ring.lane.outer }] : [])];
      const round = packEnclose(circles);
      ring.x = round?.x ?? 0;
      ring.y = round?.y ?? 0;
      ring.r = (round?.r ?? 0) + ringMargin(ring.depth);
    }
  }

  /** Centres `ring` on the middle `laid` gives it, moved by how far its placed dots are from their places on the
   * whole, with a radius reaching round its own dots and its inner rings (already enclosed), its margin added; false
   * (and nothing changed) when `laid` has no middle for it or none of its dots has a place. */
  function onHierarchy(ring: Ring, laid: Laid): boolean {
    const middle = laid.middles.get(ring);
    const placed = ring.dots.filter((dot) => laid.places.has(dot));
    if (!middle || placed.length === 0) return false;
    const off = placed.reduce((sum, dot) => {
      const at = laid.places.get(dot)!;
      return { x: sum.x + ((dot.x ?? 0) - at.x) / placed.length, y: sum.y + ((dot.y ?? 0) - at.y) / placed.length };
    }, { x: 0, y: 0 });
    const x = middle.x + off.x;
    const y = middle.y + off.y;
    ring.x = x;
    ring.y = y;
    ring.r = Math.max(0, ...ring.own.map((dot) => Math.hypot((dot.x ?? 0) - x, (dot.y ?? 0) - y) + roomOf(dot)),
      ...ring.inner.map((each) => Math.hypot(each.x - x, each.y - y) + each.r)) + ringMargin(ring.depth);
    return true;
  }

  /** The lane round `ring`'s inner rings (already enclosed) that its own dots keep to, as many rows wide as they
   * need to go round once; null when it has no inner rings or no dots of its own. */
  function laneOf(ring: Ring): Lane | null {
    if (ring.inner.length === 0 || ring.own.length === 0 || byTier(ring)) return null;
    const round = packEnclose(ring.inner.map((each) => ({ x: each.x, y: each.y, r: each.r })))!;
    const slot = (2 * ring.own.reduce((sum, dot) => sum + roomOf(dot), 0)) / ring.own.length;
    const inner = round.r + LANE_GAP;
    const perRow = Math.max(1, Math.floor((2 * Math.PI * (inner + slot / 2)) / slot));
    return { x: round.x, y: round.y, inner, outer: inner + Math.ceil(ring.own.length / perRow) * slot, slot };
  }

  /** Holds each dot to its rings: its own ring's middle (or lane) firmly, the rings round that one lightly; pushes
   * rings of one parent apart and dots out of rings they are not in, as hard when cool as when hot (as dots
   * collide), so a group ends in its ring and nothing else does. With tiers, a tiered dot's place holds it, not its
   * own ring (the tier force). */
  function ringForce(strength: number) {
    return (heat: number) => {
      if (rings.length === 0 || strength === 0) return;
      enclose();
      const hold = Math.max(heat, HOLD);
      const middles = new Map(rings.map((ring) => {
        const x = ring.dots.reduce((sum, dot) => sum + (dot.x ?? 0), 0) / ring.dots.length;
        const y = ring.dots.reduce((sum, dot) => sum + (dot.y ?? 0), 0) / ring.dots.length;
        const slot = (2 * ring.dots.reduce((sum, dot) => sum + roomOf(dot), 0)) / ring.dots.length;
        return [ring, { x, y, roomy: ROOMY * slot * Math.sqrt(ring.dots.length) }];
      }));
      for (const dot of dots) {
        dot.scene.rings.forEach((id, at) => {
          const ring = ringById.get(id)!;
          const own = at === dot.scene.rings.length - 1;
          if (own && ring.lane) {
            keepInLane(dot, ring.lane, strength, hold);
            return;
          }
          const middle = middles.get(ring)!;
          const dx = middle.x - dot.x!;
          const dy = middle.y - dot.y!;
          // Its own ring pulls it in as the heat lets it, and past the ring's roomy radius keeps pulling when cool.
          const apart = Math.hypot(dx, dy) || 1;
          const pull = own ? strength * 0.25 * (heat + (apart > middle.roomy ? HOLD * (apart - middle.roomy) / apart : 0))
            : strength * heat * 0.08;
          if (own && dot.scene.tier !== null && (forces?.pullToTier ?? 0) > 0) return;
          dot.vx! += dx * pull;
          dot.vy! += dy * pull;
        });
      }
      for (let one = 0; one < rings.length; one += 1) {
        for (let other = one + 1; other < rings.length; other += 1) {
          const a = rings[one]!;
          const b = rings[other]!;
          if (a.scene.parent !== b.scene.parent) continue;
          const dx = b.x - a.x || 0.01;
          const dy = b.y - a.y;
          const apart = Math.hypot(dx, dy);
          const overlap = a.r + b.r + RINGS_APART - apart;
          if (overlap <= 0) continue;
          // The ring with more dots moves less.
          const push = (overlap / apart) * strength * 0.3 / (a.dots.length + b.dots.length);
          for (const dot of a.dots) { dot.vx! -= dx * push * b.dots.length; dot.vy! -= dy * push * b.dots.length; }
          for (const dot of b.dots) { dot.vx! += dx * push * a.dots.length; dot.vy! += dy * push * a.dots.length; }
        }
      }
      for (const dot of dots) {
        for (const ring of besideRings(dot)) {
          const dx = dot.x! - ring.x || 0.01;
          const dy = dot.y! - ring.y;
          const apart = Math.hypot(dx, dy);
          const inside = ring.r + roomOf(dot) - apart;
          if (inside <= 0) continue;
          const push = (inside / apart) * strength * 0.5;
          dot.vx! += dx * push;
          dot.vy! += dy * push;
        }
      }
    };
  }

  /** The rings a dot is kept out of: only those beside the rings it is in (one inside a ring it is in, or an outermost
   * one), not in any it is in; found once for every dot in the same rings (each tick asked of every dot). */
  function besideRings(dot: Dot): Ring[] {
    const key = dot.scene.rings.join("\u0000");
    let found = besideOf.get(key);
    if (!found) {
      const within = new Set(dot.scene.rings);
      found = rings.filter((ring) => !within.has(ring.scene.id) && (ring.scene.parent === null || within.has(ring.scene.parent)));
      besideOf.set(key, found);
    }
    return found;
  }

  /** Pushes a dot out of the inside of its lane (as it collides) and pulls it back from beyond the lane. */
  function keepInLane(dot: Dot, lane: Lane, strength: number, hold: number): void {
    const dx = dot.x! - lane.x || 0.01;
    const dy = dot.y! - lane.y;
    const apart = Math.hypot(dx, dy);
    const near = lane.inner + roomOf(dot);
    const far = Math.max(near, lane.outer - roomOf(dot));
    const change = apart < near ? ((near - apart) / apart) * strength * 0.5
      : apart > far ? -((apart - far) / apart) * strength * hold * 0.25 : 0;
    dot.vx! += dx * change;
    dot.vy! += dy * change;
  }

  /** With tiers on, a ring holding rings lays what it holds out by tier (`arrangeTiers`), not in a lane round them. */
  function byTier(ring: Ring): boolean {
    return ring.inner.length > 0 && ring.dots.some((dot) => dot.scene.tier !== null);
  }

  /** With tiers, where each tiered dot and each ring laid out by tier goes (`arrangeTiers`): worked out once for a
   * scene and its forces, not from where the dots are, so circles and rings settle and a graph lands the same way each
   * time; null until asked (`tierLayout`). */
  let tierLaid: Laid | null = null;
  function tierLayout(): Laid {
    tierLaid ??= arrangeTiers(dots.filter((dot) => dot.scene.rings.length === 0), rings.filter((ring) => ring.depth === 0), null);
    return tierLaid;
  }

  /** The top tier of `ring`'s dots: the circle it lies on, in the ring round it; null when none has a tier. */
  function topTier(ring: Ring): number | null {
    const tiers = ring.dots.flatMap((dot) => (dot.scene.tier === null ? [] : [dot.scene.tier]));
    // A ring standing for a tier (a mission's, its mission's dot gone) is on that tier's circle, not its dots'.
    return tiers.length === 0 ? null : Math.min(ring.scene.tier ?? Infinity, ...tiers);
  }

  /** One thing a scope lays out on its circles: a tiered dot of its own, or a ring just inside it (laid out already). */
  interface Piece {
    dot: Dot | null;
    ring: Ring | null;
    tier: number;
    /** The room it takes across. */
    size: number;
    key: string;
  }

  /** What a scope holds, laid out by tier on circles (`circlesOf`): a ring's own tiered dots and its inner rings (each
   * laid out first, so its size is known, and standing whole on the circle of its top tier), or the graph's dots in no
   * ring and its outermost rings (`depth` null). Gives each dot's place and each ring's middle from the middle of the
   * scope, and the radius of the ring round them all there (its margin added; none for the graph), so no ring
   * overlaps another. */
  function arrangeTiers(own: Dot[], inner: Ring[], depth: number | null): Laid {
    const laidOut = new Map(inner.map((ring) => [ring, arrangeTiers(ring.own, ring.inner, ring.depth)] as const));
    const pieces: Piece[] = [
      ...own.flatMap((dot) => (dot.scene.tier === null ? [] : [{ dot, ring: null, tier: dot.scene.tier, size: 2 * roomOf(dot), key: dot.id }])),
      ...inner.flatMap((ring) => {
        const tier = topTier(ring);
        const { places, r } = laidOut.get(ring)!;
        return tier === null || places.size === 0 ? [] : [{ dot: null, ring, tier, size: 2 * r + RINGS_APART, key: ring.scene.id }];
      }),
    ];
    if (pieces.length === 0) return { places: new Map(), middles: new Map(), r: 0 };
    const pieceOf = new Map<Dot, Piece>();
    for (const piece of pieces) for (const dot of piece.dot ? [piece.dot] : piece.ring!.dots) pieceOf.set(dot, piece);
    const above = new Map(pieces.map((piece) => [piece, new Set<Piece>()]));
    for (const line of lines) {
      const [one, other] = [pieceOf.get(line.source), pieceOf.get(line.target)];
      if (!one || !other || one.tier === other.tier) continue;
      const [up, down] = one.tier < other.tier ? [one, other] : [other, one];
      above.get(down)!.add(up);
    }
    return placed(circlesOf(pieces, above, laidOut, depth === null), laidOut, depth);
  }

  /** Each dot's place from its piece's middle (`middles`, in the scope's own frame), from the middle of the circle
   * `round` them all; a ring's middle there, and its dots and rings where it laid them out, round its middle. And that
   * circle's radius, its margin added (none for the graph). */
  function placed({ middles, round }: { middles: Map<Piece, Spot>; round: { x: number; y: number; r: number } },
    laidOut: Map<Ring, Laid>, depth: number | null): Laid {
    const places = new Map<Dot, Spot>();
    const ringMiddles = new Map<Ring, Spot>();
    const moved = (at: Spot, by: Spot) => ({ x: at.x + by.x, y: at.y + by.y });
    for (const [piece, at] of middles) {
      const here = { x: at.x - round.x, y: at.y - round.y };
      if (piece.dot) places.set(piece.dot, here);
      else {
        const inside = laidOut.get(piece.ring!)!;
        ringMiddles.set(piece.ring!, here);
        for (const [dot, spot] of inside.places) places.set(dot, moved(spot, here));
        for (const [ring, spot] of inside.middles) ringMiddles.set(ring, moved(spot, here));
      }
    }
    return { places, middles: ringMiddles, r: round.r + (depth === null ? 0 : ringMargin(depth)) };
  }

  /** The least radius the first of `count` close circles may have for `pieces` in order round them, each on the next
   * circle in turn: together they take `CIRCLES.fill` of `count` turns. */
  function roomRound(pieces: Piece[], count: number): number {
    if (pieces.length < 2) return 0;
    const taken = (r: number) => pieces.reduce((sum, piece, at) => sum + turnFor(piece, pieces[(at + 1) % pieces.length]!, r), 0);
    const room = count * TURN * CIRCLES.fill;
    let r = Math.max(pieces.reduce((sum, piece) => sum + piece.size, 0) / room, Math.max(...pieces.map((piece) => piece.size)) / 2);
    while (taken(r) > room) r *= 1.04;
    return r;
  }

  /** The least turn between two neighbours on a circle of radius `r`, their middles a mean of their sizes apart. */
  function turnFor(one: Piece, other: Piece, r: number): number {
    return 2 * Math.asin(Math.min(1, (one.size + other.size) / 4 / r));
  }

  /** A scope's pieces on circles round its middle, by tier: the first tier's one piece in the
   * middle (several: on the smallest circle round it they fit); each other piece on the circle just past its parents'
   * (the pieces above it it links to: one hanging from a tier two or more up, as a launch made straight from a
   * session, does not leave a circle empty between), one with none on its tier's; each circle a gap past the last.
   * Which way round each goes from its slice of the hierarchy (`radialOrder`: its parent's slice,
   * as large as what hangs under it), turned as far as its parent was, then spread apart round its circle as little
   * as they need. A tier crowding its circle goes round on two or more close circles, each piece on the next in
   * turn, only as many as save a good deal of room (`CIRCLES.extraCircle`); its pieces are spread round in one order,
   * so a family stays together. Each piece's middle, and the circle round them all about the scope's middle (not the
   * smallest round them: the first tier stays in the middle of its ring). */
  function circlesOf(pieces: Piece[], above: Map<Piece, Set<Piece>>, laidOut: Map<Ring, Laid>,
    graph: boolean): { middles: Map<Piece, Spot>; round: { x: number; y: number; r: number } } {
    const tiers = [...new Set(pieces.map((piece) => piece.tier))].sort((a, b) => a - b);
    const idOf = (piece: Piece) => `${piece.dot ? "dot" : "ring"} ${piece.key}`;
    // Each piece's circle (its level), past its parents' (`above`: on lower tiers, so placed first). One with none
    // is on the circle its tier's others are on (the first of them), else its tier's own.
    const levelOf = new Map<Piece, number>();
    for (const tier of tiers) {
      const ofTier = pieces.filter((piece) => piece.tier === tier);
      for (const piece of ofTier) {
        const ups = [...above.get(piece)!];
        if (ups.length > 0) levelOf.set(piece, 1 + Math.max(...ups.map((up) => levelOf.get(up)!)));
      }
      const others = ofTier.flatMap((piece) => (levelOf.has(piece) ? [levelOf.get(piece)!] : []));
      for (const piece of ofTier) if (!levelOf.has(piece)) levelOf.set(piece, others.length > 0 ? Math.min(...others) : tiers.indexOf(tier));
    }
    const levels = Math.max(...levelOf.values()) + 1;
    const links = [...above].flatMap(([down, ups]) => [...ups].map((up) => [idOf(up), idOf(down)] as const));
    const { angle, parentOf } = radialOrder(pieces.map((piece) => ({ id: idOf(piece), level: levelOf.get(piece)! + 1 })), links);
    const byId = new Map(pieces.map((piece) => [idOf(piece), piece]));
    const gap = graph ? CIRCLES.gap.graph : CIRCLES.gap.ring;
    const middles = new Map<Piece, Spot>();
    /** Each piece's turn as placed. */
    const turned = new Map<Piece, number>();
    const within = (turn: number) => turn - TURN * Math.floor((turn + Math.PI / 2) / TURN);
    let outer = 0;
    const signed = (turn: number) => turn - TURN * Math.round(turn / TURN);
    for (let level = 0; level < levels; level += 1) {
      // Round its circle, a tier goes family by family (by where each parent was placed: parents turned unevenly would
      // otherwise mix their children), each child by its turn from its parent's.
      const ideal = new Map(pieces.filter((piece) => levelOf.get(piece) === level).map((piece) => {
        const parent = parentOf.get(idOf(piece));
        if (parent === undefined) {
          const own = within(angle.get(idOf(piece))!);
          return [piece, { family: own, turn: own }] as const;
        }
        const family = within(turned.get(byId.get(parent)!)!);
        return [piece, { family, turn: family + signed(angle.get(idOf(piece))! - angle.get(parent)!) }] as const;
      }));
      const here = [...ideal.keys()].sort((a, b) => ideal.get(a)!.family - ideal.get(b)!.family
        || ideal.get(a)!.turn - ideal.get(b)!.turn || a.key.localeCompare(b.key));
      if (here.length === 0) continue;
      const thick = Math.max(...here.map((piece) => piece.size));
      if (level === 0 && here.length === 1) {
        middles.set(here[0]!, { x: 0, y: 0 });
        turned.set(here[0]!, ideal.get(here[0]!)!.turn);
        outer = thick / 2;
        continue;
      }
      const least = level === 0 ? 0 : outer + gap + thick / 2;
      const step = thick + CIRCLES.step;
      let best: { count: number; first: number; edge: number; cost: number } | null = null;
      for (let count = 1; count <= Math.min(CIRCLES.tried, here.length); count += 1) {
        const first = Math.max(least, roomRound(here, count));
        const edge = first + (count - 1) * step + thick / 2;
        const cost = edge * (1 + CIRCLES.extraCircle * (count - 1));
        if (best === null || cost < best.cost - 1e-6) best = { count, first, edge, cost };
      }
      const { count, first, edge } = best!;
      // In one order round, each neighbour a share of the room two on one circle need (on the inner circle, the
      // least room), so each piece is as far from the next on its own circle as they need.
      const turns = spreadRound(here.map((piece) => ideal.get(piece)!.turn), (one, other) => turnFor(here[one]!, here[other]!, first) / count);
      here.forEach((piece, at) => {
        const r = first + (at % count) * step;
        middles.set(piece, { x: r * Math.cos(turns[at]!), y: r * Math.sin(turns[at]!) });
        turned.set(piece, turns[at]!);
      });
      outer = edge;
    }
    const r = Math.max(...[...middles].map(([piece, at]) => Math.hypot(at.x, at.y)
      + (piece.ring ? laidOut.get(piece.ring)!.r : piece.size / 2)));
    return { middles, round: { x: 0, y: 0, r } };
  }

  /** With tiers, glides each tiered dot to its place (`arrangeTiers`, worked out when first asked) and holds it there
   * until the layout rests (`PLACING`), so lines and pushes do not bend its circles; while the reader holds a dot or a
   * ring, only pulls it there, so what is pushed gives way. */
  function tierForce(strength: number) {
    const rate = (PLACING.rate * strength) / DEFAULT_FORCES.pullToTier;
    const fade = Math.exp(-rate);
    return (heat: number) => {
      if (strength === 0 || !dots.some((dot) => dot.scene.tier !== null)) return;
      const pull = strength * PLACING.pull * Math.max(heat, PLACING.hold);
      for (const [dot, at] of tierLayout().places) {
        if (holding) {
          dot.vx! += (at.x - dot.x!) * pull;
          dot.vy! += (at.y - dot.y!) * pull;
          continue;
        }
        // One step of the spring, exactly: `off` from its place at `speed`, a step on (A + Bt)e^(-rate t), B the kick.
        const speed = homing.get(dot) ?? { x: 0, y: 0 };
        const off = { x: dot.x! - at.x, y: dot.y! - at.y };
        const kick = { x: speed.x + rate * off.x, y: speed.y + rate * off.y };
        homing.set(dot, { x: (speed.x - rate * kick.x) * fade, y: (speed.y - rate * kick.y) * fade });
        dot.x = at.x + (off.x + kick.x) * fade;
        dot.y = at.y + (off.y + kick.y) * fade;
        dot.vx = 0;
        dot.vy = 0;
      }
    };
  }

  /** How fast a tiered dot glides to its place (`tierForce`), per step. */
  const homingOf = (dot: Dot) => { const speed = homing.get(dot); return speed ? Math.hypot(speed.x, speed.y) : 0; };

  /** Slows every dot together as the layout ends, and ends it once they are at rest (`ENDING`). */
  function endingForce() {
    return (heat: number) => {
      const span = Math.log(ENDING.from / simulation.alphaMin());
      const through = heat <= 0 ? 1 : Math.min(1, Math.max(0, Math.log(ENDING.from / heat) / span));
      simulation.velocityDecay(FRICTION + (1 - FRICTION) * through);
      const resting = heat < ENDING.from && simulation.alphaTarget() === 0
        && dots.every((dot) => Math.hypot(dot.vx ?? 0, dot.vy ?? 0) < ENDING.rest && homingOf(dot) < ENDING.rest);
      if (resting) simulation.alpha(0);
    };
  }

  // -- the simulation ------------------------------------------------------------------------

  const linkForce = forceLink<Dot, Line>([]).id((dot) => dot.id);
  const apartForce = forceManyBody<Dot>().distanceMax(600);
  const gravity = forceManyBody<Dot>().distanceMin(30).distanceMax(700);
  const overlap = forceCollide<Dot>((dot) => roomOf(dot));
  const middleX = forceX<Dot>(0);
  const middleY = forceY<Dot>(0);
  const simulation = forceSimulation<Dot>([]).velocityDecay(FRICTION).alphaDecay(0.025)
    .force("lines", linkForce).force("apart", apartForce).force("gravity", gravity).force("overlap", overlap)
    .force("middleX", middleX).force("middleY", middleY).force("ending", endingForce())
    .on("tick", () => { if (following) follow(); schedule(); })
    .on("end", () => { if (following) follow(); following = false; schedule(); });

  function applyForces(given: Forces): void {
    // The tiered layout is made with the room each dot keeps (the forces' space): made again.
    tierLaid = null;
    forces = given;
    space = given.space;
    linkForce.distance((line) => given.lineLength + roomOf(line.source) + roomOf(line.target));
    overlap.radius((dot) => roomOf(dot));
    apartForce.strength(-given.repel);
    gravity.strength((dot) => given.pullOfBigDots * dot.lines);
    // A tiered dot in no ring has its place on a circle (`arrangeTiers`, round the middle): not pulled to the middle
    // (its circle would shrink).
    const placedFree = (dot: Dot) => dot.scene.tier !== null && dot.scene.rings.length === 0;
    middleX.strength((dot) => (placedFree(dot) ? 0 : given.centre * 0.08));
    middleY.strength((dot) => (placedFree(dot) ? 0 : given.centre * 0.08));
    simulation.force("rings", ringForce(given.pullToRing));
    simulation.force("tiers", tierForce(given.pullToTier));
  }

  // -- the view ------------------------------------------------------------------------------

  const zoomer = zoom<HTMLCanvasElement, unknown>().scaleExtent([0.05, 8])
    .on("start", (event) => { if (event.sourceEvent) { following = false; stopGliding(); canvas.style.cursor = "grabbing"; } })
    .on("zoom", (event) => { view = event.transform; if (event.sourceEvent) following = false; schedule(); })
    .on("end", () => { canvas.style.cursor = "grab"; });

  /** Every dot and ring in sight, from where they are now. */
  function fit(): void {
    const { width, height } = size();
    if (dots.length === 0 || width === 0 || height === 0) return;
    enclose();
    const boxes = [...dots.map((dot) => ({ x: dot.x ?? 0, y: dot.y ?? 0, r: dot.r })), ...rings.map((ring) => ({ x: ring.x, y: ring.y, r: ring.r + 14 }))];
    const left = Math.min(...boxes.map((box) => box.x - box.r));
    const right = Math.max(...boxes.map((box) => box.x + box.r));
    const top = Math.min(...boxes.map((box) => box.y - box.r));
    const bottom = Math.max(...boxes.map((box) => box.y + box.r));
    const margin = 24;
    const scale = Math.max(0.05, Math.min(2.5, (width - 2 * margin) / Math.max(1, right - left), (height - 2 * margin) / Math.max(1, bottom - top)));
    select(canvas).call(zoomer.transform, zoomIdentity.translate(width / 2, height / 2).scale(scale)
      .translate(-(left + right) / 2, -(top + bottom) / 2));
  }

  function stopGliding(): void {
    cancelAnimationFrame(gliding);
    gliding = 0;
  }

  /** Puts the layout's (`x`, `y`) in the middle, `scale` times its size. */
  function show(x: number, y: number, scale: number): void {
    const { width, height } = size();
    select(canvas).call(zoomer.transform, zoomIdentity.translate(width / 2, height / 2).scale(scale).translate(-x, -y));
  }

  /** As `show`, gliding there. */
  function glide(x: number, y: number, scale: number): void {
    const { width, height } = size();
    const from = { at: view.invert([width / 2, height / 2]), k: view.k };
    const began = performance.now();
    const step = (now: number) => {
      const done = Math.min(1, (now - began) / GLIDE_MS);
      const eased = 1 - (1 - done) ** 3;
      show(from.at[0] + (x - from.at[0]) * eased, from.at[1] + (y - from.at[1]) * eased, from.k * (scale / from.k) ** eased);
      gliding = done < 1 ? requestAnimationFrame(step) : 0;
    };
    gliding = requestAnimationFrame(step);
  }

  /** The view with the dot or ring `id` in the middle and the dots `near` in sight; null when it is not drawn. */
  function viewOn(id: string, near: string[]): { x: number; y: number; scale: number } | null {
    const { width, height } = size();
    const dot = byId.get(id);
    const ring = dot ? undefined : ringById.get(id);
    if ((!dot && !ring) || width === 0 || height === 0) return null;
    enclose();
    const middle = dot ? { x: dot.x ?? 0, y: dot.y ?? 0, r: dot.r } : ring!;
    const others = near.flatMap((each) => byId.get(each) ?? []);
    const across = Math.max(middle.r, ...others.map((each) => Math.abs((each.x ?? 0) - middle.x) + each.r));
    const down = Math.max(middle.r, ...others.map((each) => Math.abs((each.y ?? 0) - middle.y) + each.r));
    const margin = 28;
    const fits = Math.min((width / 2 - margin) / across, (height / 2 - margin) / down);
    // A ring is shown whole, however large; a dot's surroundings only as far as they can still be read.
    const least = ring ? zoomer.scaleExtent()[0] : FOCUS_ZOOM.furthest;
    return { x: middle.x, y: middle.y, scale: Math.max(least, Math.min(FOCUS_ZOOM.nearest, fits)) };
  }

  function focus(id: string, near: string[], keepZoom = false): void {
    const on = viewOn(id, near);
    if (!on) return;
    stopGliding();
    const scale = keepZoom ? view.k : on.scale;
    // While the dots still settle by themselves, the view stays on it as it moves.
    following = !keepZoom && !lookedAt && simulation.alpha() >= simulation.alphaMin();
    followed = following ? { id, near } : null;
    if (following || !lookedAt || lessMotion()) show(on.x, on.y, scale);
    else glide(on.x, on.y, scale);
    lookedAt = true;
  }

  function follow(): void {
    if (!followed) { fit(); return; }
    const on = viewOn(followed.id, followed.near);
    if (on) show(on.x, on.y, on.scale);
  }

  // -- what the pointer touches --------------------------------------------------------------

  function dotAt(x: number, y: number): Dot | null {
    const [wx, wy] = view.invert([x, y]);
    let found: Dot | null = null;
    let nearest = Infinity;
    for (const dot of dots) {
      const apart = Math.hypot((dot.x ?? 0) - wx, (dot.y ?? 0) - wy);
      if (apart <= dot.r + TOUCH / view.k && apart < nearest) { found = dot; nearest = apart; }
    }
    return found;
  }

  function ringAt(x: number, y: number): Ring | null {
    const [wx, wy] = view.invert([x, y]);
    for (const ring of [...rings].sort((a, b) => b.depth - a.depth)) {
      if (Math.abs(Math.hypot(ring.x - wx, ring.y - wy) - ring.r) <= (TOUCH + 2) / view.k) return ring;
    }
    return null;
  }

  /** The line the pointer is on, along the way it was last drawn. */
  function lineAt(x: number, y: number): Line | null {
    for (const line of lines) {
      if (line.drawn && apartFrom(line.drawn, { x, y }) <= TOUCH) return line;
    }
    return null;
  }

  const pointer = (event: MouseEvent) => {
    const box = canvas.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top] as const;
  };

  function say(lines: string[] | null, x = 0, y = 0): void {
    over.say(lines, x, y);
  }

  function onMove(event: PointerEvent): void {
    if (event.buttons !== 0) return;
    const [x, y] = pointer(event);
    const dot = dotAt(x, y);
    const line = dot ? null : lineAt(x, y);
    if (dot !== hovered) { hovered = dot; tell(listeners.hover, dot?.id ?? null); }
    hoveredLine = line;
    const ring = dot ? null : ringAt(x, y);
    canvas.style.cursor = dot ? "pointer" : ring ? "move" : "grab";
    // A ring says its name: one too small to write it is a hover away from it.
    say(dot ? dot.scene.says : line ? [line.scene.says] : ring && ring.scene.name !== "" ? [ring.scene.name] : null, x, y);
    schedule();
  }

  function onLeave(): void {
    if (hovered) tell(listeners.hover, null);
    hovered = null;
    hoveredLine = null;
    say(null);
    schedule();
  }

  function onClick(event: MouseEvent): void {
    const [x, y] = pointer(event);
    tell(listeners.select, dotAt(x, y)?.id ?? null, event.metaKey || event.ctrlKey);
  }

  function onDoubleClick(event: MouseEvent): void {
    const [x, y] = pointer(event);
    const dot = dotAt(x, y);
    if (dot) tell(listeners.open, dot.id);
  }

  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerleave", onLeave);
  canvas.addEventListener("click", onClick);
  canvas.addEventListener("dblclick", onDoubleClick);

  type Held = { x: number; y: number; dot: Dot | null; ring: Ring | null; from: Map<Dot, [number, number]>; at: [number, number] };
  // Nothing held (null) over the empty drawing: the drag does not start, and the view pans instead.
  const dragger = drag<HTMLCanvasElement, unknown, Held | null>()
    .container(canvas)
    .subject((event): Held | null => {
      const dot = dotAt(event.x, event.y);
      const ring = dot ? null : ringAt(event.x, event.y);
      if (!dot && !ring) return null;
      const held = dot ? [dot] : ring!.dots;
      return { x: event.x, y: event.y, dot, ring, at: view.invert([event.x, event.y]),
        from: new Map(held.map((each) => [each, [each.x ?? 0, each.y ?? 0]])) };
    })
    .on("start", (event) => {
      following = false;
      holding = true;
      homing = new WeakMap();
      say(null);
      canvas.style.cursor = "grabbing";
      if (!event.active) simulation.alphaTarget(0.25).restart();
    })
    .on("drag", (event) => {
      const held = event.subject;
      if (!held) return;
      const [wx, wy] = view.invert([event.x, event.y]);
      for (const [dot, [x, y]] of held.from) { dot.fx = x + wx - held.at[0]; dot.fy = y + wy - held.at[1]; }
    })
    .on("end", (event) => {
      holding = false;
      if (!event.active) simulation.alphaTarget(0);
      for (const dot of event.subject?.from.keys() ?? []) { dot.fx = null; dot.fy = null; }
      canvas.style.cursor = "grab";
    });

  select(canvas).call(dragger).call(zoomer).on("dblclick.zoom", null);

  // -- drawing -------------------------------------------------------------------------------

  function schedule(): void {
    if (frame === 0 && !disposed) frame = requestAnimationFrame(() => { frame = 0; paint(); });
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
    if (!look) return;
    enclose();
    written = [];
    glows = [];
    arcNames = [];
    for (const ring of [...rings].sort((a, b) => a.depth - b.depth)) {
      const [x, y] = view.apply([ring.x, ring.y]);
      const radius = ring.r * view.k;
      // Not when its outline is wholly off the drawing: beyond it, or round it all (zoomed in, inside the ring).
      const farthest = Math.hypot(Math.max(Math.abs(x), Math.abs(width - x)), Math.max(Math.abs(y), Math.abs(height - y)));
      const shown = onDrawing(x - radius - RING_REACH, x + radius + RING_REACH, y - radius - RING_REACH, y + radius + RING_REACH, { width, height })
        && farthest > radius - RING_REACH;
      if (shown) paintRing(ring);
    }
    const lit = hovered;
    const circles = rings.map((ring) => { const [x, y] = view.apply([ring.x, ring.y]); return { id: ring.scene.id, x, y, r: ring.r * view.k }; });
    const ringsStill = circles.length === circlesDrawn.length && circles.every((circle, at) => {
      const before = circlesDrawn[at]!;
      return circle.id === before.id && circle.x === before.x && circle.y === before.y && circle.r === before.r;
    });
    circlesDrawn = circles;
    // A line as it goes (`drawn`), when any of it is on the drawing.
    const paintLine = (line: Line, lit: boolean) => {
      const way = line.drawn!;
      const xs = way.map((point) => point.x);
      const ys = way.map((point) => point.y);
      if (onDrawing(Math.min(...xs) - 8, Math.max(...xs) + 8, Math.min(...ys) - 8, Math.max(...ys) + 8, { width, height })) drawLine(line, lit);
    };
    for (const line of lines) {
      const [ax, ay] = view.apply([line.source.x ?? 0, line.source.y ?? 0]);
      const [bx, by] = view.apply([line.target.x ?? 0, line.target.y ?? 0]);
      const from = line.drawnFrom;
      if (ringsStill && line.drawn && from && from[0] === ax && from[1] === ay && from[2] === bx && from[3] === by) {
        paintLine(line, lit !== null && (line.source === lit || line.target === lit) || line === hoveredLine);
        continue;
      }
      line.drawnFrom = [ax, ay, bx, by];
      // The rings it could go into (in its box), but those holding either end.
      const [left, right, top, bottom] = [Math.min(ax, bx), Math.max(ax, bx), Math.min(ay, by), Math.max(ay, by)];
      const near = circles.filter((circle) => circle.x + circle.r > left && circle.x - circle.r < right && circle.y + circle.r > top
        && circle.y - circle.r < bottom && !line.source.scene.rings.includes(circle.id) && !line.target.scene.rings.includes(circle.id));
      line.drawn = routeRound({ x: ax, y: ay }, { x: bx, y: by }, near, ROUTE_MARGIN);
      paintLine(line, lit !== null && (line.source === lit || line.target === lit) || line === hoveredLine);
    }
    // The lit tags' glows under every dot, so none is over a dot.
    for (const dot of dots) {
      if (!dot.scene.glow?.length) continue;
      const [x, y] = view.apply([dot.x ?? 0, dot.y ?? 0]);
      const radius = Math.max(1.5, dot.r * view.k);
      if (onDrawing(x - radius - DOT_REACH, x + radius + DOT_REACH, y - radius - DOT_REACH, y + radius + DOT_REACH, { width, height })) {
        paintTagGlow(context, x, y, radius, dot.scene.glow, dot.scene.dimmed);
      }
      glows.push({ id: dot.id, left: x, top: y, radius, colours: [...dot.scene.glow] });
    }
    for (const dot of dots) {
      const [x, y] = view.apply([dot.x ?? 0, dot.y ?? 0]);
      const reach = Math.max(1.5, dot.r * view.k) + DOT_REACH;
      if (onDrawing(x - reach, x + reach, y - reach, y + reach, { width, height })) paintDot(dot);
    }
    paintNames();
    const here = dots.find((dot) => dot.scene.mark === "here");
    if (here) {
      const [x, y] = view.apply([here.x ?? 0, here.y ?? 0]);
      over.pulseAt({ x, y, colour: here.scene.colour });
    } else over.pulseAt(null);
    over.busyAt(dots.filter((dot) => dot.scene.busy).map((dot) => {
      const [x, y] = view.apply([dot.x ?? 0, dot.y ?? 0]);
      const { centreDot } = dot.scene;
      return { id: dot.id, x, y, radius: Math.max(1.5, dot.r * view.k), dimmed: dot.scene.dimmed,
        colour: typeof centreDot === "string" ? centreDot : centreDot?.[0] ?? dot.scene.colour };
    }));
  }

  function paintRing(ring: Ring): void {
    const [x, y] = view.apply([ring.x, ring.y]);
    const radius = ring.r * view.k;
    const colour = ring.scene.colour;
    const style = RING_STYLES[Math.min(ring.depth, RING_STYLES.length - 1)]!;
    // No fill: the inside stays the ground's own dark, so the dots in it keep their full glow.
    context.save();
    context.font = style.font;
    const name = ring.scene.name;
    const widths = [...name].map((letter) => context.measureText(letter).width);
    const span = radius > 24 ? (widths.reduce((sum, each) => sum + each, 0) + 14) / radius : 0;
    // Its name is written only along its arc, when it fits there (hovering the outline says it).
    const onArc = span > 0 && span < Math.PI * 1.2;
    // The outline, open at the top where the name is written, its light round it; its name lit as the outline.
    const [from, to] = [-Math.PI / 2 + (onArc ? span / 2 : 0), 3 * Math.PI / 2 - (onArc ? span / 2 : 0)];
    const here = ring.scene.mark === "here";
    const [opacity, line, blur] = [here ? 1 : style.outline, here ? style.line + 2 : style.line, here ? 28 : style.glow];
    paintRingGlow(context, x, y, radius, from, to, colour, opacity, line, blur);
    context.beginPath();
    context.arc(x, y, radius, from, to);
    context.strokeStyle = alpha(colour, opacity);
    context.lineWidth = line;
    context.stroke();
    context.shadowColor = colour;
    context.shadowBlur = blur;
    if (onArc) {
      context.fillStyle = alpha(colour, style.name);
      context.textAlign = "center";
      context.textBaseline = "middle";
      let angle = -Math.PI / 2 - (span - 14 / radius) / 2;
      const box: Box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
      [...name].forEach((letter, at) => {
        const half = widths[at]! / 2 / radius;
        angle += half;
        const [lx, ly] = [x + radius * Math.cos(angle), y + radius * Math.sin(angle)];
        context.save();
        context.translate(lx, ly);
        context.rotate(angle + Math.PI / 2);
        context.fillText(letter, 0, 0);
        context.restore();
        // The room it takes: round every letter, a little over half the type's height each way.
        const rise = style.size * 0.6;
        box.left = Math.min(box.left, lx - rise);
        box.right = Math.max(box.right, lx + rise);
        box.top = Math.min(box.top, ly - rise);
        box.bottom = Math.max(box.bottom, ly + rise);
        angle += half;
      });
      arcNames.push(box);
      const { width, height } = size();
      if (box.right >= 0 && box.left <= width && box.bottom >= 0 && box.top <= height) {
        written.push({ text: name, of: "ring", id: ring.scene.id, curved: true, ...box });
      }
    }
    context.restore();
  }

  function drawLine(line: Line, lit: boolean): void {
    const way = line.drawn!;
    const [a, b] = [way[0]!, way.at(-1)!];
    // From rim to rim: no line through a dot's ring; bent, its first and last legs must reach past them.
    const start = Math.max(1.5, line.source.r * view.k) + 1;
    const end = Math.max(1.5, line.target.r * view.k) + 2;
    const leg = (from: Point, to: Point) => Math.hypot(to.x - from.x, to.y - from.y);
    const straight = way.length === 2 || leg(a, way[1]!) < start + 1 || leg(way.at(-2)!, b) < end + 1;
    const [first, last] = straight ? [b, a] : [way[1]!, way.at(-2)!];
    const [firstLength, lastLength] = [leg(a, first), leg(last, b)];
    if (firstLength < 1 || (straight && firstLength < start + end + 2)) return;
    const [vx, vy] = [(first.x - a.x) / firstLength, (first.y - a.y) / firstLength];
    const [ux, uy] = [(b.x - last.x) / lastLength, (b.y - last.y) / lastLength];
    const [sx, sy] = [a.x + vx * start, a.y + vy * start];
    const [tx, ty] = [b.x - ux * end, b.y - uy * end];
    context.save();
    // A relation of its own colour shows it faintly; lit, the hovered dot's.
    const colour = lit && hovered ? hovered.scene.colour : line.scene.colour ?? look!.line;
    context.strokeStyle = alpha(colour, line.scene.dimmed ? 0.06 : lit ? 0.9 : line.scene.colour ? 0.55 : 0.28);
    context.fillStyle = context.strokeStyle;
    context.lineWidth = lit ? 1.6 : 1;
    if (line.scene.dashed) {
      const pattern = line.scene.pattern ?? "dashed";
      context.setLineDash(LINE_DASHES[pattern]);
      if (pattern !== "dashed") context.lineCap = "round";
    }
    context.beginPath();
    context.moveTo(sx, sy);
    if (!straight) for (const point of way.slice(1, -1)) context.lineTo(point.x, point.y);
    context.lineTo(tx, ty);
    context.stroke();
    const head = Math.max(3, Math.min(7, 5 * view.k));
    context.setLineDash([]);
    context.beginPath();
    context.moveTo(tx, ty);
    context.lineTo(tx - ux * head - uy * head * 0.55, ty - uy * head + ux * head * 0.55);
    context.lineTo(tx - ux * head + uy * head * 0.55, ty - uy * head - ux * head * 0.55);
    context.closePath();
    context.fill();
    context.restore();
  }

  /** A dot, as the neon look draws one (`paintNeonDot`). */
  function paintDot(dot: Dot): void {
    const [x, y] = view.apply([dot.x ?? 0, dot.y ?? 0]);
    paintNeonDot(context, x, y, Math.max(1.5, dot.r * view.k), dot.scene, dot === hovered, look!);
  }

  /** Writes the dots' names asked for (`placeNames`), each where it is free, round the named dots and the ring names
   * on their arcs: first those that must be (the hovered one's, the lit ones'), then those that give way, written only
   * where they are free, so a crowded drawing (zoomed out) writes fewer. */
  function paintNames(): void {
    // Those on the drawing or near it (a name is written beside its dot, within the drawing): no other could be.
    const drawing = size();
    const named = dots.filter((dot) => {
      if (dot === hovered) return true;
      if (!dot.scene.named) return false;
      const [x, y] = view.apply([dot.x ?? 0, dot.y ?? 0]);
      return onDrawing(x - NAME_REACH, x + NAME_REACH, y - DOT_REACH, y + DOT_REACH, drawing);
    });
    const gives = (dot: Dot) => dot !== hovered && dot.scene.nameGivesWay === true;
    const taken: Box[] = [...arcNames, ...named.map((dot) => {
      const [x, y] = view.apply([dot.x ?? 0, dot.y ?? 0]);
      const r = Math.max(1.5, dot.r * view.k);
      return { left: x - r, right: x + r, top: y - r, bottom: y + r };
    })];
    context.save();
    context.font = NAME_FONT;
    // A dot's name on its right, else on its left.
    const dotName = (dot: Dot): NameAsked<Dot> => {
      const [x, y] = view.apply([dot.x ?? 0, dot.y ?? 0]);
      const away = Math.max(1.5, dot.r * view.k) + 6;
      const width = context.measureText(dot.scene.name).width;
      const placed = (left: number): Box => ({ left, right: left + width, top: y - 7, bottom: y + 7 });
      return { of: dot, places: [placed(x + away), placed(x - away - width)], givesWay: gives(dot) };
    };
    const asked = [...named.filter((dot) => !gives(dot)).map(dotName), ...named.filter(gives).map(dotName)];
    context.restore();
    for (const { of, at } of placeNames(asked, taken, size())) paintName(of, at);
  }

  function paintName(dot: Dot, place: Box): void {
    const y = (place.top + place.bottom) / 2;
    context.save();
    context.font = NAME_FONT;
    context.globalAlpha = dot.scene.dimmed && dot !== hovered ? 0.3 : 1;
    context.textAlign = "left";
    context.textBaseline = "middle";
    context.lineWidth = 3;
    context.strokeStyle = look!.background;
    context.strokeText(dot.scene.name, place.left, y);
    context.fillStyle = dot === hovered ? "#ffffff" : look!.text;
    if (dot === hovered) { context.shadowColor = dot.scene.colour; context.shadowBlur = 10; }
    context.fillText(dot.scene.name, place.left, y);
    context.restore();
    written.push({ text: dot.scene.name, of: "dot", id: dot.id, curved: false, ...place });
  }

  // -- scenes --------------------------------------------------------------------------------

  /** Places a dot new to the drawing by the dots already placed: its neighbours' middle, else its ring's. */
  function place(dot: Dot, next: Line[], ringDots: Map<string, Dot[]>): void {
    const placed = (each: Dot) => each !== dot && each.x !== undefined;
    const near = next.flatMap((line) => (line.source === dot ? [line.target] : line.target === dot ? [line.source] : [])).filter(placed);
    const own = dot.scene.rings.at(-1);
    const company = near.length > 0 ? near : own ? (ringDots.get(own) ?? []).filter(placed) : [];
    if (company.length === 0) return;
    dot.x = company.reduce((sum, each) => sum + each.x!, 0) / company.length + (chance(dot.id) - 0.5) * 20;
    dot.y = company.reduce((sum, each) => sum + each.y!, 0) / company.length + (chance(`${dot.id} down`) - 0.5) * 20;
  }

  /** Settles the dots now, rather than step by step as they are drawn; what is left after `SETTLE_MS`, so. */
  function settle(): void {
    simulation.stop().alpha(1);
    const began = performance.now();
    while (simulation.alpha() >= simulation.alphaMin() && performance.now() - began < SETTLE_MS) simulation.tick();
    if (simulation.alpha() >= simulation.alphaMin()) simulation.restart();
  }

  function draw(scene: GraphScene): void {
    look = scene.look;
    over.setLook(look);
    const old = byId;
    const nextDots = scene.dots.map((sceneDot) => {
      const dot = old.get(sceneDot.id) ?? ({ id: sceneDot.id } as Dot);
      dot.moved = dot.scene !== undefined && (dot.scene.tier !== sceneDot.tier || dot.scene.rings.join("\n") !== sceneDot.rings.join("\n"));
      dot.scene = sceneDot;
      dot.r = sceneDot.size / 2;
      dot.lines = 0;
      return dot;
    });
    byId = new Map(nextDots.map((dot) => [dot.id, dot]));
    const nextLines = scene.lines.flatMap((line) => {
      const source = byId.get(line.source);
      const target = byId.get(line.target);
      if (!source || !target) return [];
      source.lines += 1;
      target.lines += 1;
      return [{ source, target, scene: line }];
    });
    const ringDots = new Map<string, Dot[]>();
    for (const dot of nextDots) for (const id of dot.scene.rings) ringDots.set(id, [...(ringDots.get(id) ?? []), dot]);
    const nextRings = new Map(scene.rings.map((ring) => [ring.id, { scene: ring, depth: 0, lane: null, dots: ringDots.get(ring.id) ?? [], own: [],
      inner: [], x: 0, y: 0, r: 0 } as Ring]));
    for (const ring of nextRings.values()) {
      for (let parent = ring.scene.parent; parent !== null; parent = nextRings.get(parent)?.scene.parent ?? null) ring.depth += 1;
      if (ring.scene.parent !== null) nextRings.get(ring.scene.parent)?.inner.push(ring);
    }
    for (const dot of nextDots) { const own = dot.scene.rings.at(-1); if (own) nextRings.get(own)?.own.push(dot); }
    const unplaced = nextDots.filter((dot) => dot.x === undefined);
    for (const dot of unplaced) { const known = start.places?.get(dot.id); if (known) { dot.x = known.x; dot.y = known.y; } }
    const placedBefore = nextDots.every((dot) => dot.x !== undefined);
    for (const dot of unplaced) if (dot.x === undefined) place(dot, nextLines, ringDots);

    const nextShape = JSON.stringify([nextDots.map((dot) => [dot.id, dot.scene.rings, dot.scene.tier]),
      nextLines.map((line) => [line.source.id, line.target.id]), scene.rings.map((ring) => [ring.id, ring.parent])]);
    dots = nextDots;
    lines = nextLines;
    rings = [...nextRings.values()].filter((ring) => ring.dots.length > 0);
    ringById = new Map(rings.map((ring) => [ring.scene.id, ring]));
    besideOf = new Map();
    const changed = nextShape !== shape;
    const first = shape === "";
    // Dots moving to other rings or tiers move far: the view follows them again (but not when dots are only
    // shown or hidden, so a reader looking closely at some keeps looking).
    if (nextDots.some((dot) => old.get(dot.id) === dot && dot.moved)) {
      following = true;
      followed = null;
    }
    shape = nextShape;
    simulation.nodes(dots);
    linkForce.links(lines);
    applyForces(scene.forces);
    if (first && dots.length > 0 && (placedBefore || start.settled)) {
      if (placedBefore) simulation.stop().alpha(0);
      else settle();
      fit();
      following = simulation.alpha() >= simulation.alphaMin();
    } else if (changed) simulation.alpha(first ? 1 : Math.max(simulation.alpha(), 0.4)).restart();
    if (hovered && !byId.has(hovered.id)) hovered = null;
    schedule();
  }

  return {
    draw,
    view: {
      zoomBy: (factor) => { following = false; stopGliding(); select(canvas).call(zoomer.scaleBy, factor); },
      focus,
      reset: () => { following = false; stopGliding(); fit(); },
      setForces: (given) => { applyForces(given); simulation.alpha(Math.max(simulation.alpha(), 0.6)).restart(); },
      relayout: () => {
        for (const dot of dots) { dot.x = undefined; dot.y = undefined; dot.vx = undefined; dot.vy = undefined; }
        following = true;
        followed = null;
        simulation.nodes(dots);
        if (forces) applyForces(forces);
        simulation.alpha(1).restart();
      },
    },
    whereIs: (id) => {
      const dot = byId.get(id);
      if (!dot || dot.x === undefined) return null;
      const [left, top] = view.apply([dot.x, dot.y!]);
      return { left, top };
    },
    places: () => new Map(dots.flatMap((dot) => (dot.x === undefined ? [] : [[dot.id, { x: dot.x, y: dot.y! }] as const]))),
    namesWritten: () => written.map((name) => ({ ...name })),
    glowsDrawn: () => glows.map((glow) => ({ ...glow, colours: [...glow.colours] })),
    linesDrawn: () => lines.flatMap((line) => line.drawn ? [{ source: line.source.id, target: line.target.id,
      points: line.drawn.map((point) => ({ left: point.x, top: point.y })) }] : []),
    whereIsRing: (id) => {
      const ring = ringById.get(id);
      if (!ring) return null;
      enclose();
      const [left, top] = view.apply([ring.x, ring.y]);
      return { left, top, radius: ring.r * view.k };
    },
    onHover: (listener) => { listeners.hover.add(listener); return () => { listeners.hover.delete(listener); }; },
    onSelect: (listener) => { listeners.select.add(listener); return () => { listeners.select.delete(listener); }; },
    onOpen: (listener) => { listeners.open.add(listener); return () => { listeners.open.delete(listener); }; },
    resize: () => schedule(),
    dispose: () => {
      disposed = true;
      simulation.stop();
      if (frame !== 0) cancelAnimationFrame(frame);
      stopGliding();
      for (const set of Object.values(listeners)) set.clear();
      select(canvas).on(".zoom", null).on(".drag", null);
      canvas.remove();
      over.remove();
      element.style.position = position;
    },
  };
}

export const d3Force: GraphRenderer = { name: "d3", available: canvasDrawn, mount };
