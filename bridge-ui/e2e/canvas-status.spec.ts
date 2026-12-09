// The session canvas's errors and warnings: one icon at its top right, their list folded open below it
// on a click; with auto-save on, an edit saves without a panel showing up and going again, and the icon
// keeps what it knew while the edit is checked and saved. Against a real bridge
// (src/tests/bridge/test_bridge_e2e.py), a session with an error: load_batch's data_manager not there.
import { expect, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";

test("the canvas's status says what is wrong, and an edit saving by itself does not flash anything", async ({ page }) => {
  await page.goto(address);
  await expect(page).toHaveURL(/\/campaigns$/);
  await page.goto(new URL("/sessions/loader.yaml", address).toString());
  const canvas = page.getByRole("figure", { name: "Session canvas" });
  const status = canvas.getByRole("button", { name: /^Errors and warnings: / });
  await expect(status).toHaveAttribute("data-level", "error", { timeout: 15_000 });
  await expect(page.getByRole("switch", { name: "Auto-save" })).toBeChecked();

  // From here on: every look the icon has, and whether the Changes panel ever shows.
  await page.evaluate(() => {
    const seen = { levels: [] as string[], changes: false };
    (window as unknown as { seen: typeof seen }).seen = seen;
    const look = () => {
      const level = document.querySelector('[aria-label^="Errors and warnings: "]')?.getAttribute("data-level");
      if (level && seen.levels.at(-1) !== level) seen.levels.push(level);
      if (document.querySelector('section[aria-label="Changes"]')) seen.changes = true;
    };
    look();
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, attributes: true });
  });

  // Folded until clicked: the component with the error, which opens its card.
  await expect(page.getByRole("region", { name: "Errors and warnings" })).toHaveCount(0);
  await status.click();
  const list = page.getByRole("region", { name: "Errors and warnings" });
  const loadBatch = list.getByRole("group", { name: "load_batch: errors" });
  await expect(loadBatch.getByText(/'data_manager'/)).toBeVisible();

  // An edit, saved by itself.
  await canvas.getByRole("button", { name: "Open Session settings" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("session_config.max_iterations", { exact: true }).fill("3");
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("status").filter({ hasText: /^Saved/ })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "No changes" })).toBeVisible();
  await expect(status).toHaveAttribute("data-level", "error");
  const seen = await page.evaluate(() => (window as unknown as { seen: { levels: string[]; changes: boolean } }).seen);
  expect(seen).toEqual({ levels: ["error"], changes: false });

  // The list stays open through it; its component opens its card.
  await loadBatch.getByRole("button", { name: "load_batch" }).click();
  await expect(page.getByRole("dialog", { name: "load_batch" })).toBeVisible();
});
