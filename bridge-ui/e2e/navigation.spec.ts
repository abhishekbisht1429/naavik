// Getting around the control room, against a real bridge (src/tests/bridge/test_bridge_navigation_e2e.py): the
// trail under the tabs, and a closed tab opened again.
import { expect, type Page, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const training = process.env.TRAINING ?? "";
const analysis = process.env.ANALYSIS ?? "";

// A launch's short name says when it was made in the browser's zone.
test.use({ timezoneId: "UTC", viewport: { width: 1600, height: 1000 } });

const trail = (page: Page) => page.getByRole("navigation", { name: "Trail" });
const shot = async (page: Page, name: string) => {
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${name}.png` });
};
/** `address` at another page: its token is after the page's path. */
const at = (path: string) => address.replace(/\/#/, `${path}#`);

test("a tab's trail is the way it came, from where its first page belongs; it comes back with a closed tab", async ({ page }) => {
  await page.goto(at(`/launches/${analysis}`));
  await expect(trail(page)).toHaveText("Campaign vitMission sweepLaunch 12-07 05:57Analysis 12-08 09:10");
  await shot(page, "analysis");

  await trail(page).getByRole("link", { name: "Launch 12-07 05:57" }).click();
  await expect(page).toHaveURL(new RegExp(`/launches/${training}$`));
  await expect(trail(page).locator("[aria-current]")).toHaveText("Launch 12-07 05:57");
  await expect(trail(page).getByRole("link", { name: "Analysis 12-08 09:10" })).toHaveAttribute("data-later", "true");
  await shot(page, "back");

  await page.reload();
  await expect(trail(page)).toHaveText("Campaign vitMission sweepLaunch 12-07 05:57Analysis 12-08 09:10");
  await expect(page.getByRole("tab")).toHaveCount(1);

  await page.getByRole("tab", { selected: true }).locator("..").getByRole("button", { name: /^Close/ }).click();
  await expect(trail(page)).toHaveText("Launches");
  await page.getByRole("button", { name: "Reopen closed tab" }).click();
  await expect(page).toHaveURL(new RegExp(`/launches/${training}$`));
  await expect(trail(page).getByRole("link", { name: "Mission sweep" })).toBeVisible();

  // Too narrow for every page: the middle folds into a menu.
  await page.setViewportSize({ width: 420, height: 900 });
  await trail(page).getByRole("button", { name: /more page/ }).first().click();
  await expect(page.getByRole("menuitem").first()).toBeVisible();
  await shot(page, "folded");
});
