// What a user sees in the control room, against a real bridge serving a
// mission launched on a local host (src/tests/bridge/test_bridge_e2e.py).
import { expect, type Page, test } from "@playwright/test";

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

test("the bridge's address opens the campaigns, the token out of the address", async ({ page }) => {
  const errors = errorsOf(page);
  await page.goto(address);
  await expect(page).toHaveURL(/\/campaigns$/);
  expect(page.url()).not.toContain("token");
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
  await page.goto(new URL("/missions", address).toString());
  await page.getByRole("link", { name: mission }).click();
  await expect(page).toHaveURL(new RegExp(`/missions/${mission}$`));
  await page.getByRole("link", { name: experiment }).click();
  await expect(page.getByRole("heading", { name: experiment })).toBeVisible();
  await expect(page.getByText("iteration 12 of 100")).toBeVisible();
  // Its output is in its Logs tab.
  await page.getByRole("tab", { name: "Logs" }).click();
  await expect(page.locator(".xterm-rows")).toContainText("hello from the experiment");
  await page.getByRole("button", { name: "Config" }).click();
  await expect(page.locator("pre")).toContainText("# written by the end-to-end test");
  expect(errors).toEqual([]);
});

test("a page of the UI can be reloaded, the token kept for this tab", async ({ page }) => {
  await page.goto(address);
  await page.goto(new URL("/missions", address).toString());
  await page.getByRole("link", { name: mission }).click();
  await page.reload();
  await expect(page.getByRole("table", { name: "Experiments" })).toBeVisible();
});

test("without the token the page says the bridge refused it", async ({ page }) => {
  await page.goto(new URL("/missions", address).toString());
  await expect(page.getByText("The bridge cannot be read")).toBeVisible();
  await expect(page.getByText(/missing or wrong token/)).toBeVisible();
});
