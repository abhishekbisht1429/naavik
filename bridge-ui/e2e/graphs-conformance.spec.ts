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
  forces: Record<string, number>;
  dispose: () => number;
  drawing: { view: Record<string, (...args: unknown[]) => void> };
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

test("with tiers, a ring's dots lie in its tiers' order, and its own dots of earlier tiers above the rings inside it",
  async ({ page }) => {
    for (const adapter of await opened(page)) {
      await lab(page, (it, name) => it.mount(name!), adapter);
      await lab(page, (it) => it.draw("tiered"));
      const places = await everyDot(page, "tiered");
      const tuning = (await lab(page, (it) => it.whereIsRing("vit/tuning")))!;
      expect(places.get("bert-run")!.top, `${adapter}: bert's mission above its session`).toBeLessThan(places.get("bert-base")!.top);
      expect(places.get("vit-sweep")!.top, `${adapter}: vit's mission above the tuning ring`).toBeLessThan(tuning.top - tuning.radius);
      expect(apart(places.get("vit-sweep")!, tuning), `${adapter}: vit's mission outside the tuning ring`).toBeGreaterThan(tuning.radius);
    }
  });

test("with tiers, a ring holding rings lays them out in rows: its own dots of a tier flat, in tier order, the rings inside it below",
  async ({ page }) => {
    const spread = (heights: number[]) => Math.max(...heights) - Math.min(...heights);
    const mean = (heights: number[]) => heights.reduce((sum, each) => sum + each, 0) / heights.length;
    const missions = ["vit/m0", "vit/m1", "vit/m2"];
    for (const adapter of await opened(page)) {
      await lab(page, (it, name) => it.mount(name!), adapter);
      await lab(page, (it) => it.draw("rowed"));
      const places = await everyDot(page, "rowed");
      const dots = await lab(page, (it) => it.dotsOf("rowed"));
      const own = (tier: number) => dots.filter((dot) => dot.rings.length === 1 && dot.tier === tier).map((dot) => places.get(dot.id)!.top);
      const [components, sessions] = [own(1), own(2)];
      const rings = await Promise.all(missions.map(async (id) => (await lab(page, (it, name) => it.whereIsRing(name!), id))!));
      const between = mean(sessions) - mean(components);
      expect(between, `${adapter}: the shared components' row above the sessions'`).toBeGreaterThan(0);
      expect(spread(components), `${adapter}: the shared components lie flat`).toBeLessThan(between / 2);
      expect(spread(sessions), `${adapter}: the sessions lie flat`).toBeLessThan(between / 2);
      expect(Math.max(...sessions), `${adapter}: the mission rings below the sessions`)
        .toBeLessThan(Math.min(...rings.map((ring) => ring.top - ring.radius)));
      expect(spread(rings.map((ring) => ring.top)), `${adapter}: the mission rings side by side`)
        .toBeLessThan(Math.min(...rings.map((ring) => ring.radius)));
      for (const mission of missions) {
        const of = (tier: number) => dots.filter((dot) => dot.rings.at(1) === mission && dot.tier === tier).map((dot) => places.get(dot.id)!.top);
        expect(Math.max(...of(3)), `${adapter}: ${mission}'s mission above its launches`).toBeLessThan(Math.min(...of(4)));
        expect(Math.max(...of(4)), `${adapter}: ${mission}'s launches above their experiments`).toBeLessThan(Math.min(...of(5)));
      }

      // Without tiers, its own dots go round the rings inside it (in a drawing of its own: one keeps its dots' places).
      await lab(page, (it, name) => it.mount(name!), adapter);
      await lab(page, (it) => it.draw("rowedUntiered"));
      const round = await everyDot(page, "rowedUntiered");
      const below = await Promise.all(missions.map(async (id) => (await lab(page, (it, name) => it.whereIsRing(name!), id))!));
      const ringsMiddle = mean(below.map((ring) => ring.top));
      expect(dots.filter((dot) => dot.rings.length === 1).some((dot) => round.get(dot.id)!.top > ringsMiddle),
        `${adapter}: without tiers, some of its own dots lie beside or below the rings inside it`).toBe(true);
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

test("a ring's name too long for its arc is written above it only on a ring wide enough and where it is free: zoomed out, few", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!, undefined, "settled"), adapter);
    await lab(page, (it) => it.draw("nested"));
    await lab(page, (it) => it.drawing.view.reset!());
    await settled(page, "c0/m0");
    const far = await lab(page, (it) => it.namesWritten());
    for (const name of far.filter((each) => each.of === "ring" && !each.curved)) {
      const clash = far.find((other) => other !== name
        && !(name.right < other.left || name.left > other.right || name.bottom < other.top || name.top > other.bottom));
      expect(clash?.text, `${adapter}: "${name.text}" is written over another name`).toBeUndefined();
      const ring = (await lab(page, (it, id) => it.whereIsRing(id!), name.id))!;
      expect(name.right - name.left, `${adapter}: "${name.text}" is at most twice as wide as its ring`).toBeLessThanOrEqual(4 * ring.radius + 0.5);
    }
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
