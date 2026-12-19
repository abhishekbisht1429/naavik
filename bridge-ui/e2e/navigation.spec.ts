// Getting around the control room, against a real bridge (src/tests/bridge/test_bridge_navigation_e2e.py): the
// trail under the tabs, and a closed tab opened again.
import { expect, type Locator, type Page, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const training = process.env.TRAINING ?? "";
const analysis = process.env.ANALYSIS ?? "";

// A launch's short name says when it was made in the browser's zone.
test.use({ timezoneId: "UTC", viewport: { width: 1600, height: 1000 } });

const trail = (page: Page) => page.getByRole("navigation", { name: "Trail" });
/** A picture of the page, when asked for (`SHOT`); of a `drawing`, once it has stopped moving. */
const shot = async (page: Page, name: string, drawing?: Locator) => {
  if (!process.env.SHOT) return;
  if (drawing) await still(drawing);
  await page.screenshot({ path: `${process.env.SHOT}-${name}.png` });
};
/** Waits until `drawing` is the same twice, a moment apart. */
async function still(drawing: Locator): Promise<void> {
  let before: Buffer | null = null;
  await expect.poll(async () => {
    const now = await drawing.screenshot();
    const same = before !== null && before.equals(now);
    before = now;
    return same;
  }, { intervals: [500], timeout: 30_000, message: "the dots settle" }).toBe(true);
}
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

test("Home draws missions and sessions by their type, and launches with their experiments, which open their pages", async ({ page }) => {
  // A launch's experiments are known here once it has been looked at.
  for (const [launch, experiment] of [[training, "j/small/001"], [analysis, "j/probe/000"]]) {
    await page.goto(at(`/launches/${launch}`));
    await expect(page.getByRole("link", { name: `Open experiment ${experiment}` })).toBeVisible();
  }
  await page.goto(address);
  const legend = page.getByLabel("Colours");
  for (const group of ["Training missions", "Analysis missions", "Mixed missions", "Training sessions", "Analysis sessions"]) {
    await expect(legend.getByRole("button", { name: group, exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: /^Shown: \d+ of \d+ kinds$/ }).click();
  await page.getByRole("checkbox", { name: "Launches (2)" }).check();
  await page.getByRole("checkbox", { name: "Experiments (5)" }).check();
  await page.keyboard.press("Escape");
  await page.getByText("Tiers", { exact: true }).click();
  await shot(page, "home", page.getByRole("img", { name: "Files and launches" }));
  await page.getByText("List", { exact: true }).click();
  const list = page.getByRole("table", { name: "Shown" });
  await expect(list.getByRole("row", { name: /both\.yaml mixed mission/ })).toBeVisible();
  await expect(list.getByRole("row", { name: new RegExp(`${analysis} analysis launch`) })).toBeVisible();
  await list.getByRole("row", { name: /j\/small\/001/ }).getByRole("button", { name: "Open" }).click();
  await expect(page).toHaveURL(new RegExp(`/launches/${training}/experiments/j/small/001$`));
  await expect(trail(page).locator("[aria-current]")).toHaveText("Experiment small/001");
});
