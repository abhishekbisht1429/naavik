// Extending a finished mission and missions run after one another, against
// a real bridge (src/tests/bridge/test_bridge_e2e.py): the mission page
// says what runs after it (and the other what it runs after), and its
// finished experiments are extended with a changed setting, to the
// attempt it submits.
import { expect, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const mission = process.env.MISSION ?? "";
const next = process.env.NEXT ?? "";

test.beforeAll(() => {
  expect(address, "BRIDGE_URL: the bridge's address with its #token=").toContain("#token=");
  expect(mission, "MISSION: a finished mission with checkpoints").not.toBe("");
  expect(next, "NEXT: a mission launched after it").not.toBe("");
});

test("a mission's chain, and extending it", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto(address);
  await page.goto(new URL("/missions", address).toString());
  await page.getByRole("link", { name: next }).click();
  await page.getByRole("button", { name: "Mission dependencies" }).click();
  await expect(page.getByText("Runs after", { exact: true })).toBeVisible();
  await expect(page.getByText("(they had ended when it was launched)")).toBeVisible();
  await page.getByRole("link", { name: mission }).click();
  const dependencies = page.getByRole("button", { name: "Mission dependencies" });
  if ((await dependencies.getAttribute("aria-expanded")) === "false") await dependencies.click();
  await expect(page.getByText("Runs after it")).toBeVisible();
  await expect(page.getByRole("link", { name: next })).toBeVisible();

  await page.locator("summary").filter({ hasText: /^More actions$/ }).click();
  await page.getByRole("button", { name: "Extend…" }).click();
  const form = page.getByRole("dialog", { name: "Extend finished experiments" });
  await form.getByLabel("Overrides").fill("session_config.max_iterations=80");
  await form.getByRole("button", { name: "Extend", exact: true }).click();

  const shown = page.getByRole("dialog", { name: "Extend", exact: true });
  await expect(shown.getByRole("list", { name: "What it would do" })).toBeVisible({ timeout: 60_000 });
  await shown.getByRole("button", { name: "Confirm" }).click();
  await expect(
    page.getByText("attempt 2: 2 experiments extended with session_config.max_iterations=80"),
  ).toBeVisible({ timeout: 90_000 });
});
