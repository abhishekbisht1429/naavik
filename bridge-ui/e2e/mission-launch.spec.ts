// The mission file mission-builder.spec.ts saved, committed by the test
// (src/tests/bridge/test_bridge_e2e.py): opened from the list, previewed with
// no problem, and launched.
import { expect, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const missionFile = process.env.MISSION_FILE ?? "";

test.beforeAll(() => {
  expect(address, "BRIDGE_URL: the bridge's address with its #token=").toContain("#token=");
  expect(missionFile, "MISSION_FILE: the committed mission file").not.toBe("");
});

test("a committed mission file is launched from its mission page", async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto(address);
  await expect(page).toHaveURL(/\/campaigns$/);
  // Mission files, all campaigns' (each campaign's page lists its own).
  await page.goto(new URL("/missions", address).toString());
  // Its card, opened by its name (the file's name without folder or extension).
  const missionName = missionFile.replace(/^.*\//, "").replace(/\.ya?ml$/, "");
  await page.getByLabel(`Mission ${missionFile}`, { exact: true }).getByRole("link", { name: missionName, exact: true }).click();
  await expect(page.getByRole("region", { name: "Launches" })).toBeVisible();
  await page.getByRole("button", { name: "Preview launch" }).click();
  await expect(page.getByRole("table", { name: "Experiments" })).toContainText("run/base/001", { timeout: 60_000 });

  const launch = page.getByRole("button", { name: "Launch", exact: true });
  await expect(launch).toBeEnabled({ timeout: 30_000 });
  await launch.click();
  const dialog = page.getByRole("dialog", { name: "Launch" });
  await expect(dialog.getByRole("list", { name: "What it would do" })).toContainText("run/base/001");
  await dialog.getByRole("button", { name: "Confirm" }).click();
  const drawer = page.getByRole("dialog", { name: "Launch" });
  await expect(drawer.getByText("succeeded", { exact: true })).toBeVisible({ timeout: 90_000 });
  await expect(drawer.getByRole("alert").filter({ hasText: "It did" })).toContainText("submitted");
});
