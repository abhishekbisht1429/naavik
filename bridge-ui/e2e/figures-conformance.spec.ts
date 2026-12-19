// The renderer contract (`src/ui/figures/renderers/renderer.ts`), checked on
// every adapter in a real browser: an adapter that passes can draw every
// figure in place of another. Run by src/tests/bridge/test_bridge_e2e.py,
// which builds the conformance page (`vite.lab.config.ts`) and gives its
// folder (LAB_DIR).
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
    const path = join(folder, (request.url ?? "/").split("?")[0] === "/" ? "figures.html" : (request.url ?? "").split("?")[0]!);
    if (!existsSync(path)) { response.statusCode = 404; response.end(); return; }
    response.setHeader("content-type", types[extname(path)] ?? "application/octet-stream");
    // The bridge's own policy for scripts (`naavik.bridge.web.page_policy`): an adapter that builds code
    // from strings fails here as it would in the control room. (Styles: the lab pages carry no nonce.)
    response.setHeader("content-security-policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    response.end(readFileSync(path));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  address = `http://127.0.0.1:${port}/figures.html`;
});

test.afterAll(() => { server.close(); });

/** What went wrong in each page: an error thrown, or something the policy refused. */
const troubles = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const found: string[] = [];
  troubles.set(page, found);
  page.on("pageerror", (error) => found.push(`error: ${error.message}`));
  page.on("console", (message) => { if (message.type() === "error") found.push(`console: ${message.text()}`); });
});
test.afterEach(({ page }) => { expect(troubles.get(page), "nothing went wrong in the page").toEqual([]); });

interface Camera { azimuth: number; elevation: number; distance: number }
interface Lab {
  adapters: string[]; adapters3D: string[]; scenes: string[]; solids: string[]; sheet: number; available: boolean;
  views: [{ first: number; last: number } & Camera, boolean][];
  pointers: ({ left: number; top: number; x?: number; y?: number } | null)[];
  mount: (adapter: string, three?: boolean) => Promise<void>;
  draw: (scene: string) => void;
  dispose: () => number;
  drawing: { shown: () => ({ first: number; last: number } & Camera) | null; view: Record<string, (...args: unknown[]) => void> };
}

async function opened(page: Page, three = false): Promise<string[]> {
  await page.goto(address);
  await page.waitForFunction(() => (window as unknown as { lab?: Lab }).lab !== undefined);
  return page.evaluate((three) => { const { lab } = window as unknown as { lab: Lab }; return three ? lab.adapters3D : lab.adapters; }, three);
}

const lab = <T,>(page: Page, act: (lab: Lab, ...args: string[]) => T, ...args: string[]) =>
  page.evaluate(([source, given]) => new Function("lab", "args", `return (${source})(lab, ...args)`)(
    (window as unknown as { lab: Lab }).lab, given), [act.toString(), args] as const) as Promise<Awaited<T>>;

const plot = (page: Page) => page.locator("#lab > div").first();

test("every adapter draws every kind of scene", async ({ page }) => {
  for (const adapter of await opened(page)) {
    for (const scene of await lab(page, (it) => it.scenes)) {
      await lab(page, (it, name) => it.mount(name!), adapter);
      expect(await lab(page, (it) => it.available), adapter).toBe(true);
      const blank = await plot(page).screenshot();
      await lab(page, (it, name) => it.draw(name!), scene);
      await expect.poll(async () => (await plot(page).screenshot()).equals(blank), `${adapter} draws ${scene}`).toBe(false);
    }
  }
});

test("a view command moves what is shown, is said not to be the reader's, and a new scene keeps it", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!), adapter);
    await lab(page, (it) => it.draw("curves"));
    expect(await lab(page, (it) => it.drawing.shown()), adapter).toBeNull();          // everything, nothing zoomed into
    await lab(page, (it) => it.drawing.view.show!(20, 40));
    await expect.poll(() => lab(page, (it) => it.drawing.shown()), adapter).toEqual({ first: 20, last: 40 });
    expect((await lab(page, (it) => it.views)).at(-1), adapter).toEqual([{ first: 20, last: 40 }, false]);
    await lab(page, (it) => it.draw("more curves"));
    expect(await lab(page, (it) => it.drawing.shown()), `${adapter} keeps the view across scenes`).toEqual({ first: 20, last: 40 });
    await lab(page, (it) => it.drawing.view.reset!());
    await expect.poll(() => lab(page, (it) => it.drawing.shown()), adapter).toBeNull();
    await lab(page, (it) => it.drawing.view.zoomBy!(0.5));
    const zoomed = await lab(page, (it) => it.drawing.shown());
    expect(zoomed && zoomed.last - zoomed.first, `${adapter} zooms in about the middle`).toBeLessThan(80);
    expect(zoomed && (zoomed.first + zoomed.last) / 2, adapter).toBeCloseTo(60.5, -1);
  }
});

test("following keeps the last of x shown as the scene grows, until the reader moves the view", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!), adapter);
    await lab(page, (it) => it.draw("curves"));                                             // x from 1 to 100
    await lab(page, (it) => it.drawing.view.follow!(30));
    await expect.poll(() => lab(page, (it) => it.drawing.shown()), adapter).toEqual({ first: 70, last: 100 });
    await lab(page, (it) => it.draw("more curves"));                                        // x now to 120
    await expect.poll(() => lab(page, (it) => it.drawing.shown()), `${adapter} follows the growing scene`).toEqual({ first: 90, last: 120 });
    const box = (await plot(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -400);                                                         // the reader zooms: no longer following
    await expect.poll(async () => (await lab(page, (it) => it.views)).at(-1)?.[1], adapter).toBe(true);
    const zoomed = await lab(page, (it) => it.drawing.shown());
    await lab(page, (it) => it.draw("curves"));
    expect(await lab(page, (it) => it.drawing.shown()), `${adapter} stops following once the reader moves`).toEqual(zoomed);
  }
});

test("what the reader does is reported as the reader's, and the pointer as the values under it", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!), adapter);
    await lab(page, (it) => it.draw("curves"));
    const box = (await plot(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect.poll(async () => (await lab(page, (it) => it.pointers)).at(-1)?.x, `${adapter} reports x under the pointer`).toBeGreaterThan(30);
    const at = (await lab(page, (it) => it.pointers)).at(-1)!;
    expect(at.x!, adapter).toBeLessThan(70);
    expect(at.left, adapter).toBeCloseTo(box.width / 2, -1);
    await page.mouse.move(box.x + 3, box.y + 3);                                              // over the drawing, off the plot
    await expect.poll(async () => (await lab(page, (it) => it.pointers)).at(-1), adapter).toMatchObject({ left: 3, top: 3 });
    expect((await lab(page, (it) => it.pointers)).at(-1)?.x, adapter).toBeUndefined();
    await page.mouse.move(box.x + box.width + 40, box.y + box.height + 40);                   // gone
    await expect.poll(async () => (await lab(page, (it) => it.pointers)).at(-1), `${adapter} says the pointer left`).toBeNull();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -400);
    await expect.poll(async () => (await lab(page, (it) => it.views)).at(-1)?.[1], `${adapter} reports the wheel as the reader's`).toBe(true);
    expect(await lab(page, (it) => it.drawing.shown()), adapter).not.toBeNull();
  }
});

test("a disposed drawing leaves its element as it was", async ({ page }) => {
  for (const adapter of await opened(page)) {
    await lab(page, (it, name) => it.mount(name!), adapter);
    await lab(page, (it) => it.draw("grid"));
    expect(await lab(page, (it) => it.dispose()), adapter).toBe(0);
  }
});

test("running curves each follow the latest, step back alone, and keep their settings", async ({ page }) => {
  await page.goto(address.replace("figures.html", "curves.html?every=300&scheme=dark"));
  const row = (label: string) => page.getByRole("group", { name: `${label}: range` });
  const said = async (label: string) => {
    const text = (await row(label).getByText(/^iterations /).textContent())!;
    const [first, last, of] = [...text.matchAll(/[\d,]+/g)].map((each) => Number(each[0].replace(/,/g, "")));
    return { first: first!, last: last!, of: of!, text };
  };
  await expect(row("loss").getByRole("button", { name: "Follow latest" })).toHaveAttribute("aria-pressed", "true");
  const opened = await said("loss");
  expect([opened.last, Math.round((opened.last - opened.first) / 1000)]).toEqual([opened.of, 10]);   // the last 10k
  await expect.poll(async () => (await said("loss")).last, "it follows as the run goes on").toBeGreaterThan(opened.last);

  await row("loss").getByRole("button", { name: "Show earlier" }).click();
  const back = await said("loss");
  expect(back.last).toBeLessThan(back.of);
  // The other figure moves alone: it still follows the latest.
  await expect(row("grad norm").getByRole("button", { name: "Follow latest" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => { const other = await said("grad norm"); return other.last === other.of; }).toBe(true);
  await expect(row("loss").getByText("new iterations")).toBeVisible();                     // more arrives; what is shown stays
  expect((await said("loss")).first).toBe(back.first);

  await row("loss").getByRole("button", { name: "Follow latest" }).click();
  await expect(row("loss").getByRole("button", { name: "Follow latest" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await said("loss")).last === (await said("loss")).of).toBe(true);

  await page.getByRole("figure", { name: "loss" }).getByRole("button", { name: "Figure settings" }).click();
  const settings = page.getByRole("dialog", { name: "Figure settings" });
  await expect(settings.getByRole("combobox")).toHaveCount(4);
  await settings.getByRole("combobox", { name: "A long running curve opens on" }).click();
  await page.getByRole("option", { name: "everything" }).click();
  await page.reload();                                                                      // kept in this browser
  await expect(row("loss").getByText(/all of them/)).toBeVisible();
  await page.evaluate(() => localStorage.clear());
});

// The 3-D contract: a grid drawn as a surface, the camera moved by commands and by the reader's drag,
// the pointer reported as the part and the cell under it.
test("every 3-D adapter draws a grid, and moves the camera as told, keeping it across scenes", async ({ page }) => {
  for (const adapter of await opened(page, true)) {
    await lab(page, (it, name) => it.mount(name!, true), adapter);
    expect(await lab(page, (it) => it.available), `${adapter}: WebGL in the test browser`).toBe(true);
    const blank = await plot(page).screenshot();
    await lab(page, (it) => it.draw("grid"));
    await expect.poll(async () => (await plot(page).screenshot()).equals(blank), `${adapter} draws a grid`).toBe(false);
    expect(await lab(page, (it) => it.drawing.shown()), adapter).toBeNull();               // where the camera starts
    await lab(page, (it) => it.drawing.view.viewFrom!("above"));
    expect(await lab(page, (it) => it.drawing.shown()), adapter).toMatchObject({ elevation: 90 });
    expect((await lab(page, (it) => it.views)).at(-1)?.[1], `${adapter}: a command is not the reader's`).toBe(false);
    const above = await plot(page).screenshot();
    await lab(page, (it) => it.drawing.view.turn!(30, -60));
    await lab(page, (it) => it.drawing.view.zoomBy!(0.5));
    const turned = await lab(page, (it) => it.drawing.shown());
    expect([turned!.elevation, turned!.distance < 170], adapter).toEqual([30, true]);
    await lab(page, (it) => it.draw("grid"));                                                // a new scene keeps the camera
    expect(await lab(page, (it) => it.drawing.shown()), adapter).toEqual(turned);
    await lab(page, (it) => it.drawing.view.heightBy!(2));
    await expect.poll(async () => (await plot(page).screenshot()).equals(above), adapter).toBe(false);
    await lab(page, (it) => it.drawing.view.reset!());
    expect(await lab(page, (it) => it.drawing.shown()), adapter).toBeNull();
    expect(await lab(page, (it) => it.dispose()), `${adapter} leaves its element as it was`).toBe(0);
  }
});

test("on a 3-D adapter, the reader's drag turns the camera and is reported as theirs; the pointer says the cell", async ({ page }) => {
  for (const adapter of await opened(page, true)) {
    await lab(page, (it, name) => it.mount(name!, true), adapter);
    await lab(page, (it) => it.draw("grid"));
    await lab(page, (it) => it.drawing.view.viewFrom!("above"));
    const box = (await plot(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect.poll(async () => (await lab(page, (it) => it.pointers)).filter((at) => at !== null).at(-1)?.part, `${adapter} says the part under the pointer`).toBe("cells");
    const at = (await lab(page, (it) => it.pointers)).filter((each) => each !== null).at(-1)!;
    expect((at as { index: number }).index, adapter).toBeGreaterThanOrEqual(0);
    expect((at as { index: number }).index, adapter).toBeLessThan(12 * 16);
    await page.mouse.move(box.x + box.width + 40, box.y + box.height + 40);
    await expect.poll(async () => (await lab(page, (it) => it.pointers)).at(-1), `${adapter} says the pointer left`).toBeNull();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 - 60, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => (await lab(page, (it) => it.views)).at(-1)?.[1], `${adapter} reports the drag as the reader's`).toBe(true);
    const camera = (await lab(page, (it) => it.drawing.shown()))!;
    expect([camera.azimuth, camera.elevation], `${adapter}: the drag turned it`).not.toEqual([0, 90]);
  }
});

test("every 3-D adapter draws points in a box, and the pointer says the point under it", async ({ page }) => {
  for (const adapter of await opened(page, true)) {
    await lab(page, (it, name) => it.mount(name!, true), adapter);
    const blank = await plot(page).screenshot();
    await lab(page, (it) => it.draw("points in 3-D"));
    await expect.poll(async () => (await plot(page).screenshot()).equals(blank), `${adapter} draws points`).toBe(false);
    await lab(page, (it) => it.drawing.view.viewFrom!("above"));
    const box = (await plot(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect.poll(async () => (await lab(page, (it) => it.pointers)).filter((at) => at !== null).at(-1)?.part, `${adapter} says the part under the pointer`).toBe("dots");
    const at = (await lab(page, (it) => it.pointers)).filter((each) => each !== null).at(-1)! as { index: number };
    expect(at.index, adapter).toBeGreaterThanOrEqual(0);
    expect(at.index, adapter).toBeLessThan(await lab(page, (it) => it.sheet));
    expect(await lab(page, (it) => it.dispose()), `${adapter} leaves its element as it was`).toBe(0);
  }
});
