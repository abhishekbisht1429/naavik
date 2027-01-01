/** A session file that leaves values to its launch in a list, in a list's items and under keys with a dot or a number:
 * its launch box asks for each, and launches with them. */
import { expect, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const session = process.env.SESSION_FILE ?? "";

const ANSWERS = {
  "resources.asking.optimizer.groups.lr": "1",
  "resources.asking.betas.1": "2",
  "resources.asking.steps.0.size": "3",
  "resources.asking.steps.0.crop": "4",
  "resources.asking.steps.1.size": "5",
  "resources.asking.layers[block.0]": "6",
  "resources.asking.stages.3": "7",
};

test("every value asked at launch is given in the launch box, wherever it is", async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto(address);
  await expect(page).toHaveURL(/:\d+\/$/);
  await page.goto(new URL(`/sessions/${session}`, address).toString());
  await page.getByRole("button", { name: "Launch", exact: true }).click({ timeout: 30_000 });
  const dialog = page.getByRole("dialog", { name: "Launch with" });
  const asked = dialog.getByLabel("Asked at launch", { exact: true });
  await expect(asked.getByRole("textbox")).toHaveCount(Object.keys(ANSWERS).length);
  const preview = dialog.getByRole("button", { name: "Preview", exact: true });
  await expect(preview).toBeDisabled();
  for (const [place, value] of Object.entries(ANSWERS)) await asked.getByRole("textbox", { name: place }).fill(value);
  if (process.env.NAAVIK_SHOT) await page.screenshot({ path: process.env.NAAVIK_SHOT });
  await preview.click();
  const launch = dialog.getByRole("button", { name: "Launch", exact: true });
  await expect(launch).toBeEnabled({ timeout: 60_000 });
  await launch.click();
  await expect(dialog.getByText("succeeded", { exact: true })).toBeVisible({ timeout: 90_000 });
});
