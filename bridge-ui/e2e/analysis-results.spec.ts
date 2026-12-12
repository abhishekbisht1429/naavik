// The results of a sweep's analyses (src/tests/bridge/test_bridge_analysis_results_e2e.py: two learning
// rates x two seeds, each checkpoint analysed for real): the runs analysed, a quantity through training,
// its numbers and a number's side panel, the analyses of one checkpoint picked, and one value against another.
import { expect, type Locator, type Page, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const launch = process.env.MISSION ?? "";
const file = process.env.SESSION_FILE ?? "";

test.beforeAll(() => {
  expect(address, "BRIDGE_URL: the bridge's address with its #token=").toContain("#token=");
  expect(launch, "MISSION: the training launch analysed").not.toBe("");
  expect(file, "SESSION_FILE: the analysis session file").not.toBe("");
});

/** Picks `option` in the select named `name` of `within`. */
async function pick(page: Page, within: Locator, name: string, option: string) {
  await within.getByRole("combobox", { name }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

/** A chart added through the dialog: `quantity`, shown as `kind`, against `against`. */
async function addChart(page: Page, quantity: string, kind?: string, against?: string) {
  await page.getByRole("button", { name: "Add chart" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a chart" });
  await pick(page, dialog, "What it measured", quantity);
  if (kind) await dialog.getByText(kind, { exact: true }).click();
  if (against) await pick(page, dialog, "Against", against);
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(dialog).toBeHidden();
}

test("a sweep's analyses: the runs analysed, a chart through training, a number's side panel, one value against another", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(address);
  await page.goto(new URL(`/launches/${launch}/analysis/results?file=${encodeURIComponent(file)}`, address).toString());
  // The launch's own tree, nothing picked: 4 runs x 2 checkpoints analysed.
  await expect(page.getByLabel("How many picked")).toHaveText("0 of 8 analysed checkpoints picked", { timeout: 60_000 });
  await expect(page.getByRole("tree").first()).toBeVisible();
  await page.getByRole("button", { name: "Pick every analysed checkpoint" }).click();
  await expect(page.getByLabel("How many picked")).toHaveText("8 of 8 analysed checkpoints picked");

  await addChart(page, "acc");
  const chart = page.getByRole("region", { name: "acc · through training" }).last();
  await chart.scrollIntoViewIfNeeded();                                     // a chart asks for its data once seen
  await expect(chart.locator("canvas").first()).toBeVisible({ timeout: 30_000 });
  await chart.getByText("Numbers", { exact: true }).click();
  const table = chart.getByRole("table", { name: "acc: the numbers" });
  await expect(table).toBeVisible();
  await table.getByTitle("More of this number").first().click();
  const panel = page.getByRole("dialog").filter({ has: page.getByRole("table", { name: "Its numbers" }) });
  await expect(panel.getByRole("table", { name: "Its numbers" })).toContainText("samples counted3");      // batches of 4, 4 and 2
  await expect(panel.getByRole("link", { name: "Open its analysis: its logs and recorded data" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();

  // One checkpoint picked: the bridge is asked for its analyses alone.
  await expect(table.locator("tbody tr")).toHaveCount(4);
  await page.getByRole("button", { name: "Clear the picks" }).click();
  await page.getByRole("checkbox", { name: /^Pick / }).first().click();
  await expect(page.getByLabel("How many picked")).toHaveText("1 of 8 analysed checkpoints picked");
  await chart.scrollIntoViewIfNeeded();
  await expect(table.locator("tbody tr")).toHaveCount(1, { timeout: 30_000 });
  await page.getByRole("button", { name: "Pick every analysed checkpoint" }).click();

  await addChart(page, "acc", "against another value", "weight");
  const against = page.getByRole("region", { name: "weight against acc" });
  await against.scrollIntoViewIfNeeded();
  await expect(against.locator("canvas").first()).toBeVisible({ timeout: 30_000 });
  await expect(against.getByRole("button", { name: "Join each run's points" })).toHaveAttribute("aria-pressed", "true");
});
