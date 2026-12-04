// What a mission used, against a real bridge
// (src/tests/bridge/test_bridge_e2e.py): a finished mission's page shows
// its GPU time from the runs recorded here (on CPUs: none), measures its
// disk use on its host when asked, and offers to notify of its status.
import { expect, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const mission = process.env.MISSION ?? "";

test.beforeAll(() => {
  expect(address, "BRIDGE_URL: the bridge's address with its #token=").toContain("#token=");
  expect(mission, "MISSION: a finished mission").not.toBe("");
});

test("a mission's usage", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(address);
  await page.goto(new URL("/missions", address).toString());
  await page.getByRole("link", { name: mission }).click();

  await page.getByRole("button", { name: "Usage" }).click();
  const hours = page.getByRole("table", { name: "GPU time" });
  await expect(hours.getByRole("row")).toHaveCount(3);                  // a header, a run per experiment
  await expect(page.getByText("0.00 GPU-hours")).toBeVisible();
  await expect(page.getByText("from the runs of 2 of 2 experiments")).toBeVisible();

  await page.getByRole("button", { name: "Measure disk use" }).click();
  const disk = page.getByRole("table", { name: "Disk use" });
  await expect(disk.getByText("cpu/seeds/000")).toBeVisible({ timeout: 60_000 });
  await expect(disk.getByText("cpu/seeds/001")).toBeVisible();

  // Headless Chromium blocks notifications whatever is granted: the toggle
  // is there (disabled, saying why); watching is tested in vitest.
  await expect(page.getByRole("button", { name: "Notify me" })).toBeVisible();
});
