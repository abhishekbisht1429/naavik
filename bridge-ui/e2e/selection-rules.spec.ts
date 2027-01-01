// A chosen subset of a sweep's combinations, in the mission builder
// (src/tests/bridge/test_bridge_selection_rules_e2e.py): a rule written by hand shown and removed, combinations
// unticked, only some chosen, and the mission page counting what runs. SCREENSHOTS: a folder to keep pictures of each in.
import { expect, type Locator, type Page, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const mission = process.env.MISSION_FILE ?? "";
const trained = process.env.TRAINED ?? "";
const shots = process.env.SCREENSHOTS;

const shot = async (of: Page | Locator, name: string) => {
  if (!shots) return;
  await new Promise((done) => setTimeout(done, 400));       // what opens is open
  await of.screenshot({ path: `${shots}/${name}.png` });
};
const counted = (page: Page, text: string) => page.getByRole("button", { name: text });
const box = (page: Page, lr: string, seed: number) =>
  page.getByRole("checkbox", { name: `Run optimizer: optimizer.kwargs.lr = ${lr} and session_config.rng_seed = ${seed}` });
const experiments = (page: Page) => page.getByRole("table", { name: "Experiments" }).locator("tbody tr");
const save = async (page: Page) => {
  await page.getByRole("button", { name: "Save mission" }).click();
  await expect(page.getByLabel("Where it is launched")).toBeVisible();
};

test("combinations are unticked or chosen one by one, and a rule written by hand is shown and removed", async ({ page }) => {
  test.skip(mission === "", "MISSION_FILE: the sweep");
  test.setTimeout(150_000);
  page.setDefaultTimeout(15_000);
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto(address);
  await expect(page).toHaveURL(/:\d+\/$/);

  // The mission page: how many run, and by which rules.
  await page.goto(new URL(`/missions/${mission}?tab=file`, address).toString());
  const job = page.getByLabel("Job probes", { exact: true });
  await expect(job.getByText("3 × 3 = 9 combinations, 6 of them run")).toBeVisible();
  await expect(job.getByLabel("Experiments of probes")).toContainText("6 experiments");
  await shot(job, "mission-page");

  // The builder: the rule written by hand says what it drops; another combination unticked.
  await page.goto(new URL(`/missions/${mission}?edit=true`, address).toString());
  const recipe = page.getByLabel("Recipe 1 in probes", { exact: true });
  await counted(page, "6 of 9 combinations run").click();
  await expect(box(page, "0.001", 1)).toBeDisabled();
  await box(page, "0.1", 2).click();
  await expect(counted(page, "5 of 9 combinations run")).toBeVisible();
  await expect(experiments(page)).toHaveCount(5, { timeout: 60_000 });
  await shot(recipe, "unticked");

  // Its vary row changed: the rule by hand no longer fits, says so, and is removed by hand.
  const rates = page.getByLabel("Vary 1 of recipe 1 in probes: values");
  await rates.fill("0.1, 0.01");
  await expect(recipe.getByText(/is never 0\.001 \(vary has: 0\.1, 0\.01\)/)).toBeVisible();
  await shot(recipe, "rule-no-longer-fits");
  await recipe.getByRole("list", { name: "Rules of recipe 1 in probes" }).getByRole("button", { name: /^Remove the rule/ }).click();
  await expect(counted(page, "5 of 6 combinations run")).toBeVisible();
  await expect(experiments(page)).toHaveCount(5, { timeout: 60_000 });
  await save(page);

  // Only some chosen, from none.
  await page.getByRole("button", { name: "Choose only some" }).click();
  await expect(recipe.getByText("Nothing would run: tick at least one combination.")).toBeVisible();
  await box(page, "0.1", 2).click();
  await box(page, "0.01", 3).click();
  await expect(counted(page, "2 of 6 combinations run")).toBeVisible();
  await expect(experiments(page)).toHaveCount(2, { timeout: 60_000 });
  await shot(recipe, "only-some");
  await save(page);
  await page.goto(new URL(`/missions/${mission}?tab=file`, address).toString());
  await expect(job.getByLabel("Experiments of probes")).toContainText("2 experiments");
  await shot(job, "mission-page-only-some");
});

test("an analysis of a launch's checkpoint leaves out the combination unticked in its launch box", async ({ page }) => {
  test.skip(trained === "", "TRAINED: a training launch");
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto(address);
  await expect(page).toHaveURL(/:\d+\/$/);
  await page.goto(new URL(`/launches/${trained}`, address).toString());
  await page.getByRole("checkbox", { name: "Select cpu/seeds/000 at 2" }).click({ timeout: 60_000 });
  await page.getByRole("button", { name: "Analyse selected checkpoints (1)" }).click({ timeout: 60_000 });
  const dialog = page.getByRole("dialog", { name: `Analyse 1 selected checkpoint of ${trained}` });
  await dialog.getByText("Vary (0 configured)").click();
  await dialog.getByRole("button", { name: "Add a vary row" }).click();
  await dialog.getByRole("combobox", { name: "Vary 1: address" }).click();
  await dialog.getByRole("combobox", { name: "Vary 1: address" }).fill("rng_seed");
  await page.getByRole("option", { name: "session_config.rng_seed", exact: true }).click();
  await dialog.getByLabel("Vary 1: values").fill("1, 2, 3");
  await dialog.getByRole("button", { name: "All 3 combinations run" }).click();
  await dialog.getByRole("checkbox", { name: "Run session_config.rng_seed = 2" }).click();
  await expect(dialog.getByRole("button", { name: "2 of 3 combinations run" })).toBeVisible();
  await shot(dialog, "analysis-box");
  await dialog.getByRole("button", { name: "Preview", exact: true }).click();
  const would = dialog.getByRole("list", { name: "What it would do" });
  await expect(would).toContainText("/001", { timeout: 60_000 });
  await expect(would).not.toContainText("/002");
});
