// A mission that ran on a cluster compared in the control room, against a
// real bridge: its metrics are not here, so the page fetches them (the Fetch
// operation, without checkpoints or logs) and then compares them
// (src/tests/bridge/test_bridge_e2e.py, the fake cluster's mission).
import { expect, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const mission = process.env.MISSION ?? "";

test.beforeAll(() => {
  expect(address, "BRIDGE_URL: the bridge's address with its #token=").toContain("#token=");
  expect(mission, "MISSION: the mission to compare").not.toBe("");
});

test("a mission from a cluster is fetched from the page, then its sessions compared", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(address);
  await expect(page).toHaveURL(/\/campaigns$/);
  await page.goto(new URL(`/comparisons?mission=${encodeURIComponent(JSON.stringify([mission]))}`, address).toString());

  await expect(page.getByText("Not fetched yet")).toBeVisible();
  await page.getByRole("button", { name: `Fetch ${mission}'s metrics` }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("list", { name: "What it would do" })).toBeVisible();
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByText("succeeded").first()).toBeVisible({ timeout: 60_000 });

  // Asked again by itself once the fetch succeeded.
  await expect(page.getByRole("table", { name: "Sessions" }).getByRole("row")).toHaveCount(5, { timeout: 30_000 });
  await expect(page.getByLabel("Fetched copies")).toContainText("is read from a copy fetched from");
  await expect(page.getByRole("button", { name: `Fetch ${mission} again` })).toBeVisible();
});
