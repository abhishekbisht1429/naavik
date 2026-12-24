// The analysis mission analysis-builder.spec.ts saved, committed by the test
// (src/tests/bridge/test_bridge_e2e.py): opened, previewed with no problem,
// and launched over the checkpoint it names.
import { expect, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const missionFile = process.env.MISSION_FILE ?? "";

test.beforeAll(() => {
  expect(address, "BRIDGE_URL: the bridge's address with its #token=").toContain("#token=");
  expect(missionFile, "MISSION_FILE: the committed analysis mission file").not.toBe("");
});

test("a committed analysis mission is launched over the picked checkpoint", async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto(address);
  // Mission files, all campaigns' (each campaign's page lists its own).
  await page.goto(new URL("/missions", address).toString());
  // Its card, opened by its title: the mission's name (its file's when it gives none), linking its page.
  await page.getByLabel(`Mission ${missionFile}`, { exact: true }).locator(`a[href="/missions/${missionFile}"]`).click();
  await page.getByRole("button", { name: "Preview launch" }).click();
  await expect(page.getByRole("table", { name: "Experiments" })).toContainText("cpu/seeds/000 @ 2", { timeout: 60_000 });
  // One box: what it would launch, what launching would do, and Launch, which runs it as shown and is followed there.
  const dialog = page.getByRole("dialog", { name: "New launch" });
  const launch = dialog.getByRole("button", { name: "Launch", exact: true });
  await expect(launch).toBeEnabled({ timeout: 30_000 });
  await launch.click();
  await expect(dialog.getByText("succeeded", { exact: true })).toBeVisible({ timeout: 90_000 });
  await expect(dialog.getByRole("alert").filter({ hasText: "It did" })).toContainText("submitted");
});
  await expect(launch).toBeEnabled({ timeout: 30_000 });
  await launch.click();
  await page.getByRole("dialog", { name: "Launch" }).getByRole("button", { name: "Confirm" }).click();
  const drawer = page.getByRole("dialog", { name: "Launch" });
  await expect(drawer.getByText("succeeded", { exact: true })).toBeVisible({ timeout: 90_000 });
  await expect(drawer.getByRole("alert").filter({ hasText: "It did" })).toContainText("submitted");
});
