// A fine-tuning session's import (src/tests/bridge/test_bridge_e2e.py): its
// checkpoint chosen from a training launch on the session canvas, written as
// a reference to that launch's checkpoint and saved; the test then launches it.
import { expect, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const mission = process.env.MISSION ?? "";
const sessionFile = process.env.SESSION_FILE ?? "";

test.beforeAll(() => {
  expect(address, "BRIDGE_URL: the bridge's address with its #token=").toContain("#token=");
  expect(mission, "MISSION: the training launch").not.toBe("");
  expect(sessionFile, "SESSION_FILE: the fine-tuning session file").not.toBe("");
});

test("an import's checkpoint is chosen from a training launch and saved as a reference", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(address);
  await expect(page).toHaveURL(/:\d+\/$/);
  await page.goto(new URL(`/sessions/${sessionFile}`, address).toString());
  const canvas = page.getByRole("figure", { name: "Session canvas" });
  await canvas.getByRole("button", { name: "Open import_components.integration_ddp_model", exact: true }).click();
  const imported = page.getByRole("dialog", { name: "import_components.integration_ddp_model" });
  const field = imported.getByLabel("import_components.integration_ddp_model.checkpoint", { exact: true });
  await imported.getByRole("button", { name: "Choose a checkpoint for import_components.integration_ddp_model.checkpoint" }).click();

  const picker = page.getByRole("dialog", { name: /^Choose a checkpoint for / });
  await picker.getByRole("combobox", { name: "Launch" }).click();
  await page.getByRole("option", { name: /· train/ }).click();
  await picker.getByRole("checkbox", { name: "Select cpu/seeds/000 at 2" }).click({ timeout: 60_000 });
  await expect(picker.getByLabel("Chosen checkpoints")).toContainText(`launch:${mission}/cpu/seeds/000@2`);
  await picker.getByRole("button", { name: "Use this checkpoint" }).click();
  await expect(picker).toHaveCount(0);

  await expect(field).toHaveValue(`launch:${mission}/cpu/seeds/000@2`);
  await expect(imported.getByLabel("The checkpoint it names")).toContainText(`cpu/seeds/000 of ${mission}, iteration 2`);
  // Saved by itself (auto-save is on unless turned off).
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible({ timeout: 30_000 });
});
