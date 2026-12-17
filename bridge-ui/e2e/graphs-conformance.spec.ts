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
interface Lab {
  adapters: string[]; scenes: string[]; available: boolean;
  hovered: (string | null)[]; selected: (string | null)[]; opened: string[];
  mount: (adapter: string) => Promise<void>;
  draw: (scene: string) => void;
  whereIs: (id: string) => At | null;
  dispose: () => number;
  drawing: { view: Record<string, (...args: unknown[]) => void> };
}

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

test("every adapter draws every scene, each dot where it says", async ({ page }) => {
  for (const adapter of await opened(page)) {
    for (const scene of await lab(page, (it) => it.scenes)) {
      await lab(page, (it, name) => it.mount(name!), adapter);
      expect(await lab(page, (it) => it.available), adapter).toBe(true);
      const blank = await drawing(page).screenshot();
      await lab(page, (it, name) => it.draw(name!), scene);
      await expect.poll(async () => (await drawing(page).screenshot()).equals(blank), `${adapter} draws ${scene}`).toBe(false);
      const at = await settled(page, "mission");
      expect(at.left > 0 && at.left < 600 && at.top > 0 && at.top < 400, `${adapter}: the mission is in the drawing`).toBe(true);
      expect(await lab(page, (it) => it.whereIs("nothing")), adapter).toBeNull();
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
    await lab(page, (it) => it.drawing.view.setForces!({ repel: 400, lineLength: 120, centre: 0.05 }));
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

test("a disposed drawing leaves its element as it was", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!), adapter);
    await lab(page, (it) => it.draw("files"));
    expect(await lab(page, (it) => it.dispose()), adapter).toBe(0);
  }
});
