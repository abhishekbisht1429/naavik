// A dependency the session would not add (its config needs a value): a red pin on the component that
// needs it, never a node of its own; the pin offers it first, and adding it opens its card to fill in.
// Against a real bridge (src/tests/bridge/test_bridge_e2e.py).
import { expect, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";

test("a dependency that needs a config is a red pin offering it, not a node", async ({ page }) => {
  await page.goto(address);
  await expect(page).toHaveURL(/\/campaigns$/);
  await page.goto(new URL("/sessions/loader.yaml", address).toString());
  const canvas = page.getByRole("figure", { name: "Session canvas" });
  const pin = canvas.getByLabel("Pin load_batch.data_manager", { exact: true });
  await expect(pin).toBeVisible({ timeout: 15_000 });
  await expect(canvas.locator('.react-flow__node[data-id="data_manager"]')).toHaveCount(0);

  await pin.click();
  const dialog = page.getByRole("dialog", { name: "load_batch needs data_manager" });
  await expect(dialog.getByText("nothing fills it")).toBeVisible();
  const offer = dialog.getByLabel("Add data_manager");
  await expect(offer.getByText("batch_size", { exact: true })).toBeVisible();
  await offer.getByRole("button", { name: "Add data_manager" }).click();

  const card = page.getByRole("dialog", { name: "data_manager" });
  await expect(card.getByLabel("data_manager.batch_size", { exact: true })).toBeVisible();
  await expect(card.getByText("required").first()).toBeVisible();
});
