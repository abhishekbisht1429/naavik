/** The graph renderer, on d3: a scene's dots settle under d3-force (lines
 * as springs, dots pushing each other apart and colliding, every dot
 * pulling the rest in proportion to its lines like gravity, rings pulling
 * their dots together and pushing each other and outsiders apart, tiers
 * pulling dots into bands) and are drawn on a canvas: each dot a glowing
 * neon ring (a small dot at its middle when the scene gives one), faint
 * lines with arrows from rim to rim, rings round groups (the smallest
 * circle round their dots, `d3-hierarchy`) with their names along an arc. The
 * reader pans from anywhere and zooms at the pointer (d3-zoom), drags a dot
 * (its neighbours follow) or a ring by its outline (its group moves); a
 * hovered dot glows, says its name and lights its lines, and nothing dims.
 * Until the reader moves the view, it follows the dots as they first
 * settle. Every dot keeps room round itself (its radius and the forces'
 * space). A ring holding both dots of its own and rings keeps its own dots
 * in a lane round its inner rings; with tiers, a ring holding rings lays
 * what it holds out in rows by tier instead (its own dots of a tier flat,
 * its inner rings side by side in the row of their top tier), and a dot's
 * band is measured from its own ring, so tiers and rings do not fight. The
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
import { DEFAULT_FORCES, type Forces, type GraphScene, type SceneDot, type SceneLine, type SceneLook, type SceneRing } from "../scene";
import { type Box, type NameAsked, nameFitsAbove, placeNames } from "../names";
import type { DrawingStart, GraphDrawing, GraphRenderer, NameAt } from "./renderer";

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

/** Room between a ring and what it holds, by depth (outermost first), and between two rings. */
const RING_MARGIN = [22, 20, 16] as const;
const RINGS_APART = 14;
/** Between a ring's inner rings and the lane round them; and between a ring's rows, with tiers. */
const LANE_GAP = 10;
const ROW_GAP = 10;
/** The height of a tier's band among dots in no ring; inside a ring, between these, as tall as its widest tier is
 * wide (its dots side by side, `rowSpread` slots apart) shared among its tiers, so the ring's dots fill it roundly. */
const TIER_HEIGHT = 140;
const TIER_HEIGHT_IN_A_RING = { least: 36, rowSpread: 1.4 } as const;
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
/** How near (in screen pixels) the pointer must be to a dot's edge, a line or a ring's outline to touch it. */
const TOUCH = 5;
const NAME_FONT = "12px ui-monospace, SFMono-Regular, Menlo, monospace";
const RING_FONT = "600 12px ui-sans-serif, system-ui, sans-serif";
/** A ring's name too long for its arc is written just above it, in this. */
const SMALL_RING_FONT = "600 10px ui-sans-serif, system-ui, sans-serif";

/** How near `focus` may go (how many times the layout's size), and how far. */
const FOCUS_ZOOM = { nearest: 1.6, furthest: 0.55 } as const;
const GLIDE_MS = 450;
/** The longest the dots are settled for before they are shown (the page stands still meanwhile): a graph taking
 * longer settles on in sight. */
const SETTLE_MS = 800;
const PULSE_MS = 1800;

const lessMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A number from 0 to 1 for `text`, always the same one. */
function chance(text: string): number {
  let hash = 2166136261;
  for (let at = 0; at < text.length; at += 1) hash = Math.imul(hash ^ text.charCodeAt(at), 16777619);
  return ((hash ^ (hash >>> 15)) >>> 0) / 2 ** 32;
}

function ringMargin(depth: number): number {
  return RING_MARGIN[Math.min(depth, RING_MARGIN.length - 1)]!;
}

function alpha(colour: string, opacity: number): string {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${opacity})`;
}

function mount(element: HTMLElement, start: DrawingStart = {}): GraphDrawing {
  const position = element.style.position;
  if (getComputedStyle(element).position === "static") element.style.position = "relative";
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "position: absolute; inset: 0; width: 100%; height: 100%; display: block; cursor: grab; touch-action: none";
  const words = document.createElement("div");
  words.style.cssText = "position: absolute; pointer-events: none; display: none; padding: 4px 8px; border-radius: 6px; "
    + "font: 12px ui-sans-serif, system-ui, sans-serif; max-width: 420px; overflow-wrap: anywhere; z-index: 1";
  /** The light going out from the dot of the page the reader is at: over the canvas, so that it is not all painted again
   * for each step of it. */
  const pulse = document.createElement("div");
  pulse.style.cssText = "position: absolute; pointer-events: none; display: none; border-radius: 50%; box-sizing: border-box; "
    + "border: 2px solid currentColor; width: 24px; height: 24px; margin: -12px 0 0 -12px";
  if (!lessMotion()) {
    pulse.animate([{ transform: "scale(0.7)", opacity: 0.9 }, { transform: "scale(2.2)", opacity: 0 }],
      { duration: PULSE_MS, iterations: Infinity, easing: "ease-out" });
  }
  element.append(canvas, pulse, words);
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
  let shape = "";
  let view: ZoomTransform = zoomIdentity;
  let hovered: Dot | null = null;
  let hoveredLine: Line | null = null;
  /** What the last frame wrote: every name, and where. */
  let written: NameAt[] = [];
  /** This frame's ring names written along their arcs (the room they take), and those too long for theirs that ask
   * to be written above their ring. */
  let arcNames: Box[] = [];
  let ringNamesAsked: { ring: Ring; at: Box }[] = [];
  /** The view follows the dots until the reader (or a control) moves it: all of them, or what it was put on (`focus`). */
  let following = true;
  let followed: { id: string; near: string[] } | null = null;
  let frame = 0;
  /** The glide the view is in (its frame); 0: none. */
  let gliding = 0;
  /** The view was put somewhere before: it glides from there. */
  let lookedAt = false;
  let disposed = false;

  const size = () => ({ width: canvas.clientWidth, height: canvas.clientHeight });

  // -- rings ---------------------------------------------------------------------------------

  /** Each ring the smallest circle round its own dots, the rings inside it and its lane, plus its margin:
   * innermost first. */
  function enclose(): void {
    for (const ring of [...rings].sort((a, b) => b.depth - a.depth)) {
      ring.lane = laneOf(ring);
      const circles = [...ring.own.map((dot) => ({ x: dot.x ?? 0, y: dot.y ?? 0, r: roomOf(dot) })),
        ...ring.inner.map((each) => ({ x: each.x, y: each.y, r: each.r })),
        ...(ring.lane ? [{ x: ring.lane.x, y: ring.lane.y, r: ring.lane.outer }] : [])];
      const round = packEnclose(circles);
      ring.x = round?.x ?? 0;
      ring.y = round?.y ?? 0;
      ring.r = (round?.r ?? 0) + ringMargin(ring.depth);
    }
  }

  /** The lane round `ring`'s inner rings (already enclosed) that its own dots keep to, as many rows wide as they
   * need to go round once; null when it has no inner rings or no dots of its own. */
  function laneOf(ring: Ring): Lane | null {
    if (ring.inner.length === 0 || ring.own.length === 0 || inRows(ring)) return null;
    const round = packEnclose(ring.inner.map((each) => ({ x: each.x, y: each.y, r: each.r })))!;
    const slot = (2 * ring.own.reduce((sum, dot) => sum + roomOf(dot), 0)) / ring.own.length;
    const inner = round.r + LANE_GAP;
    const perRow = Math.max(1, Math.floor((2 * Math.PI * (inner + slot / 2)) / slot));
    return { x: round.x, y: round.y, inner, outer: inner + Math.ceil(ring.own.length / perRow) * slot, slot };
  }

  /** Holds each dot to its rings: its own ring's middle (or lane) firmly, the rings round that one lightly; pushes
   * rings of one parent apart and dots out of rings they are not in, as hard when cool as when hot (as dots
   * collide), so a group ends in its ring and nothing else does. A tiered dot's height in its own ring is its
   * band's (the tier force). */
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
          dot.vx! += dx * pull;
          if (!(own && dot.scene.tier !== null)) dot.vy! += dy * pull;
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
        for (const ring of rings) {
          if (dot.scene.rings.includes(ring.scene.id)) continue;
          // Only a ring beside the dot's own: one inside a ring the dot is in, or an outermost one.
          if (ring.scene.parent !== null && !dot.scene.rings.includes(ring.scene.parent)) continue;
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

  /** With tiers on, a ring holding rings lays what it holds out in rows by tier, not in a lane round them (a row
   * pulled flat and held round bends over the top). */
  function inRows(ring: Ring): boolean {
    return ring.inner.length > 0 && ring.dots.some((dot) => dot.scene.tier !== null);
  }

  /** The heights tiered dots are pulled to, and the heights of the middles of the rings pulled whole to a row:
   * in no ring, a dot's tier's band across the graph; in a ring holding no rings, its band about the middle of the
   * ring's own tiered dots (bands as high as its dots need); in a ring holding rings, its row (`rowsOf`), where it
   * is also pulled to its place along the row (`across`). */
  function tierPlaces(): { dots: Map<Dot, number>; rings: Map<Ring, number>; across: Map<Dot, number> } {
    const heights = new Map<Dot, number>();
    const ringHeights = new Map<Ring, number>();
    const across = new Map<Dot, number>();
    const mid = (tiers: number[]) => (Math.min(...tiers) + Math.max(...tiers)) / 2;
    for (const ring of rings) {
      if (inRows(ring)) {
        rowsOf(ring, heights, ringHeights, across);
        continue;
      }
      const tiered = ring.own.filter((dot) => dot.scene.tier !== null);
      if (tiered.length === 0) continue;
      const y = tiered.reduce((sum, dot) => sum + dot.y!, 0) / tiered.length;
      const slot = (2 * tiered.reduce((sum, dot) => sum + roomOf(dot), 0)) / tiered.length;
      const perTier = new Map<number, number>();
      for (const dot of tiered) perTier.set(dot.scene.tier!, (perTier.get(dot.scene.tier!) ?? 0) + 1);
      const widest = Math.max(...perTier.values()) * slot * TIER_HEIGHT_IN_A_RING.rowSpread;
      const band = Math.min(TIER_HEIGHT, Math.max(TIER_HEIGHT_IN_A_RING.least, widest / perTier.size));
      const middle = mid(tiered.map((dot) => dot.scene.tier!));
      for (const dot of tiered) heights.set(dot, y + (dot.scene.tier! - middle) * band);
    }
    for (const dot of dots) {
      if (dot.scene.tier !== null && dot.scene.rings.length === 0) heights.set(dot, (dot.scene.tier - middleTier) * TIER_HEIGHT);
    }
    return { dots: heights, rings: ringHeights, across };
  }

  /** The top tier of `ring`'s dots: the row it lies in, in the ring round it; null when none has a tier. */
  function topTier(ring: Ring): number | null {
    const tiers = ring.dots.flatMap((dot) => (dot.scene.tier === null ? [] : [dot.scene.tier]));
    return tiers.length === 0 ? null : Math.min(...tiers);
  }

  /** Where a ring laid out in rows (`inRows`) puts what it holds, top to bottom in tier order: its own dots of a
   * tier flat in a row, side by side in the order they stand, wrapping onto more (the highest in the first) when
   * there are more than fit as wide as its widest row of rings, or the square root of their count; then its inner
   * rings whose top tier it is, side by side in a row as tall as the tallest. The rows stand where what the ring
   * holds is, on the whole, and a row of dots about its dots' middle, so they move it no net way. Sets each own
   * dot's height and place along its row (`across`), and each inner ring's middle's height. */
  function rowsOf(ring: Ring, heights: Map<Dot, number>, ringHeights: Map<Ring, number>, across: Map<Dot, number>): void {
    const ringRows = new Map<number, Ring[]>();
    for (const inner of ring.inner) {
      const tier = topTier(inner);
      if (tier !== null) ringRows.set(tier, [...(ringRows.get(tier) ?? []), inner]);
    }
    const wide = Math.max(0, ...[...ringRows.values()].map((row) =>
      row.reduce((sum, each) => sum + 2 * each.r, 0) + RINGS_APART * (row.length - 1)));
    const tiers = [...new Set([...ring.own.flatMap((dot) => (dot.scene.tier === null ? [] : [dot.scene.tier])), ...ringRows.keys()])]
      .sort((a, b) => a - b);
    const rows: { height: number; dots: Dot[]; rings: Ring[] }[] = [];
    for (const tier of tiers) {
      const own = ring.own.filter((dot) => dot.scene.tier === tier).sort((a, b) => a.y! - b.y! || a.x! - b.x!);
      if (own.length > 0) {
        const slot = (2 * own.reduce((sum, dot) => sum + roomOf(dot), 0)) / own.length;
        const perRow = Math.max(Math.ceil(Math.sqrt(own.length)), Math.floor(wide / slot));
        for (let at = 0; at < own.length; at += perRow) {
          const row = own.slice(at, at + perRow).sort((a, b) => a.x! - b.x! || a.y! - b.y!);
          const middle = row.reduce((sum, dot) => sum + dot.x!, 0) / row.length;
          row.forEach((dot, place) => across.set(dot, middle + (place - (row.length - 1) / 2) * slot));
          rows.push({ height: slot, dots: row, rings: [] });
        }
      }
      const inner = ringRows.get(tier);
      if (inner) rows.push({ height: Math.max(...inner.map((each) => 2 * each.r)), dots: [], rings: inner });
    }
    let top = 0;
    const middles = rows.map((row) => {
      const middle = top + row.height / 2;
      top += row.height + ROW_GAP;
      return middle;
    });
    // The top's height: every dot as far below it on the whole as its row's middle, so the rows pull no net way.
    let sum = 0;
    let count = 0;
    rows.forEach((row, at) => {
      for (const dot of row.dots) { sum += dot.y! - middles[at]!; count += 1; }
      for (const each of row.rings) { sum += (each.y - middles[at]!) * each.dots.length; count += each.dots.length; }
    });
    const anchor = count === 0 ? 0 : sum / count;
    rows.forEach((row, at) => {
      for (const dot of row.dots) heights.set(dot, anchor + middles[at]!);
      for (const each of row.rings) ringHeights.set(each, anchor + middles[at]!);
    });
  }

  /** Pulls each tiered dot to its band's height and each ring in a row whole to its row's (`tierPlaces`), holding as
   * the layout cools. */
  function tierForce(strength: number) {
    return (heat: number) => {
      if (strength === 0 || !dots.some((dot) => dot.scene.tier !== null)) return;
      // The ring force places the rings first, unless it is off.
      if (forces?.pullToRing === 0) enclose();
      const pull = strength * 0.4 * Math.max(heat, HOLD);
      const places = tierPlaces();
      for (const [dot, height] of places.dots) dot.vy! += (height - dot.y!) * pull;
      for (const [dot, x] of places.across) dot.vx! += (x - dot.x!) * pull;
      for (const [ring, height] of places.rings) {
        const by = (height - ring.y) * pull;
        for (const dot of ring.dots) dot.vy! += by;
      }
    };
  }

  /** Slows every dot together as the layout ends, and ends it once they are at rest (`ENDING`). */
  function endingForce() {
    return (heat: number) => {
      const span = Math.log(ENDING.from / simulation.alphaMin());
      const through = heat <= 0 ? 1 : Math.min(1, Math.max(0, Math.log(ENDING.from / heat) / span));
      simulation.velocityDecay(FRICTION + (1 - FRICTION) * through);
      const resting = heat < ENDING.from && simulation.alphaTarget() === 0
        && dots.every((dot) => Math.hypot(dot.vx ?? 0, dot.vy ?? 0) < ENDING.rest);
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
  /** The middle tier of those shown: the bands of dots in no ring are centred on it. */
  let middleTier = 0;
  const simulation = forceSimulation<Dot>([]).velocityDecay(FRICTION).alphaDecay(0.025)
    .force("lines", linkForce).force("apart", apartForce).force("gravity", gravity).force("overlap", overlap)
    .force("middleX", middleX).force("middleY", middleY).force("ending", endingForce())
    .on("tick", () => { if (following) follow(); schedule(); })
    .on("end", () => { if (following) follow(); following = false; schedule(); });

  function applyForces(given: Forces): void {
    forces = given;
    space = given.space;
    linkForce.distance((line) => given.lineLength + roomOf(line.source) + roomOf(line.target));
    overlap.radius((dot) => roomOf(dot));
    apartForce.strength(-given.repel);
    gravity.strength((dot) => given.pullOfBigDots * dot.lines);
    middleX.strength(given.centre * 0.08);
    // A tiered dot in no ring has its band's height across the graph: not pulled to the middle's.
    middleY.strength((dot) => (dot.scene.tier !== null && dot.scene.rings.length === 0 ? 0 : given.centre * 0.08));
    // Rings before tiers: the tier force measures rows and bands from the rings the ring force has just placed.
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

  function lineAt(x: number, y: number): Line | null {
    const [wx, wy] = view.invert([x, y]);
    for (const line of lines) {
      const [ax, ay, bx, by] = [line.source.x ?? 0, line.source.y ?? 0, line.target.x ?? 0, line.target.y ?? 0];
      const length = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
      const along = Math.max(0, Math.min(1, ((wx - ax) * (bx - ax) + (wy - ay) * (by - ay)) / length));
      if (Math.hypot(ax + along * (bx - ax) - wx, ay + along * (by - ay) - wy) <= TOUCH / view.k) return line;
    }
    return null;
  }

  const pointer = (event: MouseEvent) => {
    const box = canvas.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top] as const;
  };

  function say(lines: string[] | null, x = 0, y = 0): void {
    if (!lines || !look) { words.style.display = "none"; return; }
    words.replaceChildren(...lines.map((text, at) => {
      const line = document.createElement("div");
      line.textContent = text;
      if (at === 0) line.style.fontWeight = "600";
      return line;
    }));
    words.style.background = look.surface;
    words.style.color = look.text;
    words.style.border = `1px solid ${alpha(look.line, 0.4)}`;
    words.style.display = "block";
    const { width, height } = size();
    words.style.left = `${Math.min(x + 14, Math.max(0, width - words.offsetWidth - 4))}px`;
    words.style.top = `${Math.min(y + 14, Math.max(0, height - words.offsetHeight - 4))}px`;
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
    arcNames = [];
    ringNamesAsked = [];
    for (const ring of [...rings].sort((a, b) => a.depth - b.depth)) paintRing(ring);
    const lit = hovered;
    for (const line of lines) paintLine(line, lit !== null && (line.source === lit || line.target === lit) || line === hoveredLine);
    for (const dot of dots) paintDot(dot);
    paintNames();
    const here = dots.find((dot) => dot.scene.mark === "here");
    pulse.style.display = here ? "block" : "none";
    if (here) {
      const [x, y] = view.apply([here.x ?? 0, here.y ?? 0]);
      pulse.style.left = `${x}px`;
      pulse.style.top = `${y}px`;
      pulse.style.color = here.scene.colour;
    }
  }

  function paintRing(ring: Ring): void {
    const [x, y] = view.apply([ring.x, ring.y]);
    const radius = ring.r * view.k;
    const colour = ring.scene.colour;
    const outermost = ring.depth === 0;
    // No fill: the inside stays the ground's own dark, so the dots in it keep their full glow.
    context.save();
    context.font = RING_FONT;
    const name = ring.scene.name;
    const widths = [...name].map((letter) => context.measureText(letter).width);
    const span = radius > 24 ? (widths.reduce((sum, each) => sum + each, 0) + 14) / radius : 0;
    const onArc = span > 0 && span < Math.PI * 1.2;
    if (!onArc && name !== "") {
      // Too long for its arc: above it, if the ring is wide enough for it and the place is free (`paintNames`).
      context.font = SMALL_RING_FONT;
      const width = context.measureText(name).width;
      const bottom = y - radius - 4;
      if (nameFitsAbove(width, radius)) ringNamesAsked.push({ ring, at: { left: x - width / 2, right: x + width / 2, top: bottom - 11, bottom } });
    }
    // The outline, open at the top where the name is written.
    context.beginPath();
    context.arc(x, y, radius, -Math.PI / 2 + (onArc ? span / 2 : 0), 3 * Math.PI / 2 - (onArc ? span / 2 : 0));
    const here = ring.scene.mark === "here";
    context.strokeStyle = alpha(colour, here ? 1 : outermost ? 0.95 : 0.6);
    context.lineWidth = here ? 4 : outermost ? 2 : 1.25;
    context.shadowColor = colour;
    context.shadowBlur = here ? 28 : outermost ? 14 : 8;
    context.stroke();
    if (onArc) {
      context.fillStyle = alpha(colour, outermost ? 1 : 0.8);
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
        // The room it takes: round every letter, half the type's height each way.
        box.left = Math.min(box.left, lx - 7);
        box.right = Math.max(box.right, lx + 7);
        box.top = Math.min(box.top, ly - 7);
        box.bottom = Math.max(box.bottom, ly + 7);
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

  function paintLine(line: Line, lit: boolean): void {
    const [ax, ay] = view.apply([line.source.x ?? 0, line.source.y ?? 0]);
    const [bx, by] = view.apply([line.target.x ?? 0, line.target.y ?? 0]);
    const length = Math.hypot(bx - ax, by - ay);
    if (length < 1) return;
    const [ux, uy] = [(bx - ax) / length, (by - ay) / length];
    // From rim to rim: no line through a dot's ring.
    const start = Math.max(1.5, line.source.r * view.k) + 1;
    const end = Math.max(1.5, line.target.r * view.k) + 2;
    if (length < start + end + 2) return;
    const [sx, sy] = [ax + ux * start, ay + uy * start];
    const [tx, ty] = [bx - ux * end, by - uy * end];
    context.save();
    const colour = lit && hovered ? hovered.scene.colour : look!.line;
    context.strokeStyle = alpha(colour, line.scene.dimmed ? 0.06 : lit ? 0.9 : 0.28);
    context.fillStyle = context.strokeStyle;
    context.lineWidth = lit ? 1.6 : 1;
    if (line.scene.dashed) context.setLineDash([4, 4]);
    context.beginPath();
    context.moveTo(sx, sy);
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

  /** A dot as a neon tube bent into a ring: its colour round a thin white-hot core, a halo outside it fading to
   * nothing, a glow just inside it, the inside dark; brighter, wider and filled when hovered; dashed when
   * something is missing; its centre dot, if any, at its middle. Its glows are drawn as light is added, so
   * overlapping halos brighten; the ring in its own colour, so two alike are told apart. The glows are gradient
   * fills, not wide strokes: with light added, Safari on macOS drew strokes that follow one another with the
   * first one's width and colour (dull 7 px bands), and drew these fills right (checked in the user's Safari).
   * No canvas blur: too slow. */
  function paintDot(dot: Dot): void {
    const [x, y] = view.apply([dot.x ?? 0, dot.y ?? 0]);
    const radius = Math.max(1.5, dot.r * view.k);
    const scene = dot.scene;
    const hot = dot === hovered;
    const colour = scene.colour;
    context.save();
    context.globalAlpha = scene.dimmed ? 0.18 : 1;
    context.globalCompositeOperation = "lighter";
    const reach = hot || scene.mark === "here" ? 16 : scene.lit || scene.mark ? 12 : 9;
    const halo = context.createRadialGradient(x, y, radius, x, y, radius + reach);
    halo.addColorStop(0, alpha(colour, hot ? 0.7 : 0.55));
    halo.addColorStop(0.3, alpha(colour, hot ? 0.3 : 0.2));
    halo.addColorStop(1, alpha(colour, 0));
    context.beginPath();
    context.arc(x, y, radius + reach, 0, 2 * Math.PI);
    context.arc(x, y, radius, 0, 2 * Math.PI, true);
    context.fillStyle = halo;
    context.fill();
    const inside = context.createRadialGradient(x, y, Math.max(0, radius - 3), x, y, radius);
    // One marked is filled, unless its middle says its state.
    const filled = scene.mark !== undefined && scene.centreDot === null;
    inside.addColorStop(0, alpha(colour, hot ? 0.6 : filled ? 0.35 : 0.05));
    inside.addColorStop(1, alpha(colour, hot ? 0.85 : filled ? 0.6 : 0.4));
    context.beginPath();
    context.arc(x, y, radius, 0, 2 * Math.PI);
    context.fillStyle = inside;
    context.fill();
    // Not added to the glows under it: that washes the ring's colour out, and two alike look the same.
    context.globalCompositeOperation = "source-over";
    if (scene.dashed) context.setLineDash([3, 3]);
    context.strokeStyle = colour;
    context.lineWidth = 2.2;
    context.stroke();
    context.strokeStyle = "rgba(255, 255, 255, 0.45)";
    context.lineWidth = 0.6;
    context.stroke();
    context.setLineDash([]);
    context.globalCompositeOperation = "lighter";
    if (scene.centreDot) {
      const centre = Math.max(1.6, radius * 0.5);
      // Whole, or its left half and its right half.
      const parts = typeof scene.centreDot === "string" ? [[scene.centreDot, 0, 2 * Math.PI] as const]
        : [[scene.centreDot[0], Math.PI / 2, Math.PI * 1.5] as const, [scene.centreDot[1], -Math.PI / 2, Math.PI / 2] as const];
      for (const [colour, from, to] of parts) {
        for (const [reach, opacity] of [[centre * 1.9, 0.25], [centre, 1]] as const) {
          context.beginPath();
          context.moveTo(x, y);
          context.arc(x, y, reach, from, to);
          context.closePath();
          context.fillStyle = alpha(colour, opacity);
          context.fill();
        }
      }
    }
    context.globalCompositeOperation = "source-over";
    let outer = radius + 1;
    if (scene.wrong) {
      outer += 3;
      context.beginPath();
      context.arc(x, y, outer, 0, 2 * Math.PI);
      context.strokeStyle = look!.wrong;
      context.lineWidth = 2;
      context.stroke();
    }
    if (scene.lit || scene.mark === "here") {
      context.beginPath();
      context.arc(x, y, outer + 3, 0, 2 * Math.PI);
      context.strokeStyle = "rgba(255, 255, 255, 0.9)";
      context.lineWidth = 1.5;
      context.stroke();
    }
    context.restore();
  }

  /** Whose a name is. */
  type Named = { dot: Dot } | { ring: Ring };

  /** Writes the names asked for (`placeNames`), each where it is free, round the named dots and the ring names on their
   * arcs: first the dots' names that must be (the hovered one's, the lit ones'); then the names of rings too small to
   * hold theirs on their arc, outermost first; then the dots' names that give way. One that gives way is written only
   * where it is free, so a crowded drawing (zoomed out) writes fewer. */
  function paintNames(): void {
    const named = dots.filter((dot) => dot.scene.named || dot === hovered);
    const gives = (dot: Dot) => dot !== hovered && dot.scene.nameGivesWay === true;
    const taken: Box[] = [...arcNames, ...named.map((dot) => {
      const [x, y] = view.apply([dot.x ?? 0, dot.y ?? 0]);
      const r = Math.max(1.5, dot.r * view.k);
      return { left: x - r, right: x + r, top: y - r, bottom: y + r };
    })];
    context.save();
    context.font = NAME_FONT;
    // A dot's name on its right, else on its left.
    const dotName = (dot: Dot): NameAsked<Named> => {
      const [x, y] = view.apply([dot.x ?? 0, dot.y ?? 0]);
      const away = Math.max(1.5, dot.r * view.k) + 6;
      const width = context.measureText(dot.scene.name).width;
      const placed = (left: number): Box => ({ left, right: left + width, top: y - 7, bottom: y + 7 });
      return { of: { dot }, places: [placed(x + away), placed(x - away - width)], givesWay: gives(dot) };
    };
    const asked = [...named.filter((dot) => !gives(dot)).map(dotName),
      ...ringNamesAsked.map(({ ring, at }) => ({ of: { ring }, places: [at], givesWay: true })),
      ...named.filter(gives).map(dotName)];
    context.restore();
    for (const { of, at } of placeNames(asked, taken, size())) {
      if ("ring" in of) paintRingName(of.ring, at);
      else paintName(of.dot, at);
    }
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

  /** A ring's name written straight above it, in its colour. */
  function paintRingName(ring: Ring, place: Box): void {
    context.save();
    context.font = SMALL_RING_FONT;
    context.textAlign = "left";
    context.textBaseline = "bottom";
    context.lineWidth = 3;
    context.strokeStyle = look!.background;
    context.strokeText(ring.scene.name, place.left, place.bottom);
    context.fillStyle = alpha(ring.scene.colour, ring.depth === 0 ? 1 : 0.85);
    context.fillText(ring.scene.name, place.left, place.bottom);
    context.restore();
    written.push({ text: ring.scene.name, of: "ring", id: ring.scene.id, curved: false, ...place });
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
    const changed = nextShape !== shape;
    const first = shape === "";
    // Dots moving to other rings or tiers move far: the view follows them again (but not when dots are only
    // shown or hidden, so a reader looking closely at some keeps looking).
    if (nextDots.some((dot) => old.get(dot.id) === dot && dot.moved)) { following = true; followed = null; }
    shape = nextShape;
    const shownTiers = dots.flatMap((dot) => (dot.scene.tier === null ? [] : [dot.scene.tier]));
    middleTier = shownTiers.length > 0 ? (Math.min(...shownTiers) + Math.max(...shownTiers)) / 2 : 0;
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
      pulse.remove();
      words.remove();
      element.style.position = position;
    },
  };
}

export const d3Force: GraphRenderer = { name: "d3", available: canvasDrawn, mount };
