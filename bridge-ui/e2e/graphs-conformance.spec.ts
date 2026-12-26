// The graph renderer contract (`src/ui/graphs/renderers/renderer.ts`), checked on every adapter in a real
// browser: an adapter that passes can draw every graph in place of another. Run by
// src/tests/bridge/test_bridge_graphs_conformance.py, which builds the conformance page
// (`vite.lab.config.ts`) and gives its folder (LAB_DIR).
import { createServer, type Server } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

const folder = process.env.LAB_DIR ?? ".lab-build";
let server: Server;
let address = "";

test.beforeAll(async () => {
  const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
  server = createServer((request, response) => {
    const path = join(folder, (request.url ?? "/").split("?")[0] === "/" ? "graphs.html" : (request.url ?? "").split("?")[0]!);
    if (!existsSync(path)) { response.statusCode = 404; response.end(); return; }
    response.setHeader("content-type", types[extname(path)] ?? "application/octet-stream");
    // The bridge's own policy for scripts (`naavik.bridge.web.page_policy`), as for the figures' page.
    response.setHeader("content-security-policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    response.end(readFileSync(path));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  address = `http://127.0.0.1:${(server.address() as { port: number }).port}/graphs.html`;
});

test.afterAll(() => { server.close(); });

const troubles = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const found: string[] = [];
  troubles.set(page, found);
  page.on("pageerror", (error) => found.push(`error: ${error.message}`));
  page.on("console", (message) => { if (message.type() === "error") found.push(`console: ${message.text()}`); });
});
test.afterEach(({ page }) => { expect(troubles.get(page), "nothing went wrong in the page").toEqual([]); });

interface At { left: number; top: number }
interface RingAt extends At { radius: number }
interface Lab {
  adapters: string[]; scenes: string[]; available: boolean;
  hovered: (string | null)[]; selected: (string | null)[]; apart: (string | null)[]; opened: string[];
  mount: (adapter: string, again?: string, settled?: string) => Promise<void>;
  draw: (scene: string) => void;
  dotsOf: (scene: string) => { id: string; rings: string[] }[];
  whereIs: (id: string) => At | null;
  whereIsRing: (id: string) => RingAt | null;
  namesWritten: () => { text: string; of: "dot" | "ring"; id: string; curved: boolean; left: number; right: number; top: number; bottom: number }[];
  glowsDrawn: () => { id: string; left: number; top: number; radius: number; colours: string[] }[];
  glowsOf: (scene: string) => { id: string; glow: string[] | null; dimmed: boolean }[];
  colourAt: (left: number, top: number) => [number, number, number];
  forces: Record<string, number>;
  dispose: () => number;
  ringsOf: (scene: string) => { id: string; parent: string | null }[];
  linesDrawn: () => { source: string; target: string; points: At[] }[];
  lineSays: (scene: string, source: string, target: string) => string | null;
  drawing: { view: Record<string, (...args: unknown[]) => void>; places: () => Map<string, { x: number; y: number }> };
}

/** The drawing's size in the lab page. */
const WIDTH = 600;
const HEIGHT = 400;

async function opened(page: Page): Promise<string[]> {
  await page.goto(address);
  await page.waitForFunction(() => (window as unknown as { lab?: Lab }).lab !== undefined);
  return page.evaluate(() => (window as unknown as { lab: Lab }).lab.adapters);
}

const lab = <T,>(page: Page, act: (lab: Lab, ...args: string[]) => T, ...args: string[]) =>
  page.evaluate(([source, given]) => new Function("lab", "args", `return (${source})(lab, ...args)`)(
    (window as unknown as { lab: Lab }).lab, given), [act.toString(), args] as const) as Promise<Awaited<T>>;

const drawing = (page: Page) => page.locator("#lab > div").first();

/** Where `id` is once the dots have settled: the same twice, a moment apart. */
async function settled(page: Page, id: string): Promise<At> {
  let before: At | null = null;
  let now: At | null = null;
  await expect.poll(async () => {
    before = now;
    now = await lab(page, (it, name) => it.whereIs(name!), id);
    return before !== null && now !== null && Math.hypot(now.left - before.left, now.top - before.top) < 1;
  }, { intervals: [250], timeout: 20_000, message: `${id} settles` }).toBe(true);
  return now!;
}

const apart = (a: At, b: At) => Math.hypot(a.left - b.left, a.top - b.top);

/** Where every dot of `scene` is, once they have all settled. */
async function everyDot(page: Page, scene: string): Promise<Map<string, At>> {
  const ids = (await lab(page, (it, name) => it.dotsOf(name!), scene)).map((dot) => dot.id);
  for (const id of ids) await settled(page, id);
  return new Map(await Promise.all(ids.map(async (id) => [id, (await lab(page, (it, name) => it.whereIs(name!), id))!] as const)));
}

/** Where every dot of `scene` is once none moves: all read at once, a moment apart (quicker than `everyDot` for many). */
async function allSettled(page: Page, scene: string): Promise<Map<string, At>> {
  const read = () => lab(page, (it, name) => it.dotsOf(name!).map((dot) => [dot.id, it.whereIs(dot.id)!] as [string, At]), scene);
  let before: [string, At][] = [];
  let now: [string, At][] = [];
  await expect.poll(async () => {
    before = now;
    now = await read();
    return before.length === now.length
      && now.every(([, at], index) => Math.hypot(at.left - before[index]![1].left, at.top - before[index]![1].top) < 1);
  }, { intervals: [250], timeout: 30_000, message: `the dots of ${scene} settle` }).toBe(true);
  return new Map(now);
}

const inSight = (at: At) => at.left > 0 && at.left < WIDTH && at.top > 0 && at.top < HEIGHT;

test("every adapter draws every scene, each dot where it says", async ({ page }) => {
  for (const adapter of await opened(page)) {
    for (const scene of await lab(page, (it) => it.scenes)) {
      await lab(page, (it, name) => it.mount(name!), adapter);
      expect(await lab(page, (it) => it.available), adapter).toBe(true);
      const blank = await drawing(page).screenshot();
      await lab(page, (it, name) => it.draw(name!), scene);
      await expect.poll(async () => (await drawing(page).screenshot()).equals(blank), `${adapter} draws ${scene}`).toBe(false);
      const first = (await lab(page, (it, name) => it.dotsOf(name!), scene))[0]!.id;
      expect(inSight(await settled(page, first)), `${adapter}: ${first} is in the drawing`).toBe(true);
      expect(await lab(page, (it) => it.whereIs("nothing")), adapter).toBeNull();
      expect(await lab(page, (it) => it.whereIsRing("nothing")), adapter).toBeNull();
    }
  }
});

test("a dot drawn before stays where it was in the next scene, and a new one is placed", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!), adapter);
    await lab(page, (it) => it.draw("files"));
    const before = await settled(page, "optimizer");
    await lab(page, (it) => it.draw("searched"));
    expect(apart(await lab(page, (it) => it.whereIs("optimizer"))!, before), `${adapter} keeps the dot's place`).toBeLessThan(40);
    expect(await settled(page, "gone"), `${adapter} places the new dot`).not.toBeNull();
    await lab(page, (it) => it.drawing.view.relayout!());
    expect(await settled(page, "optimizer"), `${adapter} lays out again`).not.toBeNull();
  }
});

test("zooming spreads the dots about the middle, and reset brings them back", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!), adapter);
    await lab(page, (it) => it.draw("files"));
    const first = apart(await settled(page, "small"), await settled(page, "large"));
    await lab(page, (it) => it.drawing.view.zoomBy!(2));
    await expect.poll(async () => apart((await lab(page, (it) => it.whereIs("small")))!, (await lab(page, (it) => it.whereIs("large")))!) / first,
      `${adapter} zooms in`).toBeGreaterThan(1.6);
    await lab(page, (it) => it.drawing.view.reset!());
    await expect.poll(async () => apart((await lab(page, (it) => it.whereIs("small")))!, (await lab(page, (it) => it.whereIs("large")))!) / first,
      `${adapter} resets`).toBeLessThan(1.25);
    await lab(page, (it) => it.drawing.view.setForces!({ ...it.forces, repel: 400, lineLength: 120, centre: 0.05 }));
    await expect.poll(async () => apart((await lab(page, (it) => it.whereIs("small")))!, (await lab(page, (it) => it.whereIs("large")))!) / first,
      `${adapter} settles under the new forces`).toBeGreaterThan(1.3);
  }
});

test("the reader's hover, click and double-click are reported by dot, a click on nothing as none", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!), adapter);
    await lab(page, (it) => it.draw("files"));
    const at = await settled(page, "mission");
    const box = (await drawing(page).boundingBox())!;
    await page.mouse.move(box.x + at.left, box.y + at.top);
    await expect.poll(() => lab(page, (it) => it.hovered.at(-1)), `${adapter} reports the hovered dot`).toBe("mission");
    await page.mouse.move(box.x + 2, box.y + 2);
    await expect.poll(() => lab(page, (it) => it.hovered.at(-1)), `${adapter} reports leaving it`).toBeNull();
    const still = await settled(page, "mission");
    await page.mouse.click(box.x + still.left, box.y + still.top);
    await expect.poll(() => lab(page, (it) => it.selected.at(-1)), `${adapter} reports the clicked dot`).toBe("mission");
    await page.mouse.click(box.x + 2, box.y + 2);
    await expect.poll(() => lab(page, (it) => it.selected.at(-1)), `${adapter} reports a click on nothing`).toBeNull();
    const again = await settled(page, "mission");
    await page.mouse.dblclick(box.x + again.left, box.y + again.top);
    await expect.poll(() => lab(page, (it) => it.opened.at(-1)), `${adapter} reports the double-clicked dot`).toBe("mission");
  }
});

test("every dot is in sight once they settle, and again on asking after the reader zooms in", async ({ page }) => {
  for (const adapter of await opened(page)) {
    for (const scene of ["files", "ringed"]) {
      await lab(page, (it, name) => it.mount(name!), adapter);
      await lab(page, (it, name) => it.draw(name!), scene);
      const out = (places: Map<string, At>) => [...places].filter(([, at]) => !inSight(at)).map(([id]) => id);
      expect(out(await everyDot(page, scene)), `${adapter} follows the dots of ${scene} as they settle`).toEqual([]);
      await lab(page, (it) => it.drawing.view.zoomBy!(6));
      expect(out(await everyDot(page, scene)).length, `${adapter} zooms in on ${scene}`).toBeGreaterThan(0);
      await lab(page, (it) => it.drawing.view.reset!());
      expect(out(await everyDot(page, scene)), `${adapter} brings every dot of ${scene} in sight`).toEqual([]);
    }
  }
});

test("the reader pans from anywhere off the dots, and drags a dot with the pointer", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!), adapter);
    await lab(page, (it) => it.draw("files"));
    const box = (await drawing(page).boundingBox())!;
    const before = await everyDot(page, "files");
    await page.mouse.move(box.x + 4, box.y + HEIGHT - 4);
    await page.mouse.down();
    await page.mouse.move(box.x + 64, box.y + HEIGHT - 34, { steps: 6 });
    await page.mouse.up();
    for (const [id, at] of before) {
      const now = (await lab(page, (it, name) => it.whereIs(name!), id))!;
      expect(apart(now, { left: at.left + 60, top: at.top - 30 }), `${adapter} pans ${id} with the view`).toBeLessThan(2);
    }

    const held = await everyDot(page, "files");
    const from = held.get("optimizer")!;
    await page.mouse.move(box.x + from.left, box.y + from.top);
    await page.mouse.down();
    await page.mouse.move(box.x + from.left - 80, box.y + from.top + 20, { steps: 8 });
    const there = (await lab(page, (it) => it.whereIs("optimizer")))!;
    expect(apart(there, { left: from.left - 80, top: from.top + 20 }), `${adapter} keeps the dragged dot at the pointer`).toBeLessThan(3);
    await page.mouse.up();
    expect(apart((await lab(page, (it) => it.whereIs("mission")))!, held.get("mission")!), `${adapter} moves the dot, not the view`)
      .toBeLessThan(60);
  }
});

test("a ring holds its dots, one inside another lies inside it, rings apart are apart, and a dot in none is outside them", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!), adapter);
    await lab(page, (it) => it.draw("ringed"));
    const places = await everyDot(page, "ringed");
    const rings = new Map(await Promise.all(["vit", "vit/tuning", "bert"].map(async (id) =>
      [id, (await lab(page, (it, name) => it.whereIsRing(name!), id))!] as const)));
    for (const dot of await lab(page, (it) => it.dotsOf("ringed"))) {
      for (const [id, ring] of rings) {
        const inside = apart(places.get(dot.id)!, ring) < ring.radius;
        expect(inside, `${adapter}: ${dot.id} is ${dot.rings.includes(id) ? "inside" : "outside"} ring ${id}`).toBe(dot.rings.includes(id));
      }
    }
    const [vit, tuning, bert] = ["vit", "vit/tuning", "bert"].map((id) => rings.get(id)!);
    expect(apart(vit!, tuning!) + tuning!.radius, `${adapter}: tuning lies inside vit`).toBeLessThan(vit!.radius + 1);
    expect(apart(vit!, bert!), `${adapter}: vit and bert are apart`).toBeGreaterThan(vit!.radius + bert!.radius);
  }
});

/** The middle of the circle nearest `points` (least squares; three points: the circle through them). */
function middleOf(points: At[]): At {
  const n = points.length;
  const [mx, my] = [points.reduce((sum, at) => sum + at.left, 0) / n, points.reduce((sum, at) => sum + at.top, 0) / n];
  let [suu, svv, suv, suuu, svvv, suvv, svuu] = [0, 0, 0, 0, 0, 0, 0];
  for (const at of points) {
    const [u, v] = [at.left - mx, at.top - my];
    suu += u * u; svv += v * v; suv += u * v; suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  const [b1, b2] = [(suuu + suvv) / 2, (svvv + svuu) / 2];
  return { left: mx + (b1 * svv - b2 * suv) / det, top: my + (suu * b2 - suv * b1) / det };
}

/** How far apart the nearest and furthest of `distances` are, as a share of their mean. */
const unevenness = (distances: number[]) =>
  (Math.max(...distances) - Math.min(...distances)) / (distances.reduce((sum, each) => sum + each, 0) / distances.length);

test("with tiers, what a ring holds goes round its first tier: a lone one in the middle, the next tier at one distance from it",
  async ({ page }) => {
    for (const adapter of await opened(page)) {
      await lab(page, (it, name) => it.mount(name!), adapter);
      await lab(page, (it) => it.draw("rowed"));
      const places = await allSettled(page, "rowed");
      const dots = await lab(page, (it) => it.dotsOf("rowed"));
      for (const mission of ["vit/m0", "vit/m1", "vit/m2"]) {
        const launches = await Promise.all(["l0", "l1"].map(async (each) => (await lab(page, (it, name) => it.whereIsRing(name!), `${mission}/${each}`))!));
        expect(unevenness(launches.map((ring) => apart(ring, places.get(mission)!))), `${adapter}: ${mission}'s launch rings at one distance from it`)
          .toBeLessThan(0.1);
        for (const launch of ["l0", "l1"].map((each) => `${mission}/${each}`)) {
          const experiments = dots.filter((dot) => dot.tier === 5 && dot.rings.at(-1) === launch).map((dot) => places.get(dot.id)!);
          expect(unevenness(experiments.map((at) => apart(at, places.get(launch)!))), `${adapter}: ${launch}'s experiments at one distance from it`)
            .toBeLessThan(0.15);
        }
      }
    }
  });

test("with tiers, a ring's tiers lie on circles round one middle, each further out than the one before", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!), adapter);
    await lab(page, (it) => it.draw("rowed"));
    const places = await allSettled(page, "rowed");
    const dots = await lab(page, (it) => it.dotsOf("rowed"));
    const own = (tier: number) => dots.filter((dot) => dot.rings.length === 1 && dot.tier === tier).map((dot) => places.get(dot.id)!);
    const components = own(1);
    const middle = middleOf(components);
    const out = (points: At[]) => points.map((at) => apart(at, middle));
    const missions = ["vit/m0", "vit/m1", "vit/m2"].map((id) => places.get(id)!);
    expect(Math.max(...out(components)), `${adapter}: every shared component nearer the middle than every session`)
      .toBeLessThan(Math.min(...out(own(2))));
    expect(Math.max(...out(own(2))), `${adapter}: every session nearer the middle than every mission`).toBeLessThan(Math.min(...out(missions)));
    expect(unevenness(out(missions)), `${adapter}: the missions at one distance from the middle`).toBeLessThan(0.1);
  }
});

test("with tiers and no rings, the graph is one set of circles round one middle, each launch's experiments together",
  async ({ page }) => {
    for (const adapter of await opened(page)) {
      await lab(page, (it, name) => it.mount(name!), adapter);
      await lab(page, (it) => it.draw("manyExperiments"));
      const places = await allSettled(page, "manyExperiments");
      const dots = await lab(page, (it) => it.dotsOf("manyExperiments"));
      const of = (tier: number) => dots.filter((dot) => dot.tier === tier).map((dot) => dot.id);
      const middle = middleOf(of(3).map((id) => places.get(id)!));
      const out = (ids: string[]) => ids.map((id) => apart(places.get(id)!, middle));
      expect(Math.max(...out(of(3))), `${adapter}: every mission nearer the middle than every launch`).toBeLessThan(Math.min(...out(of(4))));
      expect(Math.max(...out(of(4))), `${adapter}: every launch nearer the middle than every experiment`).toBeLessThan(Math.min(...out(of(5))));
      // Round the middle, a launch's experiments lie together: two launches' overlap by less than one experiment's share of
      // the turn (where the close circles of a crowded tier meet, neighbours a circle apart may swap by a hair).
      const turn = (id: string) => Math.atan2(places.get(id)!.top - middle.top, places.get(id)!.left - middle.left);
      const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));
      const families = new Map<string, string[]>();
      for (const id of of(5)) {
        const launch = id.split("/").slice(0, 2).join("/");
        families.set(launch, [...(families.get(launch) ?? []), id]);
      }
      // Each family's middle turn, and how far its experiments go either side of it.
      const arcs = [...families].map(([launch, ids]) => {
        const at = Math.atan2(ids.reduce((sum, id) => sum + Math.sin(turn(id)), 0), ids.reduce((sum, id) => sum + Math.cos(turn(id)), 0));
        const off = ids.map((id) => wrap(turn(id) - at));
        return { launch, at, lo: Math.min(...off), hi: Math.max(...off) };
      });
      const share = (2 * Math.PI) / of(5).length;
      arcs.forEach((one, index) => {
        for (const other of arcs.slice(index + 1)) {
          const between = wrap(other.at - one.at);
          const overlap = between > 0 ? one.hi - (between + other.lo) : between + other.hi - one.lo;
          expect(overlap, `${adapter}: ${one.launch}'s and ${other.launch}'s experiments apart round the middle`).toBeLessThan(share);
        }
      });
    }
  });

test("with tiers, a launch made straight from a session lies on the circle just past the sessions, with the missions, ringed or not",
  async ({ page }) => {
    for (const adapter of await opened(page)) {
      for (const scene of ["ownLaunch", "ownLaunchUnringed"]) {
        await lab(page, (it, name) => it.mount(name!), adapter);
        await lab(page, (it, name) => it.draw(name!), scene);
        const places = await allSettled(page, scene);
        const dots = await lab(page, (it, name) => it.dotsOf(name!), scene);
        const middle = middleOf(dots.filter((dot) => dot.tier === 2).map((dot) => places.get(dot.id)!));
        const missions = dots.filter((dot) => dot.tier === 3).map((dot) => apart(places.get(dot.id)!, middle));
        const mean = missions.reduce((sum, each) => sum + each, 0) / missions.length;
        const own = apart(places.get("vit/session-9.yaml/l")!, middle);
        expect(Math.abs(own - mean) / mean, `${adapter}: ${scene}'s own launch as far out as the missions`).toBeLessThan(0.15);
      }
    }
  });

test("with tiers, a mission's ring with nothing above it in its campaign (its file gone) lies with the missions, not past them",
  async ({ page }) => {
    for (const adapter of await opened(page)) {
      await lab(page, (it, name) => it.mount(name!), adapter);
      await lab(page, (it) => it.draw("goneMission"));
      const places = await allSettled(page, "goneMission");
      const dots = await lab(page, (it) => it.dotsOf("goneMission"));
      const middle = middleOf(dots.filter((dot) => dot.tier === 2).map((dot) => places.get(dot.id)!));
      const missions = dots.filter((dot) => dot.tier === 3).map((dot) => apart(places.get(dot.id)!, middle));
      const mean = missions.reduce((sum, each) => sum + each, 0) / missions.length;
      const gone = apart((await lab(page, (it) => it.whereIsRing("vit/gone.yaml")))!, middle);
      expect(Math.abs(gone - mean) / mean, `${adapter}: the gone mission's ring as far out as the missions`).toBeLessThan(0.15);
    }
  });

test("with tiers, no ring overlaps another unless it is inside it, in a crowded campaign", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!), adapter);
    await lab(page, (it) => it.draw("crowdedCampaign"));
    await allSettled(page, "crowdedCampaign");
    const dots = await lab(page, (it) => it.dotsOf("crowdedCampaign"));
    const parent = new Map(dots.flatMap((dot) => dot.rings.map((ring, at) => [ring, dot.rings[at - 1] ?? null] as const)));
    const holds = (outer: string, ring: string) => {
      for (let up = parent.get(ring); up; up = parent.get(up)) if (up === outer) return true;
      return false;
    };
    const ids = [...parent.keys()];
    const rings = new Map(await Promise.all(ids.map(async (id) => [id, (await lab(page, (it, name) => it.whereIsRing(name!), id))!] as const)));
    ids.forEach((one, at) => {
      for (const other of ids.slice(at + 1)) {
        if (holds(one, other) || holds(other, one)) continue;
        const [a, b] = [rings.get(one)!, rings.get(other)!];
        expect(apart(a, b), `${adapter}: ${one} and ${other} do not overlap`).toBeGreaterThanOrEqual(a.radius + b.radius - 1);
      }
    });
  }
});

test("with tiers, a graph lands the same way each time", async ({ page }) => {
  for (const adapter of await opened(page)) {
    const drawn = async () => {
      await lab(page, (it, name) => it.mount(name!), adapter);
      await lab(page, (it) => it.draw("crowdedCampaign"));
      return allSettled(page, "crowdedCampaign");
    };
    const first = await drawn();
    const second = await drawn();
    for (const [id, at] of first) expect(apart(at, second.get(id)!), `${adapter}: ${id} where it was`).toBeLessThan(1);
  }
});

test("with tiers, a dot dragged off its circle comes back to it", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!), adapter);
    await lab(page, (it) => it.draw("rowed"));
    const before = await allSettled(page, "rowed");
    const [launch, dragged] = ["vit/m1/l0", "vit/m1/l0/e1"];
    const box = (await drawing(page).boundingBox())!;
    const from = before.get(dragged)!;
    await page.mouse.move(box.x + from.left, box.y + from.top);
    await page.mouse.down();
    await page.mouse.move(box.x + from.left + 40, box.y + from.top + 30, { steps: 8 });
    await page.mouse.up();
    const after = await allSettled(page, "rowed");
    const siblings = ["vit/m1/l0/e0", "vit/m1/l0/e2"].map((id) => apart(after.get(id)!, after.get(launch)!));
    expect(unevenness([...siblings, apart(after.get(dragged)!, after.get(launch)!)]), `${adapter}: ${dragged} back at its siblings' distance from ${launch}`)
      .toBeLessThan(0.15);
  }
});

test("with tiers, a dot let go glides back to its place: never a jump, never past it, most of the way in no less than half a second", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!), adapter);
    await lab(page, (it) => it.draw("rowed"));
    const dragged = "vit/m1/l0/e1";
    const home = (await allSettled(page, "rowed")).get(dragged)!;
    const box = (await drawing(page).boundingBox())!;
    await page.mouse.move(box.x + home.left, box.y + home.top);
    await page.mouse.down();
    await page.mouse.move(box.x + home.left + 80, box.y + home.top + 60, { steps: 8 });
    await page.waitForTimeout(600);
    // Where it is every frame from the moment it is let go, for 2.5 s.
    const watching = page.evaluate((id) => new Promise<[number, At][]>((resolve) => {
      const seen: [number, At][] = [];
      const began = performance.now();
      const look = () => {
        seen.push([performance.now() - began, (window as unknown as { lab: Lab }).lab.whereIs(id)!]);
        if (performance.now() - began < 2500) requestAnimationFrame(look); else resolve(seen);
      };
      requestAnimationFrame(look);
    }), dragged);
    await page.mouse.up();
    const off = (await watching).map(([when, at]) => [when, apart(at, home)] as const);
    const from = off[0]![1];
    expect(from, `${adapter}: ${dragged} was carried off`).toBeGreaterThan(60);
    const steps = off.slice(1).map(([, now], at) => off[at]![1] - now);
    expect(Math.max(...steps) / from, `${adapter}: no frame takes it more than a share of the way`).toBeLessThan(0.08);
    expect(Math.min(...steps), `${adapter}: it only ever comes nearer (never past its place and back)`).toBeGreaterThan(-0.5);
    const mostly = off.find(([, now]) => now <= from * 0.1)?.[0];
    expect(mostly, `${adapter}: most of the way back, in time`).toBeDefined();
    expect(mostly!, `${adapter}: most of the way back, not at once`).toBeGreaterThan(450);
    expect(off.at(-1)![1], `${adapter}: back at its place`).toBeLessThan(2);
  }
});

test("with tiers, a ring dragged into another pushes it aside, and both go back when let go", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!), adapter);
    await lab(page, (it) => it.draw("rowed"));
    const before = await allSettled(page, "rowed");
    const [held, other] = [(await lab(page, (it) => it.whereIsRing("vit/m0")))!, (await lab(page, (it) => it.whereIsRing("vit/m1")))!];
    // Held by its outline where it is clearest of dots, then carried most of the way to the other's middle.
    const dots = [...before.values()];
    const rim = Array.from({ length: 36 }, (_, at) => (at * Math.PI) / 18)
      .map((turn) => ({ left: held.left + Math.cos(turn) * held.radius, top: held.top + Math.sin(turn) * held.radius }))
      .map((at) => ({ at, clear: Math.min(...dots.map((dot) => apart(dot, at))) }))
      .sort((a, b) => b.clear - a.clear)[0]!.at;
    const box = (await drawing(page).boundingBox())!;
    const [dx, dy] = [(other.left - held.left) * 0.6, (other.top - held.top) * 0.6];
    await page.mouse.move(box.x + rim.left, box.y + rim.top);
    await page.mouse.down();
    await page.mouse.move(box.x + rim.left + dx, box.y + rim.top + dy, { steps: 10 });
    await page.waitForTimeout(800);
    const pushed = apart((await lab(page, (it) => it.whereIs("vit/m1")))!, before.get("vit/m1")!);
    expect(pushed, `${adapter}: the ring dragged into vit/m1 pushes it aside`).toBeGreaterThan(10);
    await page.mouse.up();
    const after = await allSettled(page, "rowed");
    for (const id of ["vit/m0", "vit/m1", "vit/m2", "vit/m1/l0/e1", "session-0"]) {
      expect(apart(after.get(id)!, before.get(id)!), `${adapter}: ${id} back where it was`).toBeLessThan(6);
    }
  }
});

test("tiers switched on move the dots onto circles in the same drawing", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!), adapter);
    await lab(page, (it) => it.draw("rowedUntiered"));
    const before = await allSettled(page, "rowedUntiered");
    await lab(page, (it) => it.draw("rowed"));
    const circles = await allSettled(page, "rowed");
    expect([...before].filter(([id, at]) => apart(at, circles.get(id)!) > 10).length, `${adapter}: the dots moved`).toBeGreaterThan(before.size / 2);
    const launches = await Promise.all(["l0", "l1"].map(async (each) => (await lab(page, (it, name) => it.whereIsRing(name!), `vit/m0/${each}`))!));
    expect(unevenness(launches.map((ring) => apart(ring, circles.get("vit/m0")!))), `${adapter}: vit/m0's launch rings round it`).toBeLessThan(0.1);
  }
});

test("with tiers, tiers or rings switched on in one drawing move the dots once: never away from where they come to rest",
  async ({ page }) => {
    for (const adapter of await opened(page)) {
      await lab(page, (it, name) => it.mount(name!), adapter);
      if (!(await lab(page, (it) => it.available))) continue;
      for (const [before, after] of [["rowedUntiered", "rowed"], ["crowdedCampaignUnringed", "crowdedCampaign"]] as const) {
        await lab(page, (it, name) => it.draw(name!), before);
        await allSettled(page, before);
        // Every dot's place in the layout (not on screen: the view may follow them) each frame, from the change till
        // 30 frames in a row move none.
        const frames = await page.evaluate((name) => new Promise<[number, number][][]>((resolve) => {
          const it = (window as unknown as { lab: Lab }).lab;
          it.draw(name);
          const ids = it.dotsOf(name).map((dot) => dot.id);
          const found: [number, number][][] = [];
          let still = 0;
          const frame = () => {
            const places = it.drawing.places();
            const now = ids.map((id) => { const at = places.get(id); return [at?.x ?? 0, at?.y ?? 0] as [number, number]; });
            const was = found.at(-1);
            const moved = was ? Math.max(...now.map(([x, y], at) => Math.hypot(x - was[at]![0], y - was[at]![1]))) : Infinity;
            found.push(now);
            still = moved < 0.001 ? still + 1 : 0;
            if (still >= 30 || found.length > 1500) resolve(found);
            else requestAnimationFrame(frame);
          };
          requestAnimationFrame(frame);
        }), after);
        expect(frames.length, `${adapter}: ${after} comes to rest`).toBeLessThan(1500);
        const rest = frames.at(-1)!;
        const off = frames.map((places) => places.reduce((sum, [x, y], at) => sum + Math.hypot(x - rest[at]![0], y - rest[at]![1]), 0) / places.length);
        let lowest = Infinity;
        let back = 0;
        for (const each of off) { lowest = Math.min(lowest, each); back = Math.max(back, each - lowest); }
        expect(back, `${adapter}: ${after}'s dots head away from their rest by ${back.toFixed(1)} px on average after coming nearer`).toBeLessThan(1);
      }
    }
  });

test("a ring dragged by its outline moves its dots and no others", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!), adapter);
    await lab(page, (it) => it.draw("ringed"));
    const before = await everyDot(page, "ringed");
    const bert = (await lab(page, (it) => it.whereIsRing("bert")))!;
    const box = (await drawing(page).boundingBox())!;
    // The point of its outline farthest from the other ring's middle, where nothing else is.
    const vit = (await lab(page, (it) => it.whereIsRing("vit")))!;
    const away = Math.atan2(bert.top - vit.top, bert.left - vit.left);
    const rim = { left: bert.left + Math.cos(away) * bert.radius, top: bert.top + Math.sin(away) * bert.radius };
    await page.mouse.move(box.x + rim.left, box.y + rim.top);
    await page.mouse.down();
    await page.mouse.move(box.x + rim.left + 30 * Math.cos(away), box.y + rim.top + 30 * Math.sin(away), { steps: 6 });
    const moved = async (id: string) => apart((await lab(page, (it, name) => it.whereIs(name!), id))!, before.get(id)!);
    expect(await moved("bert-run"), `${adapter} moves the ring's dots`).toBeGreaterThan(20);
    expect(await moved("bert-base"), `${adapter} moves the ring's dots`).toBeGreaterThan(20);
    expect(await moved("vit-sweep"), `${adapter} leaves the other ring's dots`).toBeLessThan(10);
    await page.mouse.up();
  }
});

test("a dot is put in the middle with those named in sight, and gone to from there at the zoom there is", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!, "", "settled"), adapter);
    await lab(page, (it) => it.draw("files"));
    const middle = { left: WIDTH / 2, top: HEIGHT / 2 };
    await lab(page, (it) => it.drawing.view.focus!("small", ["mission", "optimizer"]));
    expect(apart(await settled(page, "small"), middle), `${adapter} puts the dot in the middle`).toBeLessThan(2);
    for (const id of ["mission", "optimizer"]) expect(inSight(await settled(page, id)), `${adapter} has ${id} in sight`).toBe(true);
    const between = apart(await settled(page, "small"), await settled(page, "mission"));
    await lab(page, (it) => it.drawing.view.focus!("mission", [], true));
    expect(apart(await settled(page, "mission"), middle), `${adapter} goes to the next dot`).toBeLessThan(2);
    expect(Math.abs(apart(await settled(page, "small"), await settled(page, "mission")) - between), `${adapter} keeps the zoom`).toBeLessThan(2);
    await lab(page, (it) => it.drawing.view.focus!("nothing", []));
    expect(apart(await settled(page, "mission"), middle), `${adapter} stays for a dot not drawn`).toBeLessThan(2);
  }
});

test("a ring is put in the middle, whole", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!, "", "settled"), adapter);
    await lab(page, (it) => it.draw("ringed"));
    await lab(page, (it) => it.drawing.view.focus!("bert", []));
    await settled(page, "bert-run");
    const ring = (await lab(page, (it) => it.whereIsRing("bert")))!;
    expect(apart(ring, { left: WIDTH / 2, top: HEIGHT / 2 }), `${adapter} puts the ring in the middle`).toBeLessThan(2);
    expect(ring.radius, `${adapter} shows it whole`).toBeLessThan(HEIGHT / 2);
  }
});

test("a drawing started settled stands still, the same each time; one started from another's places moves none", async ({ page }) => {
  for (const adapter of await opened(page)) {
    const at = async (again: string) => {
      await lab(page, (it, name, places) => it.mount(name!, places, "settled"), adapter, again);
      await lab(page, (it) => it.draw("ringed"));
      const ids = (await lab(page, (it) => it.dotsOf("ringed"))).map((dot) => dot.id);
      const read = async () => Promise.all(ids.map((id) => lab(page, (it, name) => it.whereIs(name!), id)));
      const first = await read();
      // As many frames as a drawing would move its dots in, were they settling.
      await page.evaluate(() => new Promise<void>((resolve) => {
        let left = 20;
        const step = () => { left -= 1; if (left === 0) resolve(); else requestAnimationFrame(step); };
        requestAnimationFrame(step);
      }));
      expect(await read(), `${adapter} stands still`).toEqual(first);
      return first;
    };
    const first = await at("");
    expect(await at(""), `${adapter} settles the same way`).toEqual(first);
    await page.mouse.move(0, 0);
    expect(await at("again"), `${adapter} starts where the last left off`).toEqual(first);
  }
});

test("dots come to rest gently: the last steps before rest slow steadily, the last moving less than 0.1 px", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!), adapter);
    if (!(await lab(page, (it) => it.available))) continue;
    // The farthest any dot moved on screen, each frame, from the scene's first drawing till 30 frames in a row move none.
    const moves = await page.evaluate(() => new Promise<number[]>((resolve) => {
      const it = (window as unknown as { lab: Lab }).lab;
      it.draw("crowd");
      const ids = it.dotsOf("crowd").map((dot) => dot.id);
      let before = new Map<string, At | null>();
      const found: number[] = [];
      let still = 0;
      const frame = () => {
        const now = new Map(ids.map((id) => [id, it.whereIs(id)] as const));
        if (before.size > 0) {
          found.push(Math.max(...ids.map((id) => {
            const [was, is] = [before.get(id), now.get(id)];
            return was && is ? Math.hypot(was.left - is.left, was.top - is.top) : 0;
          })));
        }
        before = now;
        still = found.length > 0 && found.at(-1)! < 0.001 ? still + 1 : 0;
        if (still >= 30 || found.length > 1500) resolve(found);
        else requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }));
    const end = moves.findLastIndex((move) => move >= 0.001);
    expect(moves.length, `${adapter} comes to rest`).toBeLessThan(1500);
    if (end < 0) continue;
    const last = moves.slice(Math.max(0, end - 19), end + 1);
    expect(last.at(-1)!, `${adapter}: the last step before rest is small (${last.map((move) => move.toFixed(2)).join(" ")})`).toBeLessThan(0.1);
    for (let at = 1; at < last.length; at += 1) {
      expect(last[at]!, `${adapter}: each of the last steps no larger than the one before (${last.map((move) => move.toFixed(2)).join(" ")})`)
        .toBeLessThanOrEqual(last[at - 1]! * 1.05 + 0.01);
    }
  }
});

test("a click with Ctrl held says so", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!, "", "settled"), adapter);
    await lab(page, (it) => it.draw("files"));
    const box = (await drawing(page).boundingBox())!;
    const at = await settled(page, "mission");
    await page.mouse.click(box.x + at.left, box.y + at.top);
    await page.keyboard.down("Control");
    await page.mouse.click(box.x + at.left, box.y + at.top);
    await page.keyboard.up("Control");
    await expect.poll(() => lab(page, (it) => it.selected)).toEqual(["mission", "mission"]);
    expect(await lab(page, (it) => it.apart), adapter).toEqual(["mission"]);
  }
});

test("a disposed drawing leaves its element as it was", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!), adapter);
    await lab(page, (it) => it.draw("files"));
    expect(await lab(page, (it) => it.dispose()), adapter).toBe(0);
  }
});

test("a ring's name is written only along its ring: none when too long for its arc; zoomed out, few", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!, undefined, "settled"), adapter);
    await lab(page, (it) => it.draw("nested"));
    await lab(page, (it) => it.drawing.view.reset!());
    await settled(page, "c0/m0");
    const far = await lab(page, (it) => it.namesWritten());
    expect(far.filter((name) => name.of === "ring" && !name.curved).map((name) => name.text),
      `${adapter}: no ring's name written off its ring`).toEqual([]);
    // Zoomed out, the long names of the small rings go: fewer than half of the 39 rings are named.
    expect(far.filter((name) => name.of === "ring").length, `${adapter}: rings named zoomed out`).toBeLessThan(39 / 2);

    // Near one mission, its name is written.
    await lab(page, (it) => it.drawing.view.focus!("c0/m0", []));
    await expect.poll(async () => (await lab(page, (it) => it.namesWritten())).map((name) => name.text),
      `${adapter}: a mission's name, near it`).toContain("segmentation-pretraining_using_gmm_loss-00");
  }
});

test("hovering a ring says its name", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!, undefined, "settled"), adapter);
    await lab(page, (it) => it.draw("nested"));
    await settled(page, "c0/m0");
    const ring = (await lab(page, (it) => it.whereIsRing("c1")))!;
    const dots = await Promise.all((await lab(page, (it) => it.dotsOf("nested"))).map((dot) => settled(page, dot.id)));
    // On its outline, in sight, as far from every dot as it gets (no dot or line there).
    const rim = Array.from({ length: 36 }, (_, at) => (at * Math.PI) / 18)
      .map((angle) => ({ left: ring.left + ring.radius * Math.cos(angle), top: ring.top + ring.radius * Math.sin(angle) }))
      .filter((at) => at.left > 4 && at.left < WIDTH - 4 && at.top > 4 && at.top < HEIGHT - 4)
      .map((at) => ({ at, clear: Math.min(...dots.map((dot) => Math.hypot(dot.left - at.left, dot.top - at.top))) }))
      .sort((a, b) => b.clear - a.clear)[0]!.at;
    const box = (await drawing(page).boundingBox())!;
    await page.mouse.move(box.x + rim.left, box.y + rim.top);
    await expect(drawing(page).getByText("campaign 1", { exact: true }), `${adapter} says the ring's name`).toBeVisible();
    await page.mouse.move(box.x + 2, box.y + 2);
  }
});

test("a dot at work glows, pulsing in place, seen zoomed out, faint when it is dimmed; no other dot glows", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!), adapter);
    await lab(page, (it) => it.draw("busy"));
    // Each glow, five times over a breath: where it is, how wide (its widest part) and how bright (its parts' opacities
    // together), and whether anything in it turns.
    const glows = () => drawing(page).locator("[data-busy-of]").evaluateAll(async (elements) => {
      const shown = elements.filter((element) => getComputedStyle(element).display !== "none");
      const parts = (element: Element) => [element, ...element.querySelectorAll("*")];
      const seen = shown.map((element) => ({ of: element.getAttribute("data-busy-of")!, left: [] as number[], top: [] as number[],
        across: [] as number[], bright: [] as number[],
        turns: element.getAnimations({ subtree: true }).some((animation) => (animation.effect as KeyframeEffect).getKeyframes()
          .some((frame) => String(frame.transform ?? "").includes("rotate"))) }));
      for (let time = 0; time < 5; time += 1) {
        if (time > 0) await new Promise((done) => setTimeout(done, 350));
        shown.forEach((element, at) => {
          const around = element.parentElement!.getBoundingClientRect();
          const boxes = parts(element).map((part) => part.getBoundingClientRect());
          const widest = boxes.reduce((most, box) => (box.width > most.width ? box : most));
          seen[at]!.left.push(widest.left - around.left + widest.width / 2);
          seen[at]!.top.push(widest.top - around.top + widest.height / 2);
          seen[at]!.across.push(widest.width);
          seen[at]!.bright.push(parts(element).reduce((product, part) => product * Number(getComputedStyle(part).opacity), 1));
        });
      }
      return seen;
    });
    for (const zoomed of [false, true]) {
      // Far out: the drawing fits the few dots close, so twice a fifth (the busy dots a few pixels apart).
      if (zoomed) await lab(page, (it) => { it.drawing.view.zoomBy!(0.2); it.drawing.view.zoomBy!(0.2); });
      const places = await everyDot(page, "busy");
      await expect.poll(async () => (await glows()).map((glow) => glow.of).sort(), `${adapter}: a glow round each busy dot, no other`)
        .toEqual(["run", "run/000", "run/001", "run/002"]);
      const shown = await glows();
      for (const glow of shown) {
        const where = `${adapter}: ${glow.of}'s glow (zoomed out: ${zoomed})`;
        glow.left.forEach((left, time) => expect(apart({ left, top: glow.top[time]! }, places.get(glow.of)!), `${where} on its dot`).toBeLessThan(1.5));
        expect(Math.min(...glow.across), `${where} seen`).toBeGreaterThanOrEqual(24);
        expect(Math.max(...glow.across) / Math.min(...glow.across), `${where} stays in place, not spreading`).toBeLessThan(1.3);
        expect(glow.turns, `${where} does not turn`).toBe(false);
        if (glow.of !== "run/000") expect(Math.max(...glow.bright) - Math.min(...glow.bright), `${where} pulses`).toBeGreaterThan(0.25);
      }
      if (zoomed) continue;
      const [run, dimmed] = ["run", "run/000"].map((id) => shown.find((glow) => glow.of === id)!);
      expect(Math.max(...dimmed!.bright), `${adapter}: a dimmed dot's glow is faint`).toBeLessThan(Math.max(...run!.bright) / 2);
    }
  }
});

test("a dot in lit tags has a glow round it in their colours, in their order; no other dot has one", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!), adapter);
    await lab(page, (it) => it.draw("tagsLit"));
    const scene = await lab(page, (it) => it.glowsOf("tagsLit"));
    const glowing = scene.filter((dot) => dot.glow!.length > 0);
    for (const zoomed of [false, true]) {
      if (zoomed) await lab(page, (it) => { it.drawing.view.zoomBy!(0.2); });
      const places = await everyDot(page, "tagsLit");
      const glows = new Map((await lab(page, (it) => it.glowsDrawn())).map((glow) => [glow.id, glow]));
      expect([...glows.keys()].sort(), `${adapter}: a glow round each dot in lit tags, no other`).toEqual(glowing.map((dot) => dot.id).sort());
      for (const dot of glowing) {
        const glow = glows.get(dot.id)!;
        const where = `${adapter}: ${dot.id}'s glow (zoomed out: ${zoomed})`;
        expect(apart(glow, places.get(dot.id)!), `${where} on its dot`).toBeLessThan(1.5);
        expect(glow.colours, `${where} in its tags' colours, in order`).toEqual(dot.glow);
      }
    }
    await lab(page, (it) => it.draw("tagsUnlit"));
    await allSettled(page, "tagsUnlit");
    expect(await lab(page, (it) => it.glowsDrawn()), `${adapter}: no glow with no tag lit`).toEqual([]);
  }
});

/** The colours at `points` round (`left`, `top`), `out` from its middle, at eight angles. */
async function coloursRound(page: Page, middle: At, out: number): Promise<[number, number, number][]> {
  return Promise.all([...Array(8).keys()].map((at) => lab(page, (it, left, top) => it.colourAt(Number(left), Number(top)),
    String(middle.left + out * Math.cos((at * Math.PI) / 4)), String(middle.top + out * Math.sin((at * Math.PI) / 4)))));
}

test("a glowing dot's ring keeps its own colour, its glow outside it in the tag's; while tags are lit a dot in none has no glow of its own", async ({ page }) => {
  const hex = (colour: string) => [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16));
  const far = (one: number[], other: number[]) => Math.hypot(...one.map((part, at) => part - other[at]!));
  const [ring, tag] = [hex("#4da3ff"), hex("#8cf834")];
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!, "", "settled"), adapter);
    await lab(page, (it) => it.draw("tagsLit"));
    await allSettled(page, "tagsLit");
    // run/000: a blue ring, in one lit tag (lime).
    const glow = (await lab(page, (it) => it.glowsDrawn())).find((each) => each.id === "run/000")!;
    const onRing = await coloursRound(page, glow, glow.radius);
    const outside = await coloursRound(page, glow, glow.radius + 5);
    // Most of the way round (a line or a name may cross it at a few angles).
    expect(onRing.filter((colour) => far(colour, ring) < far(colour, tag)).length, `${adapter}: its ring is blue, not the tag's lime`)
      .toBeGreaterThanOrEqual(6);
    expect(outside.filter((colour) => far(colour, tag) < far(colour, ring)).length, `${adapter}: the glow outside its ring is lime`)
      .toBeGreaterThanOrEqual(6);
    // The mission (20 across, run/000 8): lit for its launch, in no lit tag. Just outside it, the darkest of eight is
    // dark while tags are lit; with none lit (the same drawing, nothing moved) it glows in its own colour there.
    const darkest = async () => {
      const mission = (await lab(page, (it) => it.whereIs("mission")))!;
      return Math.min(...(await coloursRound(page, mission, (glow.radius * 10) / 4 + 4)).map((colour) => colour[0] + colour[1] + colour[2]));
    };
    const lit = await darkest();
    await lab(page, (it) => it.draw("tagsUnlit"));
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const unlit = await darkest();
    expect(lit, `${adapter}: no glow of its own while tags are lit`).toBeLessThan(40);
    expect(unlit, `${adapter}: its own glow when no tag is`).toBeGreaterThan(lit + 30);
  }
});

test("lighting tags moves no dot: a drawing settled with tags lit has every dot where it has with none lit", async ({ page }) => {
  for (const adapter of await opened(page)) {
    const settledPlaces = async (scene: string) => {
      await lab(page, (it, name) => it.mount(name!, "", "settled"), adapter);
      await lab(page, (it, name) => it.draw(name!), scene);
      return allSettled(page, scene);
    };
    const unlit = await settledPlaces("tagsUnlit");
    const lit = await settledPlaces("tagsLit");
    for (const [id, at] of unlit) expect(apart(lit.get(id)!, at), `${adapter}: ${id} stays`).toBeLessThan(0.5);
  }
});

/** How far the way through `points` goes into the circle round `middle` (0: it keeps out). */
function into(points: At[], middle: At, radius: number): number {
  let least = Infinity;
  for (let at = 1; at < points.length; at++) {
    const [p, q] = [points[at - 1]!, points[at]!];
    const length = (q.left - p.left) ** 2 + (q.top - p.top) ** 2 || 1;
    const along = Math.max(0, Math.min(1, ((middle.left - p.left) * (q.left - p.left) + (middle.top - p.top) * (q.top - p.top)) / length));
    least = Math.min(least, Math.hypot(p.left + along * (q.left - p.left) - middle.left, p.top + along * (q.top - p.top) - middle.top));
  }
  return Math.max(0, radius - least);
}

test("a line keeps out of each ring that holds neither of its ends, bent round it; hovered on its bend, it says what it is", async ({ page }) => {
  for (const adapter of await opened(page)) {
    // Scenes whose straight lines went into such rings (rowed 4, crowdedCampaign 10, ownLaunch 3, goneMission 6), and
    // one whose lines pass between rings (nested).
    for (const scene of ["rowed", "crowdedCampaign", "ownLaunch", "goneMission", "nested"]) {
      await lab(page, (it, name) => it.mount(name!), adapter);
      await lab(page, (it, name) => it.draw(name!), scene);
      await allSettled(page, scene);
      const dots = new Map((await lab(page, (it, name) => it.dotsOf(name!), scene)).map((dot) => [dot.id, dot.rings]));
      const rings = (await lab(page, (it, name) => it.ringsOf(name!).map((ring) => [ring.id, it.whereIsRing(ring.id)] as const), scene))
        .flatMap(([id, at]) => (at ? [{ id, ...at }] : []));
      const lines = await lab(page, (it) => it.linesDrawn());
      expect(lines.length, `${adapter}: ${scene}'s lines drawn`).toBeGreaterThan(0);
      for (const line of lines) {
        const [a, b] = [line.points[0]!, line.points.at(-1)!];
        for (const ring of rings) {
          if (dots.get(line.source)!.includes(ring.id) || dots.get(line.target)!.includes(ring.id)) continue;
          if (apart(a, ring) <= ring.radius || apart(b, ring) <= ring.radius) continue;     // an end inside: no way round
          expect(into(line.points, ring, ring.radius), `${adapter}: ${scene}: ${line.source} -> ${line.target} into ${ring.id}`)
            .toBeLessThan(1);
        }
      }
      if (scene !== "crowdedCampaign") continue;
      const bent = lines.find((line) => line.points.length > 4)!;
      expect(bent, `${adapter}: a line bent in ${scene}`).toBeDefined();
      const bend = bent.points[Math.floor(bent.points.length / 2)]!;
      const box = (await drawing(page).boundingBox())!;
      await page.mouse.move(box.x + bend.left, box.y + bend.top);
      // The words shown beside the pointer: the line's, not the ring's it goes round.
      const said = () => drawing(page).evaluate((element) => [...element.children]
        .filter((child) => child instanceof HTMLDivElement && child.style.display === "block" && child.dataset.busyOf === undefined)
        .map((child) => child.textContent));
      const says = await lab(page, (it, name, source, target) => it.lineSays(name!, source!, target!), scene, bent.source, bent.target);
      await expect.poll(said, `${adapter}: hovering ${bent.source} -> ${bent.target} on its bend says it`).toEqual([says]);
      expect(await lab(page, (it) => it.hovered.at(-1) ?? null), `${adapter}: no dot hovered there`).toBeNull();
    }
  }
});
