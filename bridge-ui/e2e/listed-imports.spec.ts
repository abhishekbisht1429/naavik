/** Several components of one checkpoint imported together: chosen in one dialog, each drawn with an output of its own,
 * saved as one entry, and taken out one by one. */
import { expect, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const PICKED = ["pooled_patch_transformer", "patch_transformer"];

test("components of one checkpoint are imported together and taken out one by one", async ({ page }) => {
  await page.goto(address);
  await expect(page).toHaveURL(/:\d+\/$/);
  await page.goto(new URL("/sessions/plain.yaml", address).toString());
  await page.getByRole("button", { name: "Insert", exact: true }).click({ timeout: 15_000 });
  const picker = page.getByRole("dialog", { name: "Insert" });
  await picker.getByText("From a checkpoint").click();
  await picker.getByRole("button", { name: "ask the checkpoint at launch" }).click();
  for (const name of PICKED) await picker.getByRole("button", { name, exact: true }).click();
  await picker.getByLabel("Instance suffix").fill("pre");
  if (process.env.NAAVIK_SHOT) await page.screenshot({ path: process.env.NAAVIK_SHOT.replace(".png", "-picker.png") });
  await picker.getByRole("button", { name: "Insert", exact: true }).click();
  for (const name of PICKED) await expect(page.getByLabel(`Open ${name}#pre`).first()).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: /^Errors and warnings/ }).click();
  await expect(page.getByRole("group", { name: `${PICKED.map((name) => `${name}#pre`).join(", ")}: not checked`, exact: true })).toHaveCount(1);
  if (process.env.NAAVIK_SHOT) await page.screenshot({ path: process.env.NAAVIK_SHOT });
  await page.getByRole("button", { name: /^Errors and warnings/ }).click();

  await page.getByLabel("Open patch_transformer#pre").first().click();
  const dialog = page.getByRole("dialog", { name: "patch_transformer#pre" });
  await expect(dialog.getByLabel("Imported together")).toContainText("pooled_patch_transformer#pre");
  await expect(dialog.getByLabel("Instance suffix")).toHaveCount(0);
  if (process.env.NAAVIK_SHOT) await page.screenshot({ path: process.env.NAAVIK_SHOT.replace(".png", "-dialog.png") });
  await dialog.getByRole("button", { name: "Remove this component" }).click();
  await expect(page.getByLabel("Open patch_transformer#pre")).toHaveCount(0);
  await page.getByLabel("Open pooled_patch_transformer#pre").first().click();
  await page.getByRole("button", { name: "Remove the import" }).click();
  await expect(page.getByLabel("Open pooled_patch_transformer#pre")).toHaveCount(0);
});
