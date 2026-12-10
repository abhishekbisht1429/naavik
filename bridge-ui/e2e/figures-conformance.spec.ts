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
    response.end(readFileSync(path));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  address = `http://127.0.0.1:${port}/figures.html`;
});

test.afterAll(() => { server.close(); });

interface Lab {
  adapters: string[]; scenes: string[]; available: boolean;
  views: [{ first: number; last: number }, boolean][];
  pointers: ({ left: number; top: number; x?: number; y?: number } | null)[];
  mount: (adapter: string) => Promise<void>;
  draw: (scene: string) => void;
  dispose: () => number;
  drawing: { shown: () => { first: number; last: number } | null; view: Record<string, (...args: unknown[]) => void> };
}

async function opened(page: Page): Promise<string[]> {
  await page.goto(address);
  await page.waitForFunction(() => (window as unknown as { lab?: Lab }).lab !== undefined);
  return page.evaluate(() => (window as unknown as { lab: Lab }).lab.adapters);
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

test("running curves in one shared range follow the latest together, step back together, and keep their settings", async ({ page }) => {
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
  await expect.poll(async () => (await said("grad norm")).text, "the other figure shows the same").toBe(back.text.replace(/of [\d,]+/, `of ${back.of.toLocaleString("en-US")}`));
  await expect(row("grad norm").getByText("new iterations")).toBeVisible();                // more arrives; what is shown stays
  expect((await said("loss")).first).toBe(back.first);

  await row("grad norm").getByRole("button", { name: "Follow latest" }).click();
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
