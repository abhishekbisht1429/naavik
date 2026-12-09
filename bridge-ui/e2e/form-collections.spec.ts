// A component's values as fields, lists included, against a real bridge (src/tests/bridge/test_bridge_e2e.py):
// the optimizer's learning-rate schedule built on the session canvas as fields and items, not YAML; and a
// new shared optimizer made from the Components page in the same form.
import { expect, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";

test("the optimizer's schedule is filled in as fields and items, on the canvas and for a new shared component", async ({ page }) => {
  await page.goto(address);
  await expect(page).toHaveURL(/\/campaigns$/);
  await page.goto(new URL("/sessions/optim.yaml", address).toString());
  const canvas = page.getByRole("figure", { name: "Session canvas" });
  await canvas.getByLabel("Open optimizer", { exact: true }).click();
  const card = page.getByRole("dialog", { name: "optimizer" });

  // A schedule: its fields added, a stage added to its list as a card, the stage's class typed in.
  await card.getByRole("button", { name: "Add fields for optimizer.lr_scheduler" }).click();
  await card.getByRole("button", { name: "Add an item to optimizer.lr_scheduler.stages" }).click();
  const stage = card.getByRole("group", { name: "optimizer.lr_scheduler.stages.0" });
  const name = stage.getByLabel("optimizer.lr_scheduler.stages.0.name", { exact: true });
  await name.fill("Linear");   // a class name field offers the classes there are, filtered as one types
  await page.getByRole("option", { name: "LinearLR", exact: true }).click();
  await expect(stage.getByLabel("optimizer.lr_scheduler.stages.0.name", { exact: true })).toHaveValue("LinearLR", { timeout: 15_000 });
  // Auto-saved (each edit is its own save: the stage, then its name), then read back from the file.
  await expect(page.getByRole("button", { name: "No changes" })).toBeVisible({ timeout: 15_000 });
  await card.getByRole("button", { name: "Done" }).click();
  await page.reload();
  await canvas.getByLabel("Open optimizer", { exact: true }).click();
  await expect(card.getByLabel("optimizer.lr_scheduler.stages.0.name", { exact: true })).toHaveValue("LinearLR", { timeout: 15_000 });
  await card.getByRole("button", { name: "Done" }).click();

  // A new shared optimizer: the same form.
  await page.goto(new URL("/components", address).toString());
  await page.getByRole("button", { name: "New shared component" }).click();
  const dialog = page.getByRole("dialog", { name: "New shared component" });
  await dialog.getByLabel("Sources").getByText("Naavik", { exact: true }).click();
  await dialog.getByRole("tab", { name: "Resources" }).click();
  await dialog.getByLabel("New resources").getByRole("button", { name: "optimizer", exact: true }).click();
  await dialog.getByRole("button", { name: "Next" }).click();
  await expect(dialog.getByText("optimizer is required")).toBeVisible();
  await dialog.getByRole("button", { name: "Add fields for optimizer.optimizer" }).click();
  const optimizerName = dialog.getByLabel("optimizer.optimizer.name", { exact: true });
  await optimizerName.fill("AdamW");
  await page.getByRole("option", { name: "AdamW", exact: true }).click();
  // The chosen class's arguments are its fields, each with its default.
  await dialog.getByRole("button", { name: "+ kwargs" }).first().click();
  await dialog.getByRole("button", { name: "Add fields for optimizer.optimizer.kwargs" }).click();
  await expect(dialog.getByLabel("optimizer.optimizer.kwargs.lr", { exact: true })).toHaveAttribute("placeholder", "0.001");
  await dialog.getByRole("button", { name: "Add fields for optimizer.lr_scheduler" }).click();
  await dialog.getByRole("button", { name: "Add an item to optimizer.lr_scheduler.stages" }).click();
  const newStage = dialog.getByLabel("optimizer.lr_scheduler.stages.0.name", { exact: true });
  await newStage.fill("Linear");
  await page.getByRole("option", { name: "LinearLR", exact: true }).click();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByText(/^Saved to /)).toBeVisible({ timeout: 15_000 });
});
