/** A model a component needs and the session does not name is not added by itself: its pin is red and offers what may
 * fill it. What is added by itself says what needs it, and offers something else. */
import { expect, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";

test("a model is chosen, never added by itself; a helper that is can be replaced from its card", async ({ page }) => {
  await page.goto(address);
  await expect(page).toHaveURL(/:\d+\/$/);
  await page.goto(new URL("/sessions/tuned.yaml", address).toString());

  // The model: not drawn, its pin unfilled; another component chosen for it there.
  const needed = page.getByLabel("Pin prompted_model.pooled_patch_transformer");
  await expect(needed).toBeVisible({ timeout: 15_000 });
  await expect(page.getByLabel("Open pooled_patch_transformer", { exact: true })).toHaveCount(0);
  if (process.env.NAAVIK_SHOT) await page.screenshot({ path: process.env.NAAVIK_SHOT });
  await needed.click();
  const choice = page.getByRole("dialog", { name: "prompted_model needs pooled_patch_transformer" });
  await expect(choice.getByText("nothing fills it", { exact: true })).toBeVisible();
  await expect(choice.getByRole("button", { name: "Add pooled_patch_transformer" })).toBeVisible();
  if (process.env.NAAVIK_SHOT) await page.screenshot({ path: process.env.NAAVIK_SHOT.replace(".png", "-pin.png") });
  await choice.getByRole("row", { name: /my_backbone/ }).getByLabel("This component only").click();
  await expect(page.getByLabel("Output my_backbone to prompted_model.pooled_patch_transformer")).toBeVisible();

  // The helper: nothing to decide in it, so it is there; its card says what needs it and leads to the choice.
  await page.getByLabel("Open prompt_cache", { exact: true }).click();
  await expect(page.getByRole("group", { name: "Needed by" })).toContainText("prompted_model needs it.");
  if (process.env.NAAVIK_SHOT) await page.screenshot({ path: process.env.NAAVIK_SHOT.replace(".png", "-card.png") });
  await page.getByRole("button", { name: "Use something else for prompted_model" }).click();
  await page.getByRole("dialog", { name: "prompted_model needs prompt_cache" })
    .getByRole("row", { name: /my_cache/ }).getByLabel("This component only").click();
  await expect(page.getByLabel("Output my_cache to prompted_model.prompt_cache")).toBeVisible();
  await expect(page.getByLabel("Open prompt_cache", { exact: true })).toHaveCount(0);
});
