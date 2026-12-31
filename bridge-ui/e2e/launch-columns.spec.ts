// Which fine-tune started from which hyperparameters, and how it scored
// (src/tests/bridge/test_bridge_launch_columns_e2e.py): on the launch's page and in the dialog a checkpoint is chosen
// in, down to the checkpoint taken. SCREENSHOTS: a folder to keep pictures of each in.
import { expect, type Locator, type Page, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const mission = process.env.MISSION ?? "";
const sessionFile = process.env.SESSION_FILE ?? "";
const shots = process.env.SCREENSHOTS;

const shot = async (of: Page | Locator, name: string) => {
  if (!shots) return;
  await new Promise((done) => setTimeout(done, 400));       // what opens is open
  await of.screenshot({ path: `${shots}/${name}.png` });
};
const heading = (tree: Locator, name: string) => tree.getByRole("button", { name: new RegExp(`^Level ${name}:`) });
const run = (tree: Locator, at: number) => tree.getByRole("treeitem", { name: new RegExp(`\\(default/sweep/00${at}\\)`) });

test.beforeEach(async ({ page }) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(15_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(address);
  await expect(page).toHaveURL(/:\d+\/$/);
});

test("a launch's page says what each run started from and how it scored, by the outcome chosen", async ({ page }) => {
  await page.goto(new URL(`/launches/${mission}`, address).toString());
  const tree = page.locator(".experiment-tree").first();
  await expect(heading(tree, "source lr")).toBeVisible({ timeout: 60_000 });
  await expect(heading(tree, "source weight_decay")).toBeVisible();
  await expect(run(tree, 2)).toHaveAccessibleName(/pretraining_using_dct_loss.*002.*score 0\.7\d+, the best/);
  await shot(page, "launch-page");

  await heading(tree, "source lr").click();
  await expect(page.getByRole("menuitem", { name: "Compare by source lr" })).toBeVisible();
  await shot(page, "launch-page-heading-menu");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Outcome" }).click();
  await shot(page, "launch-page-outcome");
  await page.getByRole("button", { name: /validation\/loss/ }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Outcome" })).toContainText("lower is better");
  await expect(run(tree, 2)).toHaveAccessibleName(/score 0\.\d+, the best/);
});

test("a checkpoint is chosen knowing the hyperparameters its run started from and its score", async ({ page }) => {
  await page.goto(new URL(`/sessions/${sessionFile}`, address).toString());
  const canvas = page.getByRole("figure", { name: "Session canvas" });
  await canvas.getByRole("button", { name: "Open import_components.integration_ddp_model", exact: true }).click();
  const imported = page.getByRole("dialog", { name: "import_components.integration_ddp_model" });
  await imported.getByRole("button", { name: "Choose a checkpoint for import_components.integration_ddp_model.checkpoint" }).click();
  const picker = page.getByRole("dialog", { name: /^Choose a checkpoint for / });
  await picker.getByRole("combobox", { name: "Launch" }).click();
  await page.getByRole("option", { name: /finetuning/ }).first().click();
  const tree = picker.locator(".experiment-tree");
  await expect(heading(tree, "source lr")).toBeVisible({ timeout: 60_000 });
  await expect(run(tree, 2)).toHaveAccessibleName(/the best/);
  await tree.scrollIntoViewIfNeeded();
  await shot(page, "picker");

  // More columns than fit: they scroll sideways, the checkpoints and the scores held where they are.
  await picker.getByRole("button", { name: "Add column" }).click();
  await page.getByRole("menuitem", { name: /^More/ }).click();
  await expect(page.getByText("Of the run it started from")).toBeVisible();
  await shot(page, "picker-add-column");
  await page.keyboard.press("Escape");                       // the list alone: the dialog stays
  await expect(page.getByText("Of the run it started from")).toHaveCount(0);
  await picker.getByRole("button", { name: "Outcome" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("group", { name: "From its own sessions" })).toHaveCount(0);
  await expect(picker).toBeVisible();
  for (const name of ["source initial_weight", "source dataset_size", "source checkpoint_every"]) {
    await picker.getByRole("button", { name: "Add column" }).click();
    await page.getByRole("menuitem", { name: /^More/ }).click();
    await page.getByRole("textbox", { name: "Find a setting" }).fill(name);
    await page.getByRole("menuitem", { name: `Split by ${name} too` }).click();
    await expect(heading(tree, name)).toBeAttached();
  }
  const scroller = tree.locator("[data-columns-scroll]");
  await expect(scroller).toHaveCount(1);
  const score = tree.getByText("★ best");
  const before = (await score.boundingBox())!.x;
  await shot(page, "picker-many-columns");
  await scroller.evaluate((box) => { box.scrollLeft = box.scrollWidth; });
  await expect.poll(async () => (await heading(tree, "source checkpoint_every").boundingBox())!.x).toBeLessThan(before);
  expect(Math.abs((await score.boundingBox())!.x - before)).toBeLessThan(2);
  await shot(page, "picker-many-columns-scrolled");

  await picker.getByRole("checkbox", { name: "Select default/sweep/002 at 4" }).click();
  await picker.getByRole("button", { name: "Use this checkpoint" }).click();
  await expect(imported.getByLabel("import_components.integration_ddp_model.checkpoint", { exact: true }))
    .toHaveValue(`launch:${mission}/default/sweep/002@4`);
});
