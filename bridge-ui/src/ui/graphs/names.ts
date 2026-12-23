/** Where a graph drawing writes names: each in turn takes the first of its places that is free, those that give way
 * only there; so names never pile up where the drawing is crowded (zoomed out). What is taken is boxes (nothing is
 * written over one) and lines (no name runs through one, unless it has a ground of its own); names of a higher
 * priority choose first. Used by the canvas renderer for its dots' names and the names of rings too small to hold
 * theirs along their arc, and by the mission ring for every text it writes. */

/** A box on the drawing, in pixels from its top left corner. */
export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface Point {
  x: number;
  y: number;
}

/** A line on the drawing, taken: through `points` in turn, and what is within `reach` of it. */
export interface Line {
  points: readonly Point[];
  reach: number;
  /** Drawn faintly: a name keeps off it where another of its places is clear of every line, and is written over it
   * where none is. */
  faint?: boolean;
}

/** What is taken on a drawing: a box, or a line. */
export type Taken = Box | Line;

/** A name to write: what it names, where it may go (in the order tried), and whether it gives way (written only where
 * it is free) or not (written where it is first asked when nowhere is). */
export interface NameAsked<T> {
  of: T;
  places: Box[];
  givesWay: boolean;
  /** Names of a higher priority are placed first (none given: 0); those of one priority, in the order asked. */
  priority?: number;
  /** Written on a ground of its own: a line may pass under it (a box, or another name, may not). */
  overLines?: boolean;
}

export function overlaps(a: Box, b: Box): boolean {
  return !(a.right < b.left || a.left > b.right || a.bottom < b.top || a.top > b.bottom);
}

/** Where each name asked is written, in the order placed (by priority, then as asked): at the first of its places
 * inside the drawing (`drawing`'s size) and clear of what is `taken` and of every name written before it; one that
 * does not give way, at its first place when none is free; one that gives way, nowhere then. */
export function placeNames<T>(asked: readonly NameAsked<T>[], taken: readonly Taken[], drawing: { width: number; height: number }): { of: T; at: Box }[] {
  const used: Box[] = [];
  const lines: { line: Line; around: Box }[] = [];
  for (const each of taken) {
    if ("points" in each) lines.push({ line: each, around: boundsOf(each) });
    else used.push(each);
  }
  const anyFaint = lines.some(({ line }) => line.faint);
  const written: { of: T; at: Box }[] = [];
  const inside = (place: Box) => place.left >= 0 && place.right <= drawing.width && place.top >= 0 && place.bottom <= drawing.height;
  /** `place` free for `name`: clear of every box and name, and of the lines it keeps off (`faint`: the faint ones too). */
  const free = (name: NameAsked<T>, place: Box, faint: boolean) => inside(place) && used.every((box) => !overlaps(place, box))
    && (name.overLines === true || lines.every(({ line, around }) => (line.faint === true && !faint) || !overlaps(place, around) || !reaches(line, place)));
  const inTurn = asked.some((name) => name.priority) ? [...asked].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)) : asked;
  for (const name of inTurn) {
    const at = name.places.find((place) => free(name, place, true))
      ?? (anyFaint && !name.overLines ? name.places.find((place) => free(name, place, false)) : undefined)
      ?? (name.givesWay ? undefined : name.places[0]);
    if (!at) continue;
    used.push(at);
    written.push({ of: name.of, at });
  }
  return written;
}

/** The places for a name `width` wide and `height` high round a dot at `dot`, its near edge `away` from the dot's
 * middle, in the order tried: under it, over it, to its right, to its left, then the diagonals (under it and over
 * it, begun to the right of its middle or ended to the left of it). */
export function placesRound(dot: Point, away: number, width: number, height: number): Box[] {
  const at = (left: number, top: number): Box => ({ left, right: left + width, top, bottom: top + height });
  const { x, y } = dot;
  const [under, over, aside] = [y + away, y - away - height, away / 2];
  return [
    at(x - width / 2, under), at(x - width / 2, over), at(x + away, y - height / 2), at(x - away - width, y - height / 2),
    at(x + aside, under), at(x - aside - width, under), at(x + aside, over), at(x - aside - width, over),
  ];
}

/** The box round all of `line`, its reach with it: outside it, nothing of the line is near. */
function boundsOf(line: Line): Box {
  const xs = line.points.map((point) => point.x);
  const ys = line.points.map((point) => point.y);
  return { left: Math.min(...xs) - line.reach, right: Math.max(...xs) + line.reach, top: Math.min(...ys) - line.reach, bottom: Math.max(...ys) + line.reach };
}

/** `line` comes within its reach of `box`: a part of it passes through the box grown by the reach (a line of one
 * point: that point is in it). */
function reaches(line: Line, box: Box): boolean {
  const grown = { left: box.left - line.reach, right: box.right + line.reach, top: box.top - line.reach, bottom: box.bottom + line.reach };
  const [first, ...rest] = line.points;
  if (!first) return false;
  if (!rest.length) return passes(first, first, grown);
  return rest.some((point, index) => passes(line.points[index]!, point, grown));
}

/** The straight line from `a` to `b` passes through `box`. */
function passes(a: Point, b: Point, box: Box): boolean {
  let [from, to] = [0, 1];
  for (const [start, delta, low, high] of [[a.x, b.x - a.x, box.left, box.right], [a.y, b.y - a.y, box.top, box.bottom]] as const) {
    if (delta === 0) {
      if (start < low || start > high) return false;
      continue;
    }
    const [one, other] = [(low - start) / delta, (high - start) / delta];
    from = Math.max(from, Math.min(one, other));
    to = Math.min(to, Math.max(one, other));
    if (from > to) return false;
  }
  return true;
}
