/** A step whose written keys cannot be told before it is built: placed by what it reads, warned about with the reason,
 * and the step that reads what it writes has no number yet. */
import { expect, type Page, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const session = process.env.SESSION_FILE ?? "";
const shot = async (page: Page, name: string) => {
  const path = process.env.NAAVIK_SHOT?.replace(".png", `-${name}.png`);
  if (path) await page.screenshot({ path });
};

test("the canvas numbers the steps it can place, and says why it cannot place the others", async ({ page }) => {
  await page.goto(address);
  await expect(page).toHaveURL(/:\d+\/$/);
  await page.goto(new URL(`/sessions/${session}`, address).toString());
  for (const [name, runs] of [["read_images", "1st"], ["encode", "2nd"], ["mask_loss", "3rd"]] as const) {
    await expect(page.getByRole("button", { name: `${name} runs ${runs}` })).toBeVisible({ timeout: 60_000 });
  }
  const pending = page.getByRole("button", { name: /^use_loss: order pending\./ });
  await expect(pending).toHaveAccessibleName(/It reads 'loss', and what mask_loss writes is not known yet/);
  await shot(page, "canvas");

  await page.getByRole("button", { name: "Errors and warnings: 2 warnings" }).click();
  const loss = page.getByRole("group", { name: "mask_loss: warnings" });
  await expect(loss).toContainText("context_writes() (proj_keys/__init__.py, line");
  await expect(loss).toContainText("uses self._distribution_loss, which is not there before the component is built");
  await shot(page, "list");
  await loss.getByRole("button", { name: "mask_loss" }).click();
  const card = page.getByRole("dialog");
  await expect(card.getByText("Not all it reads and writes is known yet")).toBeVisible();
  await expect(card.getByText(/Use writes\(cls, cfg\) or @writes instead/)).toBeVisible();
  await shot(page, "card");
});
