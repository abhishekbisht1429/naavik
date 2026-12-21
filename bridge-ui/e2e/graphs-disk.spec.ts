// The Disk layout's adapter (`src/ui/graphs/renderers/poincareDisk.ts`), checked in a real browser on the graph
// conformance page: its laws, not the plane's (it has no forces, rows or dragged dots). Run by
// src/tests/bridge/test_bridge_graph_disk.py, which builds the page (`vite.lab.config.ts`) and gives its folder (LAB_DIR).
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
interface Lab {
  scenes: string[];
  hovered: (string | null)[]; selected: (string | null)[]; opened: string[];
  mount: (adapter: string) => Promise<void>;
  draw: (scene: string) => void;
  dotsOf: (scene: string) => { id: string; rings: string[]; tier: number | null }[];
  whereIs: (id: string) => At | null;
  whereIsRing: (id: string) => (At & { radius: number }) | null;
  namesWritten: () => { text: string; left: number; right: number; top: number; bottom: number }[];
  dispose: () => number;
  drawing: { view: Record<string, (...args: unknown[]) => void> };
}

/** The drawing's size in the lab page, its middle, and the disk's radius there (its margin 12 px). */
const [WIDTH, HEIGHT] = [600, 400];
const MIDDLE: At = { left: WIDTH / 2, top: HEIGHT / 2 };
const DISK = Math.min(WIDTH, HEIGHT) / 2 - 12;

const lab = <T,>(page: Page, act: (lab: Lab, ...args: string[]) => T, ...args: string[]) =>
  page.evaluate(([source, given]) => new Function("lab", "args", `return (${source})(lab, ...args)`)(
    (window as unknown as { lab: Lab }).lab, given), [act.toString(), args] as const) as Promise<Awaited<T>>;

const apart = (a: At, b: At) => Math.hypot(a.left - b.left, a.top - b.top);

/** The disk drawn with `scene`, and where every dot of it is. */
async function drawn(page: Page, scene: string): Promise<Map<string, At>> {
  await page.goto(address);
  await page.waitForFunction(() => (window as unknown as { lab?: Lab }).lab !== undefined);
  await page.evaluate(async (name) => {
    const it = (window as unknown as { lab: Lab }).lab;
    await it.mount("disk");
    it.draw(name);
  }, scene);
  return everyDot(page, scene);
}

const everyDot = async (page: Page, scene: string) => new Map(await lab(page, (it, name) =>
  it.dotsOf(name!).map((dot) => [dot.id, it.whereIs(dot.id)!] as [string, At]), scene));

/** Waits for `id` to come to rest at `at` (a glide takes a moment). */
async function comesTo(page: Page, id: string, at: At, within = 1.5): Promise<void> {
  await expect.poll(async () => apart((await lab(page, (it, name) => it.whereIs(name!), id))!, at),
    { intervals: [100], timeout: 5_000, message: `${id} comes to (${at.left}, ${at.top})` }).toBeLessThan(within);
}

test("every dot of every scene is drawn inside the disk", async ({ page }) => {
  await drawn(page, "files");
  for (const scene of await lab(page, (it) => it.scenes)) {
    await lab(page, (it, name) => it.draw(name!), scene);
    for (const [id, at] of await everyDot(page, scene)) {
      expect(apart(at, MIDDLE), `${scene}: ${id} in the disk`).toBeLessThan(DISK);
    }
  }
});

test("with the root in the middle, each tier lies on a band further out than the tier above it", async ({ page }) => {
  const at = await drawn(page, "crowdedCampaign");
  const tiers = new Map<number, number[]>();
  for (const dot of await lab(page, (it) => it.dotsOf("crowdedCampaign"))) {
    tiers.set(dot.tier!, [...(tiers.get(dot.tier!) ?? []), apart(at.get(dot.id)!, MIDDLE)]);
  }
  const order = [...tiers.keys()].sort();
  for (let index = 1; index < order.length; index += 1) {
    expect(Math.min(...tiers.get(order[index]!)!), `tier ${order[index]} outside tier ${order[index - 1]}`)
      .toBeGreaterThan(Math.max(...tiers.get(order[index - 1]!)!));
  }
});

test("a click on a dot says so and brings it to the middle; a click on nothing says none", async ({ page }) => {
  const at = await drawn(page, "manyExperiments");
  const launch = at.get("m0/l2")!;
  await page.mouse.click(launch.left, launch.top);
  expect(await lab(page, (it) => it.selected)).toEqual(["m0/l2"]);
  await comesTo(page, "m0/l2", MIDDLE);
  await page.mouse.click(4, 4);
  expect(await lab(page, (it) => it.selected)).toEqual(["m0/l2", null]);
});

test("the reader's hover and double-click are reported by dot", async ({ page }) => {
  const at = (await drawn(page, "manyExperiments")).get("m1")!;
  await page.mouse.move(at.left, at.top);
  await expect.poll(() => lab(page, (it) => it.hovered)).toEqual(["m1"]);
  await page.mouse.dblclick(at.left, at.top);
  expect(await lab(page, (it) => it.opened)).toEqual(["m1"]);
});

test("dragging the empty disk moves the dots with the pointer; everything in sight brings them back", async ({ page }) => {
  const before = await drawn(page, "crowdedCampaign");
  // The middle is empty with the root there: the first band is further out.
  await page.mouse.move(MIDDLE.left, MIDDLE.top);
  await page.mouse.down();
  for (let step = 1; step <= 6; step += 1) await page.mouse.move(MIDDLE.left + 10 * step, MIDDLE.top);
  await page.mouse.up();
  const after = await everyDot(page, "crowdedCampaign");
  expect(Math.max(...[...before].map(([id, at]) => apart(at, after.get(id)!)))).toBeGreaterThan(20);
  expect(await lab(page, (it) => it.selected), "a drag selects nothing").toEqual([]);
  await lab(page, (it) => it.drawing.view.reset!());
  for (const [id, at] of [...before].slice(0, 20)) await comesTo(page, id, at);
});

test("zooming spreads the dots about the middle, and everything in sight brings them back", async ({ page }) => {
  const before = await drawn(page, "crowdedCampaign");
  await lab(page, (it) => it.drawing.view.zoomBy!(2));
  const after = await everyDot(page, "crowdedCampaign");
  for (const id of ["component-0", "session-0", "vision/m0"]) {
    expect(apart(after.get(id)!, MIDDLE)).toBeCloseTo(2 * apart(before.get(id)!, MIDDLE), 0);
  }
  await lab(page, (it) => it.drawing.view.reset!());
  await comesTo(page, "component-0", before.get("component-0")!);
});

test("a dot, or a ring, is put in the middle when asked", async ({ page }) => {
  await drawn(page, "crowdedCampaign");
  await lab(page, (it) => it.drawing.view.focus!("session-5", []));
  await comesTo(page, "session-5", MIDDLE);
  // A ring no dot shares its id with (a dot's id is the dot's).
  await lab(page, (it) => it.draw("ringed"));
  await lab(page, (it) => it.drawing.view.focus!("bert", []));
  await expect.poll(async () => apart((await lab(page, (it) => it.whereIsRing("bert")))!, MIDDLE),
    { intervals: [100], timeout: 5_000 }).toBeLessThan(1.5);
});

test("it starts with the dot of the page the reader is at in the middle", async ({ page }) => {
  const at = await drawn(page, "campaignHere");
  expect(apart(at.get("vision/m3")!, MIDDLE)).toBeLessThan(1);
});

test("a scene lands the same way each time", async ({ page }) => {
  const one = await drawn(page, "crowdedCampaign");
  const two = await drawn(page, "crowdedCampaign");
  expect(Math.max(...[...one].map(([id, at]) => apart(at, two.get(id)!)))).toBeLessThan(0.5);
});

test("no name is written over another", async ({ page }) => {
  for (const scene of ["crowdedCampaign", "campaignHere", "manyExperiments"]) {
    await drawn(page, scene);
    await expect.poll(() => lab(page, (it) => it.namesWritten().length)).toBeGreaterThan(0);
    const names = await lab(page, (it) => it.namesWritten());
    for (let one = 0; one < names.length; one += 1) {
      for (let other = one + 1; other < names.length; other += 1) {
        const [a, b] = [names[one]!, names[other]!];
        const over = Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
        expect(over, `${scene}: ${a.text} and ${b.text}`).toBe(false);
      }
    }
  }
});

test("a disposed drawing leaves its element as it was", async ({ page }) => {
  await drawn(page, "files");
  expect(await lab(page, (it) => it.dispose())).toBe(0);
});
