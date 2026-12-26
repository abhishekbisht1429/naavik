// A trained mission's checkpoints, against a real bridge serving the
// repository it was trained from (src/tests/bridge/test_bridge_e2e.py):
// listed on its launch page's run tree, one selected and checked with the
// analysis session file, and an analysis mission file over it drafted in
// the builder (opened on that checkpoint by its address: the page's own
// button launches the session file's mission, analysis-from-launch.spec.ts),
// previewed (each experiment naming the checkpoint it analyses) and saved.
// The test commits it; analysis-launch.spec.ts then launches it.
import { expect, test } from "@playwright/test";

import { launchedAt } from "../src/features/launches/launchIds";

const address = process.env.BRIDGE_URL ?? "";
const mission = process.env.MISSION ?? "";
const sessionFile = process.env.SESSION_FILE ?? "";

test.beforeAll(() => {
  expect(address, "BRIDGE_URL: the bridge's address with its #token=").toContain("#token=");
  expect(mission, "MISSION: the trained mission").not.toBe("");
  expect(sessionFile, "SESSION_FILE: the analysis session file").not.toBe("");
});

test("a trained mission's checkpoint is selected on its launch page and an analysis over it is drafted and saved", async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto(address);
  await page.goto(new URL("/launches", address).toString());
  await page.getByRole("link", { name: mission }).click();
  const runs = page.getByRole("tree", { name: `The runs of ${mission}` });
  await expect(runs.getByRole("treeitem", { name: "seed 2 (cpu/seeds/001)" })).toBeVisible({ timeout: 60_000 });

  const dot = page.getByRole("checkbox", { name: "Select cpu/seeds/000 at 2" });
  await dot.click();
  await expect(dot).toHaveAttribute("aria-checked", "true");
  const analysis = page.getByRole("region", { name: "New analysis" });
  // The only analysis session file, picked: it is checked as a launch would be.
  await expect(analysis.getByRole("textbox", { name: "Analysis session file" }).or(analysis.getByRole("combobox", { name: "Analysis session file" }))).toHaveValue(sessionFile);
  await expect(analysis).toContainText(/Would launch 1 experiment/, { timeout: 60_000 });
  await expect(analysis.getByRole("button", { name: "Analyse selected checkpoints (1)" })).toBeEnabled();
  const builder = new URL("/missions/new", address);
  builder.searchParams.set("from", sessionFile);
  builder.searchParams.set("analyse", mission);
  builder.searchParams.set("picks", JSON.stringify({ "cpu/seeds/000": [2] }));
  await page.goto(builder.toString());

  await expect(page.getByRole("heading", { name: "New mission" })).toBeVisible();
  await expect(page.getByLabel("Checkpoints analysed")).toContainText(mission);
  const experiments = page.getByRole("table", { name: "Experiments" });
  await expect(experiments).toContainText("cpu/seeds/000 @ 2", { timeout: 60_000 });
  await expect(page.getByRole("link", { name: `Back to Launch ${launchedAt(mission)}` })).toBeVisible();
  await page.getByRole("button", { name: "Create mission" }).click();
  // Created: its mission page in the form's place; back from it, the launch's page.
  await expect(page.getByRole("heading", { name: /^Mission · / })).toBeVisible({ timeout: 30_000 });
  await page.goBack();
  await expect(page.getByRole("heading", { name: `Launch: ${mission}` })).toBeVisible({ timeout: 30_000 });
});
