/** A line's way round the circles it would cross: the drawing's lines keep out of each ring that holds neither of
 * their ends, bent round its edge. Pure geometry, in the drawing's pixels. */

export interface Point { x: number; y: number }
export interface Circle { x: number; y: number; r: number }

/** How long a step round a circle is, in pixels: short enough that the bend reads as a curve. */
const STEP = 4;

/** An angle in (-π, π]. */
function turned(angle: number): number {
  const once = angle % (2 * Math.PI);
  return once > Math.PI ? once - 2 * Math.PI : once <= -Math.PI ? once + 2 * Math.PI : once;
}

/** Where a straight line from `from` touches `circle` on its side facing `facing` (an angle), as an angle from
 * `facing`; null when `from` is not outside it. */
function touching(from: Point, circle: Circle, facing: number): number | null {
  const apart = Math.hypot(from.x - circle.x, from.y - circle.y);
  if (apart <= circle.r) return null;
  const towards = Math.atan2(from.y - circle.y, from.x - circle.x);
  const spread = Math.acos(circle.r / apart);
  const [one, other] = [turned(towards + spread - facing), turned(towards - spread - facing)];
  return Math.abs(one) < Math.abs(other) ? one : other;
}

/** A circle the straight line goes into: how far along the line its nearest point is (0 to 1), and the side it is
 * passed on (away from its middle). */
interface Crossed extends Circle { t: number; nx: number; ny: number }

/** The way from `a` to `b` round each of `circles` the straight line between them goes into, `margin` clear of its
 * edge, as the points to join: `[a, b]` when it goes into none. Each is passed on the side away from its middle
 * (straight to where the way touches it, along its edge, and straight on), else, where that goes deeper into the
 * circles, on the other side, else the line is left straight: never deeper into them than it was. A circle the line
 * only passes near is left as it is; one holding `a` or `b` cannot be kept out of, and one inside another crossed is
 * kept out of with it: neither is bent round. */
export function routeRound(a: Point, b: Point, circles: readonly Circle[], margin: number): Point[] {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const length = Math.hypot(dx, dy);
  if (length < 1e-6) return [a, b];
  const outside = circles.filter((circle) =>
    Math.hypot(a.x - circle.x, a.y - circle.y) > circle.r + margin && Math.hypot(b.x - circle.x, b.y - circle.y) > circle.r + margin);
  const crossed = outside.flatMap((circle): Crossed[] => {
    const t = ((circle.x - a.x) * dx + (circle.y - a.y) * dy) / length ** 2;
    if (t <= 0 || t >= 1) return [];
    const [hx, hy] = [a.x + t * dx, a.y + t * dy];
    const away = Math.hypot(hx - circle.x, hy - circle.y);
    // Only one it goes into: one it passes near is left as it is (bending round it could take it into another).
    if (away >= circle.r) return [];
    // Away from its middle; a middle on the line: on the line's left.
    const [nx, ny] = away > 1e-6 ? [(hx - circle.x) / away, (hy - circle.y) / away] : [dy / length, -dx / length];
    return [{ x: circle.x, y: circle.y, r: circle.r + margin, t, nx, ny }];
  });
  const outer = crossed.filter((circle) =>
    !crossed.some((other) => other !== circle && other.r > circle.r && Math.hypot(other.x - circle.x, other.y - circle.y) + circle.r <= other.r))
    .sort((one, other) => one.t - other.t);
  if (outer.length === 0) return [a, b];
  const depth = (way: Point[]) => outside.reduce((sum, circle) => sum + Math.max(0, circle.r - apartFrom(way, circle)), 0);
  const round = wayRound(a, b, outer);
  const deep = depth(round);
  if (deep === 0) return round;
  const ways = [round, wayRound(a, b, outer.map((circle) => ({ ...circle, nx: -circle.nx, ny: -circle.ny }))), [a, b]];
  const depths = [deep, ...ways.slice(1).map(depth)];
  return ways[depths.indexOf(Math.min(...depths))]!;
}

/** The way from `a` to `b` round each of `outer` (in order along the line) on its side. */
function wayRound(a: Point, b: Point, outer: readonly Crossed[]): Point[] {
  const points: Point[] = [a];
  let from = a;
  outer.forEach((circle, at) => {
    const next = outer[at + 1];
    const to = next ? { x: next.x + next.nx * next.r, y: next.y + next.ny * next.r } : b;
    const facing = Math.atan2(circle.ny, circle.nx);
    const [arrive, leave] = [touching(from, circle, facing), touching(to, circle, facing)];
    if (arrive === null || leave === null || Math.sign(arrive) === Math.sign(leave)) {
      // No way to touch it from both sides (too near another): through its far point.
      from = { x: circle.x + circle.nx * circle.r, y: circle.y + circle.ny * circle.r };
      points.push(from);
      return;
    }
    const steps = Math.max(1, Math.ceil((Math.abs(leave - arrive) * circle.r) / STEP));
    for (let step = 0; step <= steps; step++) {
      const angle = facing + arrive + ((leave - arrive) * step) / steps;
      points.push({ x: circle.x + circle.r * Math.cos(angle), y: circle.y + circle.r * Math.sin(angle) });
    }
    from = points.at(-1)!;
  });
  points.push(b);
  return points;
}

/** How far `point` is from the way through `points`. */
export function apartFrom(points: readonly Point[], point: Point): number {
  let least = Infinity;
  for (let at = 1; at < points.length; at++) {
    const [p, q] = [points[at - 1]!, points[at]!];
    const length = (q.x - p.x) ** 2 + (q.y - p.y) ** 2 || 1;
    const along = Math.max(0, Math.min(1, ((point.x - p.x) * (q.x - p.x) + (point.y - p.y) * (q.y - p.y)) / length));
    least = Math.min(least, Math.hypot(p.x + along * (q.x - p.x) - point.x, p.y + along * (q.y - p.y) - point.y));
  }
  return least;
}
