/** A hierarchy laid out round a middle, without any drawing: which way round each thing goes (its turn), its roots
 * from the top. Each thing hangs from one thing a level above it that it is linked to (its parent in a tree); each
 * takes a slice of its parent's slice, as large as how much hangs under it (to a power below 1, so a large branch
 * does not take the whole turn); the roots share the whole turn in a chain, each beside the root it shares the most
 * below with. Children go round in the order their other parents stand, and one with several parents is drawn
 * toward them within its slice, so lines cross less. The same each time for the same things and links. */

const TURN = 2 * Math.PI;
const byName = (p: string, q: string) => (p < q ? -1 : p > q ? 1 : 0);

/** How a slice grows with what hangs under it: its size to this power. */
const WEIGHT_POWER = 0.8;
/** How far a thing with several parents is drawn toward the rest of them, within its slice (0 to 1). */
const PULL = 0.6;
/** Past this many roots, they go round by size alone (chaining them by what they share is slow). */
const MANY_ROOTS = 60;

/** A thing to lay out: its id and its level, 1 the nearest the middle. */
export interface RadialItem {
  id: string;
  level: number;
}

export interface RadialOrder {
  /** Each thing's turn round the middle (radians, from the x axis; the first root at the top, -pi/2). */
  angle: Map<string, number>;
  /** Its parent in the tree; none for a root. */
  parentOf: Map<string, string>;
  /** Its things a level above it that it is linked to. */
  parents: Map<string, string[]>;
  /** The things by level, then name. */
  order: string[];
}

/** The order round of `items`, linked by `links` (either way; a link within a level is left out). `affinity`: how
 * much a child belongs with each of its parents (the most taken as its parent in the tree; then the parent with
 * the fewest children so far, then by name). */
export function radialOrder(items: RadialItem[], links: readonly (readonly [string, string])[],
  affinity: (child: string, parent: string) => number = () => 0): RadialOrder {
  const ids = items.map((item) => item.id);
  const level = new Map(items.map((item) => [item.id, item.level]));
  const joined = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const [one, other] of links) {
    if (!joined.has(one) || !joined.has(other) || one === other) continue;
    joined.get(one)!.push(other);
    joined.get(other)!.push(one);
  }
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
  // The tree: each thing hangs from the parent it belongs with most, then the one with the fewest so far.
  const parentOf = new Map<string, string>();
  const kids = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const id of order) {
    const options = parents.get(id)!;
    if (options.length === 0) continue;
    const best = [...options].sort((p, q) => affinity(id, q) - affinity(id, p) || kids.get(p)!.length - kids.get(q)!.length
      || byName(p, q))[0]!;
    parentOf.set(id, best);
    kids.get(best)!.push(id);
  }
  const size = new Map<string, number>();
  for (const id of [...order].reverse()) size.set(id, 1 + kids.get(id)!.reduce((sum, kid) => sum + size.get(kid)!, 0));
  const weight = (id: string) => size.get(id)! ** WEIGHT_POWER;

  // The roots in a chain, each next to the one it shares the most below with (by size alone when there are many).
  const roots = order.filter((id) => !parentOf.has(id));
  const rootOrder: string[] = [];
  if (roots.length > MANY_ROOTS) rootOrder.push(...[...roots].sort((p, q) => size.get(q)! - size.get(p)! || byName(p, q)));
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
  /** Where a thing's parents placed so far are, as a turn from `from` (-pi..pi); 0 for none. */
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
  return { angle, parentOf, parents, order };
}

/** Turns for things in order round a circle, each as near its `ideal` turn as the rest let it, neighbours at least
 * `gap(one, next)` apart (all the gaps together within a turn). One `anchored` stays at its turn, its neighbours
 * making all the room (two anchored side by side share it). */
export function spreadRound(ideal: number[], gap: (one: number, next: number) => number,
  anchored: (one: number) => boolean = () => false): number[] {
  const n = ideal.length;
  const turns = [...ideal];
  if (n < 2) return turns;
  for (let pass = 0; pass < 400; pass += 1) {
    let pushed = false;
    for (let i = 0; i < n; i += 1) {
      const j = (i + 1) % n;
      const apart = turns[j]! - turns[i]! + (j === 0 ? TURN : 0);
      const least = gap(i, j);
      if (apart < least - 1e-9) {
        const [still, other] = [anchored(i), anchored(j)];
        const push = least - apart;
        const back = still === other ? push / 2 : still ? 0 : push;
        turns[i] = turns[i]! - back;
        turns[j] = turns[j]! + (push - back);
        pushed = true;
      }
    }
    if (!pushed) break;
  }
  return turns;
}
