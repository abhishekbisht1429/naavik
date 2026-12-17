// A session renamed from its card: the plan shows the mission running it rewritten, then the card is the
// renamed session's. Against a real bridge (src/tests/bridge/test_bridge_rename_e2e.py).
import { expect, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";

test("a session is renamed from its card, the mission running it rewritten", async ({ page }) => {
  await page.goto(address);
  await expect(page).toHaveURL(/\/campaigns$/);
  await page.goto(new URL("/campaigns/vit?tab=sessions", address).toString());
  const card = page.getByLabel("Session campaigns/vit/sessions/small.yaml", { exact: true });
  await expect(card).toBeVisible({ timeout: 15_000 });

  await card.getByRole("button", { name: "Rename" }).click();
  const dialog = page.getByRole("dialog", { name: "Rename small" });
  await dialog.getByLabel(/New name/).fill("tiny");
  await expect(dialog.getByText("campaigns/vit/sessions/small.yaml → campaigns/vit/sessions/tiny.yaml", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/in campaigns\/vit\/missions\/sweep.yaml/)).toBeVisible();
  await dialog.getByRole("button", { name: "Rename" }).click();

  await expect(dialog).toBeHidden();
  await expect(page.getByLabel("Session campaigns/vit/sessions/tiny.yaml", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Session campaigns/vit/sessions/small.yaml", { exact: true })).toHaveCount(0);
});
