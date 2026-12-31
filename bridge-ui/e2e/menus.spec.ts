// A menu longer than the window stays inside it and scrolls, in a real browser (its room is measured there). Run by
// src/tests/bridge/test_bridge_menus.py, which builds the page (`vite.lab.config.ts`) and gives its folder (LAB_DIR).
import { existsSync } from "node:fs";
import { join } from "node:path";

import { expect, type Locator, type Page, test } from "@playwright/test";

const folder = process.env.LAB_DIR ?? ".lab-build";
const WINDOW = { width: 900, height: 480 };
test.use({ viewport: WINDOW });

test.beforeEach(async ({ page }) => {
  await page.route("http://lab.test/**", (route) => {
    const path = join(folder, new URL(route.request().url()).pathname);
    return existsSync(path) ? route.fulfill({ path }) : route.fulfill({ status: 404 });
  });
  await page.goto("http://lab.test/menus.html");
});

const opened = async (page: Page, button: string) => {
  await page.getByRole("button", { name: button }).click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  return menu;
};

async function expectInsideWindow(menu: Locator) {
  await expect.poll(async () => {
    const box = (await menu.boundingBox())!;
    return box.y >= 0 && box.x >= 0 && box.y + box.height <= WINDOW.height && box.x + box.width <= WINDOW.width;
  }).toBe(true);
}
const scrolls = (menu: Locator) => menu.evaluate((element) => element.scrollHeight > element.clientHeight);

test("the list of splits, longer than the window, is scrolled to its last one, and that one chosen", async ({ page }) => {
  const menu = await opened(page, "Add a column");
  await expectInsideWindow(menu);
  expect(await scrolls(menu)).toBe(true);

  await menu.hover();
  await page.mouse.wheel(0, 5000);
  await expect(menu.getByRole("menuitem", { name: "More…" })).toBeInViewport({ ratio: 1 });
  await menu.getByRole("menuitem", { name: "Split by varied_30 too" }).click();
  await expect(page.locator("output")).toHaveText("varied_30");
});

test("every other setting is in the same list: the search stays in sight as what it finds scrolls", async ({ page }) => {
  const menu = await opened(page, "Add a column");
  await menu.getByRole("menuitem", { name: "More…" }).click();
  const search = menu.getByRole("textbox", { name: "Find a setting" });
  await expect(search).toBeInViewport({ ratio: 1 });
  await expectInsideWindow(menu);
  // What it finds is in sight at once, not under the list's end.
  await expect(menu.getByRole("menuitem", { name: "Split by other_5 too" })).toBeInViewport({ ratio: 1 });

  await menu.hover();
  await page.mouse.wheel(0, 9000);
  await expect(menu.getByRole("menuitem", { name: "Split by other_80 too" })).toBeInViewport({ ratio: 1 });
  await expect(search).toBeInViewport({ ratio: 1 });
  await search.fill("other_7");
  await expect(menu.getByRole("menuitem", { name: /other_/ })).toHaveCount(11);
  await expect(search).toBeInViewport({ ratio: 1 });
  await expectInsideWindow(menu);
});

test("any long menu does the same, wherever it opens; a short one is whole", async ({ page }) => {
  const long = await opened(page, "Long");
  await expectInsideWindow(long);
  expect(await scrolls(long)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(long).toBeHidden();

  const short = await opened(page, "Short");
  await expectInsideWindow(short);
  expect(await scrolls(short)).toBe(false);
});
