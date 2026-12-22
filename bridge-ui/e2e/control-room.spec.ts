// What a user sees in the control room, against a real bridge serving a
// mission launched on a local host (src/tests/bridge/test_bridge_e2e.py).
import { expect, type Page, test } from "@playwright/test";

import { launchedAt } from "../src/features/launches/launchIds";

const address = process.env.BRIDGE_URL ?? "";
const mission = process.env.MISSION ?? "";
const experiment = process.env.EXPERIMENT ?? "";

/** The console's errors while a page is open: a style the page's policy
 * refused shows here ("Refused to apply ..."). */
function errorsOf(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

test.beforeAll(() => {
  expect(address, "BRIDGE_URL: the bridge's address with its #token=").toContain("#token=");
});

test("the bridge's address opens Home, the token out of the address; Campaigns is one click away", async ({ page }) => {
  const errors = errorsOf(page);
  await page.goto(address);
  await expect(page).toHaveURL(/:\d+\/$/);
  expect(page.url()).not.toContain("token");
  await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
  await page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Campaigns" }).click();
  await expect(page.getByRole("heading", { name: "Campaigns" })).toBeVisible();
  // Mantine's styles applied (their style element has the page's nonce).
  const header = page.getByRole("banner");
  // (The top bar is a Mantine Group: `display: flex` only from Mantine's styles.)
  expect(await header.evaluate((element) => getComputedStyle(element).display)).toBe("flex");
  expect(errors).toEqual([]);
});

test("a mission leads to its experiment: progress, output and config", async ({ page }) => {
  const errors = errorsOf(page);
  await page.goto(address);
  await page.goto(new URL("/launches", address).toString());
  await page.getByRole("link", { name: mission }).click();
  await expect(page).toHaveURL(new RegExp(`/launches/${mission}$`));
  await expect(page.getByRole("heading", { name: `Launch: ${mission}` })).toBeVisible();
  const lifecycle = page.getByRole("list", { name: "Mission lifecycle" });
  const launch = lifecycle.getByRole("button", { name: "Go to Launch, Completed" });
  await expect(lifecycle.getByRole("button")).toHaveCount(3);
  await expect(launch.locator("svg")).toBeVisible();
  await expect(launch.locator(".mission-timeline-ring")).toHaveCSS("border-top-style", "solid");
  // A 2.5px border (--phase-ring-border), which Chromium draws in whole device pixels: 2px here.
  await expect(launch.locator(".mission-timeline-ring")).toHaveCSS("border-top-width", "2px");
  const gaps = await lifecycle.getByRole("button").evaluateAll((rows) => rows.slice(1).map((row, index) =>
    row.getBoundingClientRect().top - rows[index]!.getBoundingClientRect().bottom));
  expect(gaps[0]).toBeGreaterThan(10);
  expect(gaps[1]).toBeCloseTo(gaps[0]!, 0);
  await launch.click();
  const launchSection = page.getByRole("region", { name: "Launch" });
  await expect(launchSection).toBeFocused();
  await launchSection.getByRole("button", { name: "Show launch log" }).click();
  await expect(launchSection.getByText(/^Submitted .* as .* job/)).toBeVisible();
  await expect(lifecycle.getByText(/^Submitted .* as .* job/)).toHaveCount(0);
  const setup = page.getByRole("region", { name: "Setup" });
  await expect(setup.getByRole("list", { name: "Setup steps" }).getByRole("heading", { name: "Environment setup" })).toBeVisible();
  await expect(setup.getByRole("table")).toHaveCount(0);
  const stages = setup.getByRole("list", { name: "Stages for setup" });
  const lease = stages.getByRole("listitem").filter({ hasText: "Acquire lease" });
  const build = stages.getByRole("listitem").filter({ hasText: "Create environment" });
  await expect(build).toHaveAttribute("data-tone", "done");
  await expect(build.locator("svg")).toBeVisible();
  await expect(build.locator(".mission-timeline-ring")).toHaveCSS("width", "22px");
  expect((await build.boundingBox())!.x).toBeGreaterThan((await lease.boundingBox())!.x);
  await page.getByRole("link", { name: experiment }).click();
  await expect(page.getByRole("heading", { name: experiment })).toBeVisible();
  await expect(page.getByText("iteration 12 of 100")).toBeVisible();
  // Its output is in its Logs tab.
  await page.getByRole("tab", { name: "Logs" }).click();
  await expect(page.getByRole("region", { name: "Run output" })).toContainText("hello from the experiment");
  await page.getByRole("button", { name: "View config" }).click();
  await expect(page.locator("pre")).toContainText("# written by the end-to-end test");
  expect(errors).toEqual([]);
});

test("reopening an experiment from its mission shows each Run log line once", async ({ page }) => {
  await page.goto(address);
  await page.goto(new URL("/launches", address).toString());
  await page.getByRole("link", { name: mission }).click();
  await page.getByRole("link", { name: experiment }).click();
  await page.getByRole("tab", { name: "Logs" }).click();
  // Shown as a terminal, which this browser keeps for the next visit.
  await page.getByRole("radiogroup", { name: "Show the log as" }).getByText("Terminal").click();
  const rows = page.locator(".xterm-rows");
  await expect(rows).toContainText("hello from the experiment");

  await page.getByRole("link", { name: `Back to Launch ${launchedAt(mission)}` }).click();
  await page.getByRole("link", { name: experiment }).click();
  await page.getByRole("tab", { name: "Logs" }).click();
  await expect(rows).toContainText("hello from the experiment");
  // Both the retained terminal and the reopened stream have had time to paint.
  await page.waitForTimeout(250);
  const text = await rows.innerText();
  expect(text.match(/hello from the experiment/g)).toHaveLength(1);
});

test("a long experiment action does not clip its State badge", async ({ page }) => {
  await page.route(/\/api\/v1\/operations(?:\?|$)/, (route) => route.fulfill({ json: {
    items: [{
      operation: "op-1", kind: "resume", mission: "demo", state: "succeeded",
      summary: { kind: "resume", would_do: [] },
      result: { kind: "resume", experiments: ["run/demo/000"] },
      created: "2026-12-04T00:00:00Z", finished: "2026-12-04T00:01:00Z",
      cancel_requested: false, error: null,
    }], next_cursor: null,
  } }));
  await page.goto(address);
  await page.setViewportSize({ width: 760, height: 600 });
  await page.goto(new URL("/operations", address).toString());
  const table = page.getByRole("table", { name: "Action history" });
  await expect(table.getByRole("link", { name: "Open experiment run/demo/000" })).toBeVisible();
  const badge = table.getByText("succeeded");
  await expect(badge).toBeVisible();
  expect(await badge.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
});

test("an overflowing tab strip leaves its close control clear of the scrollbar", async ({ page }) => {
  await page.goto(address);
  await page.setViewportSize({ width: 280, height: 600 });
  const pages = page.getByRole("navigation", { name: "Pages" });
  await pages.getByRole("link", { name: "Starred & tagged" }).click();
  await pages.getByRole("link", { name: "Comparisons" }).click();
  const strip = page.getByRole("tablist", { name: "Pages" });
  await expect.poll(() => strip.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  await strip.evaluate((element) => { element.scrollLeft = element.scrollWidth; });
  const close = strip.getByRole("button", { name: "Close Comparisons" });
  const box = await close.boundingBox();
  expect(box).not.toBeNull();
  const hit = await page.evaluate(({ x, y }) =>
    document.elementFromPoint(x, y)?.closest("button")?.getAttribute("aria-label"),
    { x: box!.x + box!.width / 2, y: box!.y + box!.height * 0.9 });
  expect(hit).toBe("Close Comparisons");
});

test("a tab pinned stays in a row of its own above the others, after a reload too", async ({ page }) => {
  await page.goto(address);
  await page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Comparisons" }).click();
  const strip = page.getByRole("tablist", { name: "Pages", exact: true });                     // not "Pinned pages"
  await strip.getByRole("tab", { name: "Comparisons" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Pin" }).click();
  const pinned = page.getByRole("tablist", { name: "Pinned pages" });
  const rows = async () => [(await pinned.boundingBox())!, (await strip.boundingBox())!];
  await expect(pinned.getByRole("tab")).toHaveText(["Comparisons"]);
  await expect(strip.getByRole("tab")).toHaveText(["Home"]);
  const [above, below] = await rows();
  expect(above.y + above.height).toBeLessThanOrEqual(below.y + 1);
  await page.reload();
  await expect(pinned.getByRole("tab")).toHaveText(["Comparisons"]);
  await expect(strip.getByRole("tab")).toHaveText(["Home"]);
  await pinned.getByRole("button", { name: "Unpin Comparisons" }).click();
  await expect(pinned).toHaveCount(0);
  await expect(strip.getByRole("tab")).toHaveText(["Comparisons", "Home"]);
});

test("a page of the UI can be reloaded, the token kept for this tab", async ({ page }) => {
  await page.goto(address);
  await page.goto(new URL("/launches", address).toString());
  await page.getByRole("link", { name: mission }).click();
  await page.reload();
  await expect(page.getByRole("link", { name: /^Open experiment / }).first()).toBeVisible();      // its runs, on its tree
});

test("without the token the page says the bridge refused it", async ({ page }) => {
  await page.goto(new URL("/launches", address).toString());
  await expect(page.getByText("Could not reach the bridge")).toBeVisible();
  await expect(page.getByText(/missing or wrong token/)).toBeVisible();
});
