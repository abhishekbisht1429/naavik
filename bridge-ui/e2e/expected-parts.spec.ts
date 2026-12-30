/** Dependencies wired to parts of an import whose checkpoint a launch gives: drawn as expected from its card (dashed),
 * said to be unchecked, and taken out with the import. */
import { expect, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const PARTS = ["patch_embedding", "positional_embedding", "sequence_encoder"];

test("the parts an import given at launch is to bring are drawn as expected and go with it", async ({ page }) => {
  await page.goto(address);
  await expect(page).toHaveURL(/:\d+\/$/);
  await page.goto(new URL("/sessions/tuned.yaml", address).toString());
  for (const part of PARTS) {
    const pin = page.getByLabel(`Pin patch_transformer.${part}`);
    await expect(pin).toBeVisible({ timeout: 15_000 });
    await expect(pin).toHaveCSS("border-top-style", "dashed");
    await expect(page.getByLabel(`Output pooled_patch_transformer#imported to patch_transformer.${part}`)).toBeVisible();
    const wire = page.locator(`[data-id^="requires-patch_transformer-"][data-id$="-${part}"] path`).first();
    await expect(wire).toHaveCSS("stroke-dasharray", /3(px)?, 4(px)?/);
  }
  await page.getByRole("button", { name: /^Errors and warnings/ }).click();
  await expect(page.getByRole("group", { name: "patch_transformer: not checked", exact: true })).toContainText(
    "patch_embedding uses conv_patch_embedding#imported, expected from import_components.pooled_patch_transformer");
  if (process.env.NAAVIK_SHOT) await page.screenshot({ path: process.env.NAAVIK_SHOT });
  await page.getByRole("button", { name: /^Errors and warnings/ }).click();

  await page.getByLabel("Open import_components.pooled_patch_transformer").first().click();
  await page.getByRole("button", { name: "Remove the import" }).click();
  await expect(page.getByLabel("Open import_components.pooled_patch_transformer")).toHaveCount(0);
  for (const part of PARTS) {
    await expect(page.getByLabel(`Pin patch_transformer.${part}`)).not.toHaveCSS("border-top-style", "dashed");
  }
  if (process.env.NAAVIK_SHOT) await page.screenshot({ path: process.env.NAAVIK_SHOT.replace(".png", "-removed.png") });
});
