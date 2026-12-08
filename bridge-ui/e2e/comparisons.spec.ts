// Sessions of a mission compared in the control room, against a real bridge
// serving a repository with a mission that ran on this machine: two seeds
// of one setting, each with TensorBoard scalars (src/tests/bridge/test_bridge_e2e.py).
import { expect, type Page, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const mission = process.env.MISSION ?? "";

test.beforeAll(() => {
  expect(address, "BRIDGE_URL: the bridge's address with its #token=").toContain("#token=");
  expect(mission, "MISSION: the mission to compare").not.toBe("");
});

/** Open `path` of the UI in this tab, the token taken from the address first. */
async function open(page: Page, path: string): Promise<void> {
  await page.goto(address);
  await expect(page).toHaveURL(/\/campaigns$/);
  await page.goto(new URL(path, address).toString());
}

test("a mission's sessions are compared: its seed group, its sessions and their curves", async ({ page }) => {
  test.setTimeout(90_000);
  await open(page, "/comparisons");
  await page.getByRole("combobox", { name: "Launches" }).click();
  await page.getByRole("option", { name: mission, exact: true }).click();
  await page.keyboard.press("Escape");
  const metrics = page.getByRole("combobox", { name: "Metrics" });
  await metrics.fill("loss:min");
  await metrics.press("Enter");
  await expect(page).toHaveURL(/metric=.*loss%3Amin/);

  const groups = page.getByRole("table", { name: "Seed groups" });
  await expect(groups).toContainText("(n=2)");
  const sessions = page.getByRole("table", { name: "Sessions" });
  await expect(sessions.getByRole("row")).toHaveCount(3);

  const curve = page.getByRole("figure", { name: "loss curves" });
  await expect(curve.locator("canvas")).toBeVisible();
  await expect(curve.locator(".u-legend")).toContainText("mean");

  // The address is the comparison: opened again, it is the same one.
  await page.reload();
  await expect(page.getByRole("table", { name: "Seed groups" })).toContainText("(n=2)");
});
