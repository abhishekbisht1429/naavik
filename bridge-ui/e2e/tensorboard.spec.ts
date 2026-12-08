// The TensorBoard command of a comparison, against a real bridge
// (src/tests/bridge/test_bridge_e2e.py): each session compared under its
// session id, to copy.
import { expect, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const mission = process.env.MISSION ?? "";

test.beforeAll(() => {
  expect(address, "BRIDGE_URL: the bridge's address with its #token=").toContain("#token=");
  expect(mission, "MISSION: a mission whose sessions write scalars").not.toBe("");
});

test("a comparison gives the TensorBoard command of its sessions", async ({ page }) => {
  await page.goto(address);
  await page.getByRole("link", { name: "Comparisons" }).click();
  await page.getByRole("combobox", { name: "Launches" }).click();
  await page.getByRole("option", { name: mission, exact: true }).click();
  await page.keyboard.press("Escape");
  const sessions = page.getByRole("table", { name: "Sessions" });
  await expect(sessions).toBeVisible({ timeout: 60_000 });
  const command = page.getByLabel("The TensorBoard command");
  await expect(command).toContainText("tensorboard --logdir_spec");
  for (const id of await sessions.locator("tbody tr td:first-child").allInnerTexts()) {
    if (id.trim()) await expect(command).toContainText(`${id.trim()}:`);
  }
  await expect(page.getByRole("button", { name: "Copy the command" })).toBeVisible();
});
