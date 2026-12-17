// A session deleted from its card, found in Deleted with its text as deleted, then restored: its card is back.
// Against a real bridge (src/tests/bridge/test_bridge_deletion_e2e.py).
import { expect, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";

test("a session is deleted from its card, found in Deleted and restored", async ({ page }) => {
  await page.goto(address);
  await expect(page).toHaveURL(/\/campaigns$/);
  await page.goto(new URL("/campaigns/vit?tab=sessions", address).toString());
  const card = page.getByLabel("Session campaigns/vit/sessions/small.yaml", { exact: true });
  await expect(card).toBeVisible({ timeout: 15_000 });

  await card.getByRole("button", { name: "Delete" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete small" });
  await expect(dialog.getByText("campaigns/vit/sessions/small.yaml", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(dialog).toBeHidden();
  await expect(card).toHaveCount(0);

  await page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Deleted" }).click();
  const deletion = page.getByLabel("Deletion: delete campaigns/vit/sessions/small.yaml", { exact: true });
  await expect(deletion).toBeVisible();
  await deletion.getByRole("button", { name: "Open" }).click();
  await deletion.getByRole("button", { name: "Show as deleted" }).click();
  await expect(deletion.getByLabel("campaigns/vit/sessions/small.yaml as deleted")).toContainText("max_iterations: 2");

  await deletion.getByRole("button", { name: "Restore" }).click();
  const restore = page.getByRole("dialog", { name: "Restore what was deleted" });
  await expect(restore.getByText("1 file comes back as it was.")).toBeVisible();
  await restore.getByRole("button", { name: "Restore" }).click();
  await expect(restore).toBeHidden();
  await expect(deletion.getByText("Restored", { exact: true })).toBeVisible();

  await page.goto(new URL("/campaigns/vit?tab=sessions", address).toString());
  await expect(page.getByLabel("Session campaigns/vit/sessions/small.yaml", { exact: true })).toBeVisible({ timeout: 15_000 });
});
