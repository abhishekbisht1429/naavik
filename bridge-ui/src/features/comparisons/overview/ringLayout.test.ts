import { expect, test } from "vitest";

import { arrowhead, type Box, heightWithKeys, linkShape, marksEnd, placeRingTexts, type RingDrawn, ringLayout, type RingNode, type RingTexts } from "./ringLayout";

// Two starting points; the first grown to level 3 along two branches, the second to level 2.
const NODES: RingNode[] = [
  { level: 1, parent: null, start: 0, runs: 2 },
  { level: 2, parent: 0, start: 0, runs: 2 },
  { level: 2, parent: 0, start: 0, runs: 2 },
  { level: 3, parent: 1, start: 0, runs: 1 },
  { level: 3, parent: 2, start: 0, runs: 3 },
  { level: 1, parent: null, start: 1, runs: 2 },
  { level: 2, parent: 5, start: 1, runs: 0 },
];
const LEVELS = NODES.map((node) => node.level);
/** A ring that writes only its mission's name, with nothing looked at and nothing drawn over it. */
const NO_TEXTS: RingTexts = { mission: { width: 60, height: 18 }, best: null, names: [], changes: [], rings: [] };
const NOTHING_DRAWN: RingDrawn = { hovered: null, selected: null, starts: [], links: [], keys: [] };

const between = (angle: number, low: number, high: number) => {
  const turn = 2 * Math.PI;
  const offset = (value: number) => (((value - low) % turn) + turn) % turn;
  return offset(angle) <= offset(high) + 1e-9;
};

test("each configuration is on its level's ring, the rings inside the mission's, the middle inside the first", () => {
  const layout = ringLayout(NODES, 800, 700);

  expect(layout.rings).toHaveLength(3);
  for (let index = 1; index < layout.rings.length; index += 1) expect(layout.rings[index]!).toBeGreaterThan(layout.rings[index - 1]!);
  expect(layout.middle).toBeLessThan(layout.rings[0]!);
  expect(layout.rings.at(-1)!).toBeLessThan(layout.outer);
  expect(layout.outer).toBeLessThanOrEqual(350);
  layout.dots.forEach((dot, index) => {
    expect(Math.hypot(dot.x - layout.cx, dot.y - layout.cy)).toBeCloseTo(layout.rings[NODES[index]!.level - 1]!, 6);
    expect(Math.atan2(dot.y - layout.cy, dot.x - layout.cx)).toBeCloseTo(dot.angle > Math.PI ? dot.angle - 2 * Math.PI : dot.angle, 6);
  });
});

test("a configuration sits between those that grew from it, the first starting point to the left, no two dots touch", () => {
  const layout = ringLayout(NODES, 800, 700);
  const angle = (index: number) => layout.dots[index]!.angle;

  expect(Math.cos(angle(0))).toBeCloseTo(-1, 6);
  const [low, high] = [angle(1), angle(2)].sort((a, b) => a - b) as [number, number];
  expect(between(angle(0), low, high) || between(angle(0), high, low)).toBe(true);
  layout.dots.forEach((dot, index) => layout.dots.slice(index + 1).forEach((other) => {
    expect(Math.hypot(dot.x - other.x, dot.y - other.y)).toBeGreaterThan(dot.r + other.r);
  }));
});

test("a link between two dots of one ring runs along it the short way; between rings, straight", () => {
  const layout = ringLayout(NODES, 800, 700);

  const along = linkShape(layout, 1, 2, LEVELS);
  const radius = layout.rings[1]!;
  const arc = /^M([-\d.e]+),([-\d.e]+) A([-\d.e]+),([-\d.e]+) 0 0 [01] ([-\d.e]+),([-\d.e]+)$/.exec(along.d);
  expect(arc).not.toBeNull();
  expect(Number(arc![3])).toBeCloseTo(radius, 6);
  for (const [x, y] of [[arc![1], arc![2]], [arc![5], arc![6]]]) {
    expect(Math.hypot(Number(x) - layout.cx, Number(y) - layout.cy)).toBeCloseTo(radius, 4);
  }
  expect(Math.hypot(along.middle.x - layout.cx, along.middle.y - layout.cy)).toBeCloseTo(radius, 4);

  const out = linkShape(layout, 0, 1, LEVELS);
  expect(out.d).toMatch(/^M[-\d.e]+,[-\d.e]+ L[-\d.e]+,[-\d.e]+$/);
  // Its arrowhead points at the dot it goes to.
  const [to, from] = [layout.dots[1]!, layout.dots[0]!];
  const towards = (to.x - from.x) * out.tip.ux + (to.y - from.y) * out.tip.uy;
  expect(towards).toBeGreaterThan(0);
});

test("words go where they cover no dot, nothing written by a dot and no other words, when there is room", () => {
  const layout = ringLayout(NODES, 800, 700);
  const blocked = [{ x: layout.dots[0]!.x - 30, y: layout.dots[0]!.y + 20, width: 60, height: 14 }];
  const labels = [[0, 1], [0, 2], [1, 3], [2, 4], [5, 6], [1, 2]].map(([from, to], link) => ({
    link, middle: linkShape(layout, from!, to!, LEVELS).middle, width: 120, height: 15,
  }));

  const boxes = [...placeRingTexts(layout, { ...NO_TEXTS, changes: labels }, { ...NOTHING_DRAWN, keys: blocked }, { width: 800, height: 700 }).changes.values()];

  expect(boxes).toHaveLength(labels.length);
  const overlap = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  boxes.forEach((box, index) => {
    for (const dot of layout.dots) {
      expect(overlap(box, { x: dot.x - dot.r, y: dot.y - dot.r, width: 2 * dot.r, height: 2 * dot.r })).toBe(false);
    }
    for (const other of [...blocked, ...boxes.slice(index + 1)]) expect(overlap(box, other)).toBe(false);
  });
});

test("a dot's name is written clear of every dot and of the names before it; with no room it gives way, the one looked at choosing first", () => {
  // Many configurations on few rings in a small drawing: crowded.
  const crowded: RingNode[] = [{ level: 1, parent: null, start: 0, runs: 3 },
    ...Array.from({ length: 30 }, (_, index) => ({ level: 2 + (index % 3), parent: 0, start: 0, runs: 3 }))];
  const layout = ringLayout(crowded, 300, 260);
  const names = crowded.map((_, index) => ({ dot: index, width: 30, height: 13 }));
  const placed = (hovered: number | null) => placeRingTexts(layout, { ...NO_TEXTS, names }, { ...NOTHING_DRAWN, hovered }, { width: 300, height: 260 }).names;

  const places = placed(7);

  const overlap = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  const written = [...places.entries()];
  // With no room while others choose before it; hovered, it chooses first.
  expect(placed(null).has(7)).toBe(false);
  expect(places.has(7)).toBe(true);
  expect(written.length).toBeLessThan(crowded.length);
  written.forEach(([, box], at) => {
    for (const dot of layout.dots) expect(overlap(box, { x: dot.x - dot.r, y: dot.y - dot.r, width: 2 * dot.r, height: 2 * dot.r })).toBe(false);
    for (const [, other] of written.slice(0, at)) expect(overlap(box, other)).toBe(false);
  });
});

test("dots on neighbouring rings do not overlap, however many rings there are", () => {
  const deep: RingNode[] = Array.from({ length: 9 }, (_, index) => ({ level: index + 1, parent: index === 0 ? null : index - 1, start: 0, runs: 6 }));
  const layout = ringLayout(deep, 420, 380);
  layout.dots.forEach((dot, index) => {
    for (const other of layout.dots.slice(index + 1)) expect(Math.hypot(dot.x - other.x, dot.y - other.y)).toBeGreaterThan(dot.r + other.r);
  });
});

test("words by a link at the drawing's edge are written inside it, when there is room", () => {
  const layout = ringLayout(NODES, 800, 700);
  const edge = { x: 4, y: 350, nx: 1, ny: 0 };
  const box = placeRingTexts(layout, { ...NO_TEXTS, changes: [{ link: 0, middle: edge, width: 160, height: 15 }] }, NOTHING_DRAWN, { width: 800, height: 700 }).changes.get(0);

  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(800);
});

// -- every text at once ---------------------------------------------------------------------------

// As the stress lab's: one starting point grown wide to level 4, a second with two of its own; the best deep in the first.
const CROWDED: RingNode[] = [
  { level: 1, parent: null, start: 0, runs: 3 },
  ...Array.from({ length: 9 }, () => ({ level: 2, parent: 0, start: 0, runs: 2 })),
  ...Array.from({ length: 9 }, (_, index) => ({ level: 3, parent: 1 + (index % 5), start: 0, runs: index % 3 })),
  ...Array.from({ length: 3 }, (_, index) => ({ level: 4, parent: 10 + index, start: 0, runs: 1 })),
  { level: 1, parent: null, start: 1, runs: 2 }, { level: 2, parent: 22, start: 1, runs: 2 }, { level: 2, parent: 22, start: 1, runs: 6 },
];
/** The legend, as far as it reaches from the drawing's bottom left corner. */
const LEGEND = { width: 282, height: 132 };

/** A ring as the overview draws one, `best` its best: a link from each configuration to the one it grew from and
 * between neighbours grown from one, the path to the best along those it grew from, the legend in its corner; and
 * `written(hovered)`: every text it asks for with that dot hovered (its links' changes with it), and where each is. */
function drawnRing(nodes: readonly RingNode[], best: number, width: number, ringHeight: number) {
  const height = heightWithKeys(width, ringHeight, { left: LEGEND });
  const layout = ringLayout(nodes, width, ringHeight);
  const levels = nodes.map((node) => node.level);
  const grown = nodes.flatMap((node, index) => (node.parent === null ? [] : [[node.parent, index] as const]));
  const beside = nodes.flatMap((node, index) => {
    const next = nodes.findIndex((other, at) => at > index && other.level === node.level && other.parent === node.parent);
    return node.parent === null || next < 0 ? [] : [[index, next] as const];
  });
  const pairs = [...grown, ...beside];
  const shapes = pairs.map(([from, to]) => linkShape(layout, from, to, levels));
  const onPath = new Set<number>();
  for (let at = best; nodes[at]!.parent !== null; at = nodes[at]!.parent!) onPath.add(grown.findIndex(([, to]) => to === at));
  const starts = nodes.flatMap((node, index) => (node.parent === null ? [index] : []));
  const keys = [{ x: 0, y: height - LEGEND.height, ...LEGEND }];
  const written = (hovered: number | null) => {
    const texts: RingTexts = {
      mission: { width: 56, height: 18 },
      best: { dot: best, width: 46, height: 15 },
      // `A12 #3 #4`; a starting dot's file under its name, or where the two have no room its name alone.
      names: nodes.map((node, dot) => (node.parent === null ? { dot, width: 70, height: 27, alone: { width: 50, height: 13 } }
        : { dot, width: 32 + (dot % 3) * 18, height: 13 })),
      changes: pairs.flatMap((ends, link) => (ends.some((end) => end === hovered) ? [{ link, middle: shapes[link]!.middle, width: 72 + (link % 4) * 24, height: 15 }] : [])),
      rings: layout.rings.map((_, ring) => ({ width: ring === 0 ? 64 : 16, height: 12 })),
    };
    const drawn: RingDrawn = { hovered, selected: best, starts, keys, links: shapes.map((shape, link) => ({ shape, path: onPath.has(link) })) };
    return { texts, places: placeRingTexts(layout, texts, drawn, { width, height }) };
  };
  return { layout, width, height, keys, path: shapes.filter((_, link) => onPath.has(link)), written };
}

/** What is wrong with the texts `ring` writes with `hovered` hovered: two over each other, one over a dot, the
 * middle or a key, one past the drawing's edge; a name with no ground of its own past the mission's ring, or the
 * path to the best through it. None: nothing. */
function faults(ring: ReturnType<typeof drawnRing>, hovered: number | null): string[] {
  const { layout } = ring;
  const { places } = ring.written(hovered);
  const texts: [string, Box, boolean][] = [
    ["mission", places.mission, true], ...(places.best ? [["best", places.best, false] as [string, Box, boolean]] : []),
    ...[...places.names].map(([dot, box]): [string, Box, boolean] => [`name ${dot}`, box, false]),
    ...[...places.changes].map(([link, box]): [string, Box, boolean] => [`change ${link}`, box, true]),
    ...[...places.rings].map(([at, box]): [string, Box, boolean] => [`ring ${at}`, box, false]),
  ];
  const overlap = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  const round = (x: number, y: number, r: number): Box => ({ x: x - r, y: y - r, width: 2 * r, height: 2 * r });
  const inside = (box: Box, x: number, y: number) => x > box.x && x < box.x + box.width && y > box.y && y < box.y + box.height;
  // Points a pixel apart along each line a name keeps off.
  const along = (points: readonly { x: number; y: number }[]) => points.slice(1).flatMap((to, index) => {
    const from = points[index]!;
    const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y)));
    return Array.from({ length: steps + 1 }, (_, step) => ({ x: from.x + ((to.x - from.x) * step) / steps, y: from.y + ((to.y - from.y) * step) / steps }));
  });
  const path = ring.path.map((shape) => along(shape.points));
  const corners = (box: Box) => [box.x, box.x + box.width].flatMap((x) => [box.y, box.y + box.height].map((y) => ({ x, y })));
  const found: string[] = [];
  texts.forEach(([name, box, grounded], index) => {
    for (const [other, its] of texts.slice(index + 1)) if (overlap(box, its)) found.push(`${name} over ${other}`);
    layout.dots.forEach((dot, at) => { if (overlap(box, round(dot.x, dot.y, dot.r))) found.push(`${name} over dot ${at}`); });
    if (overlap(box, round(layout.cx, layout.cy, layout.middle))) found.push(`${name} over the middle`);
    if (ring.keys.some((key) => overlap(box, key))) found.push(`${name} over a key`);
    if (box.x < 0 || box.y < 0 || box.x + box.width > ring.width || box.y + box.height > ring.height) found.push(`${name} past the edge`);
    if (!grounded && corners(box).some((corner) => Math.hypot(corner.x - layout.cx, corner.y - layout.cy) > layout.outer)) found.push(`${name} past the mission's ring`);
    if (!grounded && path.some((line) => line.some((point) => inside(box, point.x, point.y)))) found.push(`the path through ${name}`);
  });
  return found.map((fault) => `hovered ${hovered}: ${fault}`);
}

test("on a small ring every text is written, at rest and with any dot hovered, none over another or a dot, the path to the best through none", () => {
  const ring = drawnRing(NODES, 4, 800, 700);

  for (const hovered of [null, ...NODES.map((_, index) => index)]) {
    expect(faults(ring, hovered)).toEqual([]);
    const { texts, places } = ring.written(hovered);
    expect(places.best).not.toBeNull();
    expect([...places.names.keys()].sort((a, b) => a - b)).toEqual(NODES.map((_, index) => index));
    expect(places.rings.size).toBe(3);
    expect([...places.changes.keys()]).toEqual(texts.changes.map((change) => change.link));
  }
  // The hovered dot's links' changes: only then.
  expect(ring.written(null).texts.changes).toHaveLength(0);
  expect(ring.written(0).places.changes.size).toBeGreaterThan(1);
});

test("on a crowded ring no text is written over another or a dot, nor the path to the best through one, at rest or with any dot hovered; what has no room is left out", () => {
  // As narrow as the configurations' panel gets, and as it is first shown.
  for (const [width, ringHeight] of [[560, 520], [805, 692]] as const) {
    const ring = drawnRing(CROWDED, 19, width, ringHeight);
    let [asked, written, changes] = [0, 0, 0];
    const unnamed: number[] = [];
    for (const hovered of [null, ...CROWDED.map((_, index) => index)]) {
      expect(faults(ring, hovered)).toEqual([]);
      const { texts, places } = ring.written(hovered);
      if (hovered !== null && !places.names.has(hovered)) unnamed.push(hovered);
      asked += texts.names.length + texts.changes.length + texts.rings.length;
      written += places.names.size + places.changes.size + places.rings.size;
      changes += places.changes.size;
    }
    // Most of it has room, not all; changes are written.
    expect(written).toBeLessThan(asked);
    expect(written).toBeGreaterThan(asked / 2);
    expect(changes).toBeGreaterThan(CROWDED.length);
    // The hovered dot chooses before the others: here it is named every time.
    expect(unnamed).toEqual([]);
  }
});

test("a starting dot's name is written with its file under it, or alone where the two have no room", () => {
  const layout = ringLayout(NODES, 800, 700);
  const drawing = { width: 800, height: 700 };
  const names = [{ dot: 0, width: 70, height: 27, alone: { width: 50, height: 13 } }];
  const both = placeRingTexts(layout, { ...NO_TEXTS, names }, NOTHING_DRAWN, drawing).names.get(0)!;
  expect(both).toMatchObject({ width: 70, height: 27 });
  // All taken but a slot one line high, where the name's own line was.
  const keys = [{ x: 0, y: 0, width: 800, height: both.y - 1 }, { x: 0, y: both.y + 14, width: 800, height: 700 - both.y - 14 }];

  const alone = placeRingTexts(layout, { ...NO_TEXTS, names }, { ...NOTHING_DRAWN, keys }, drawing).names.get(0);

  expect(alone).toEqual({ x: layout.dots[0]!.x - 25, y: both.y, width: 50, height: 13 });
});

test("a ring's name moves round its ring to where it is free, and is left out when nowhere is", () => {
  const layout = ringLayout(NODES, 800, 700);
  const rings = layout.rings.map(() => ({ width: 30, height: 12 }));
  const drawing = { width: 800, height: 700 };
  const centre = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
  const free = placeRingTexts(layout, { ...NO_TEXTS, rings }, NOTHING_DRAWN, drawing).rings;
  // Where the first ring's name is when nothing is in its way: taken now.
  const taken = { x: free.get(0)!.x - 4, y: free.get(0)!.y - 4, width: 38, height: 20 };

  const moved = placeRingTexts(layout, { ...NO_TEXTS, rings }, { ...NOTHING_DRAWN, keys: [taken] }, drawing).rings;

  expect(Math.hypot(centre(moved.get(0)!).x - layout.cx, centre(moved.get(0)!).y - layout.cy)).toBeCloseTo(layout.rings[0]!, 6);
  expect(centre(moved.get(0)!)).not.toEqual(centre(free.get(0)!));
  expect(moved.get(1)).toEqual(free.get(1));
  // The whole drawing taken: none is written.
  expect(placeRingTexts(layout, { ...NO_TEXTS, rings }, { ...NOTHING_DRAWN, keys: [{ x: 0, y: 0, ...drawing }] }, drawing).rings.size).toBe(0);
});

test("a link's points follow its line from its start to its tip, along its ring the short way", () => {
  const layout = ringLayout(NODES, 800, 700);
  const near = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

  const along = linkShape(layout, 1, 2, LEVELS);
  const [startX, startY] = /^M([-\d.e]+),([-\d.e]+) /.exec(along.d)!.slice(1).map(Number);
  expect(near(along.points[0]!, { x: startX!, y: startY! })).toBeLessThan(1e-6);
  expect(near(along.points.at(-1)!, along.tip)).toBeLessThan(1e-6);
  for (const point of along.points) expect(Math.hypot(point.x - layout.cx, point.y - layout.cy)).toBeCloseTo(layout.rings[1]!, 6);
  // Closely: no two of them far apart. The short way round: no further than from dot to dot along the ring.
  along.points.slice(1).forEach((point, index) => expect(near(point, along.points[index]!)).toBeLessThan(12));
  expect(along.points.slice(1).reduce((sum, point, index) => sum + near(point, along.points[index]!), 0)).toBeLessThan(along.length);

  const straight = linkShape(layout, 0, 1, LEVELS);
  expect(straight.points).toHaveLength(2);
  expect(near(straight.points[1]!, straight.tip)).toBeLessThan(1e-6);
});

test("a link's arrowhead stays outside the marks of the dot it arrives at, the selected one's too, and its line ends at the head's back", () => {
  const layout = ringLayout(NODES, 800, 700);
  const numbers = (path: string) => [...path.matchAll(/(-?[\d.]+(?:e-?\d+)?),(-?[\d.]+(?:e-?\d+)?)/g)].map((found) => ({ x: Number(found[1]), y: Number(found[2]) }));
  const far = (point: { x: number; y: number }, dot: number) => Math.hypot(point.x - layout.dots[dot]!.x, point.y - layout.dots[dot]!.y);

  // Along a ring and between rings; nothing selected, the dot arrived at, the dot left.
  for (const [from, to] of [[1, 2], [2, 1], [0, 1], [1, 3], [5, 6]] as const) {
    for (const selected of [null, to, from]) {
      const shape = linkShape(layout, from, to, LEVELS, { selected, head: true });
      const head = numbers(arrowhead(shape.tip));
      expect(head).toHaveLength(3);
      for (const corner of head) expect(far(corner, to)).toBeGreaterThan(marksEnd(layout.dots[to]!.r, selected === to));
      // The head points at its dot: its point is the nearest of it, where the link ends.
      expect(far(shape.tip, to)).toBeCloseTo(Math.min(...head.map((corner) => far(corner, to))), 6);
      // Its line: from outside the marks of the dot it leaves to the head's back, not through the head.
      const line = numbers(shape.d);
      const [start, end] = [line[0]!, line.at(-1)!];
      expect(far(start, from)).toBeGreaterThanOrEqual(marksEnd(layout.dots[from]!.r, selected === from) - 1e-6);
      expect(far(end, to)).toBeGreaterThan(far(shape.tip, to) + 1);
      const back = { x: (head[1]!.x + head[2]!.x) / 2, y: (head[1]!.y + head[2]!.y) / 2 };
      expect(Math.hypot(end.x - back.x, end.y - back.y)).toBeLessThan(0.5);
    }
  }
  // Selecting the dot a link arrives at moves its head out, past the ring round it.
  expect(far(linkShape(layout, 0, 1, LEVELS, { selected: 1, head: true }).tip, 1)).toBeGreaterThan(far(linkShape(layout, 0, 1, LEVELS, { head: true }).tip, 1));
  // With no head, the line itself ends at the marks.
  const bare = linkShape(layout, 0, 1, LEVELS);
  expect(far(numbers(bare.d).at(-1)!, 1)).toBeGreaterThanOrEqual(marksEnd(layout.dots[1]!.r, false) - 1e-6);
});

test("no name is written over an arrowhead, though it may be over a faint link with no place off them all", () => {
  const layout = ringLayout(NODES, 800, 700);
  const numbers = (path: string) => [...path.matchAll(/(-?[\d.]+(?:e-?\d+)?),(-?[\d.]+(?:e-?\d+)?)/g)].map((found) => ({ x: Number(found[1]), y: Number(found[2]) }));
  const mid = (a: { x: number; y: number }, b: { x: number; y: number }) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const within = (point: { x: number; y: number }, box: Box) => point.x > box.x && point.x < box.x + box.width && point.y > box.y && point.y < box.y + box.height;
  let written = 0;

  // Every other dot's link arrives at one dot, each with its head: lines all round it, and its name among them.
  for (const to of NODES.keys()) {
    const shapes = [...NODES.keys()].filter((from) => from !== to).map((from) => linkShape(layout, from, to, LEVELS, { head: true }));
    // Each head: its corners, its sides' middles and its own.
    const heads = shapes.flatMap((shape) => {
      const [point, left, right] = numbers(arrowhead(shape.tip)) as [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }];
      return [point, left, right, mid(point, left), mid(point, right), mid(left, right), mid(point, mid(left, right))];
    });
    for (const width of [40, 70, 100, 130]) {
      const place = placeRingTexts(layout, { ...NO_TEXTS, names: [{ dot: to, width, height: 13 }] },
        { ...NOTHING_DRAWN, links: shapes.map((shape) => ({ shape, path: false })) }, { width: 800, height: 700 }).names.get(to);
      if (!place) continue;
      written += 1;
      for (const part of heads) expect(within(part, place)).toBe(false);
    }
  }
  expect(written).toBeGreaterThan(0);
});

test("the drawing is as high as its ring where the keys fit beside it, and higher where the ring would run over one", () => {
  // Wide: the legend is clear of the ring in its corner.
  expect(heightWithKeys(1400, 700, { left: LEGEND })).toBe(700);
  expect(heightWithKeys(1400, 700, {})).toBe(700);
  // As wide as high: the ring would cross it. Higher, until its nearest corner is off the ring.
  const height = heightWithKeys(800, 700, { left: LEGEND });
  expect(height).toBeGreaterThan(700);
  const layout = ringLayout(NODES, 800, 700);
  expect(Math.hypot(LEGEND.width - layout.cx, height - LEGEND.height - layout.cy)).toBeGreaterThan(layout.outer);
  expect(Math.hypot(LEGEND.width - layout.cx, height - 12 - LEGEND.height - layout.cy)).toBeLessThan(layout.outer + 12);
  // A key in the other corner too: the higher of the two.
  expect(heightWithKeys(800, 700, { left: LEGEND, right: { width: 500, height: 200 } })).toBeGreaterThan(height);
});
