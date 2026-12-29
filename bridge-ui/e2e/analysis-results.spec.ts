// The results of a sweep's analyses (src/tests/bridge/test_bridge_analysis_results_e2e.py: two learning
// rates x two seeds, each checkpoint analysed for real), on their analysis launch's page: the runs analysed, a quantity through training,
// its table and a value's side panel, the analyses of one checkpoint selected, and one metric against another.
import { expect, type Page, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const launch = process.env.MISSION ?? "";
const file = process.env.SESSION_FILE ?? "";

test.beforeAll(() => {
  expect(address, "BRIDGE_URL: the bridge's address with its #token=").toContain("#token=");
  expect(launch, "MISSION: the training launch analysed").not.toBe("");
  expect(file, "SESSION_FILE: the analysis session file").not.toBe("");
});

const PLACE = "place along training";
const SLOT = { x: "x", y: "y", z: "z", colour: "color" } as const;

/** A chart added in the editor: each channel given the field put in it (as its row is named). */
async function addChart(page: Page, slots: Partial<Record<keyof typeof SLOT, string>>) {
  await page.getByRole("button", { name: "Add chart" }).click();
  const dialog = page.getByRole("dialog", { name: "Add chart" });
  for (const [slot, field] of Object.entries(slots) as [keyof typeof SLOT, string][]) {
    await dialog.getByRole("button", { name: `Put ${field === PLACE ? "iteration" : field} in ${SLOT[slot]}`, exact: true }).click();
  }
  const add = dialog.getByRole("button", { name: "Add", exact: true });
  await expect(add).toBeEnabled({ timeout: 30_000 });                       // the core says the encoding makes a chart
  await add.click();
  await expect(dialog).toBeHidden();
}

test("a sweep's analyses: the runs analysed, a chart through training, a number's side panel, one value against another", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(address);
  // The results address of the launch's one analysis launch leads to that launch's own page, where its results are.
  await page.goto(new URL(`/launches/${launch}/analysis/results?file=${encodeURIComponent(file)}`, address).toString());
  await expect(page.getByRole("heading", { name: /^Analysis launch: / })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("heading", { name: "Results", exact: true })).toBeVisible();
  // The training launch's own tree, all it analysed selected: 4 runs x 2 checkpoints; each analysis counted under it.
  await expect(page.getByLabel("How many selected")).toHaveText("8 of 8 analysed checkpoints selected", { timeout: 60_000 });
  await expect(page.getByRole("tree").first()).toBeVisible();
  await expect(page.getByLabel("Where its analyses stand")).toContainText("8 analyses · 8 done");

  // What was recorded, a tree by name: a dict's entries are its leaves, each with its own numbers; one clicked is charted.
  const values = page.getByRole("tree", { name: "Recorded values" });
  await expect(values.getByRole("treeitem", { name: "norm", exact: true })).toHaveAttribute("aria-expanded", "true");
  for (const entry of ["norm/fc1", "norm/fc2"]) {
    const under = page.getByRole("group", { name: `${entry}: its values` });
    await expect(under.locator("circle")).toHaveCount(8, { timeout: 30_000 });                    // 4 runs x 2 checkpoints
    await expect(under).toContainText("lowest");                                                    // of several, both ends
  }
  await values.getByRole("treeitem", { name: "norm/fc2" }).click();
  const entryChart = page.getByRole("region", { name: "Overview: norm[fc2] vs iteration" });
  await expect(entryChart.locator("canvas").first()).toBeVisible({ timeout: 30_000 });
  await values.getByRole("treeitem", { name: "norm/fc2" }).click();
  await expect(entryChart).toBeHidden();

  await addChart(page, { x: PLACE, y: "acc" });
  const chart = page.getByRole("region", { name: "acc vs iteration" }).last();
  await chart.scrollIntoViewIfNeeded();                                     // a chart asks for its data once seen
  await expect(chart.locator("canvas").first()).toBeVisible({ timeout: 30_000 });
  // Resized by its corner: dragged right and down, it spans more columns and draws taller; put back by a double-click.
  const handle = chart.getByRole("button", { name: "Resize acc vs iteration" });
  const drawing = chart.locator("[data-figure-drawing]").first();
  const [wide, tall] = [(await chart.boundingBox())!.width, Number(await drawing.getAttribute("data-figure-drawing"))];
  const corner = (await handle.boundingBox())!;
  await page.mouse.move(corner.x + 8, corner.y + 8);
  await page.mouse.down();
  await page.mouse.move(corner.x + 8 + wide * 0.6, corner.y + 8 + 120, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await chart.boundingBox())!.width).toBeGreaterThan(wide * 1.3);
  await expect.poll(async () => Number(await drawing.getAttribute("data-figure-drawing"))).toBeGreaterThan(tall + 80);
  await handle.dblclick();
  await expect.poll(async () => Math.round((await chart.boundingBox())!.width)).toBe(Math.round(wide));
  // A point read alone, nearest the pointer, and clicked: its numbers in the side panel.
  await chart.getByRole("button", { name: /^Read the nearest point alone/ }).click();
  const drawn = (await chart.locator("canvas").first().boundingBox())!;
  const readOut = chart.getByRole("status", { name: /: read-out$/ });
  let over: [number, number] | null = null;
  for (let across = 0.02; across <= 0.98 && !over; across += 0.02) {
    for (let down = 0.04; down <= 0.96 && !over; down += 0.04) {
      await page.mouse.move(drawn.x + drawn.width * across, drawn.y + drawn.height * down);
      if (await readOut.isVisible()) over = [drawn.x + drawn.width * across, drawn.y + drawn.height * down];
    }
  }
  expect(over).not.toBeNull();
  await page.mouse.click(over![0], over![1]);
  const pointPanel = page.getByRole("dialog").filter({ has: page.getByRole("table", { name: "Its numbers" }) });
  await expect(pointPanel.getByRole("table", { name: "Its numbers" })).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("Escape");
  await expect(pointPanel).toBeHidden();
  await chart.getByText("Table", { exact: true }).click();
  const table = chart.getByRole("table", { name: "acc: table" });
  await expect(table).toBeVisible();
  await table.getByTitle("More of this number").first().click();
  const panel = page.getByRole("dialog").filter({ has: page.getByRole("table", { name: "Its numbers" }) });
  await expect(panel.getByRole("table", { name: "Its numbers" })).toContainText("samples3");      // batches of 4, 4 and 2
  await expect(panel.getByRole("link", { name: "Open its analysis: its logs and recorded data" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();

  // One checkpoint selected: the bridge is asked for its analyses alone.
  await expect(table.locator("tbody tr")).toHaveCount(4);
  await page.getByRole("button", { name: "Clear selection" }).click();
  await page.getByRole("checkbox", { name: /^Select / }).first().click();
  await expect(page.getByLabel("How many selected")).toHaveText("1 of 8 analysed checkpoints selected");
  await chart.scrollIntoViewIfNeeded();
  await expect(table.locator("tbody tr")).toHaveCount(1, { timeout: 30_000 });
  await page.getByRole("button", { name: "Select all analysed" }).click();

  // A metric alone: its distribution over the analyses selected, as a strip and counted.
  await addChart(page, { x: "acc" });
  const spread = page.getByRole("region", { name: "acc distribution" });
  await spread.scrollIntoViewIfNeeded();
  await expect(spread.locator("canvas").first()).toBeVisible({ timeout: 30_000 });
  await spread.getByText("Histogram", { exact: true }).click();
  // Counted: a histogram per run, each its own entry in the legend.
  await expect(spread.getByRole("group", { name: "acc distribution: legend" }).getByRole("button")).toHaveCount(4, { timeout: 30_000 });

  await addChart(page, { x: "acc", y: "weight" });
  const against = page.getByRole("region", { name: "weight vs acc" });
  await against.scrollIntoViewIfNeeded();
  await expect(against.locator("canvas").first()).toBeVisible({ timeout: 30_000 });
  await expect(against.getByRole("button", { name: "Join each run's points" })).toHaveAttribute("aria-pressed", "true");

  // One analysis's own page: a value it recorded charted by batch, with how it is combined over them and the result.
  await page.getByLabel("Where its analyses stand").getByText("Each analysis").click();
  await page.getByRole("list", { name: "Each analysis" }).getByRole("link").first().click();
  const recorded = page.getByRole("tree", { name: "What it recorded" });
  await recorded.getByRole("treeitem", { name: "norm/fc2" }).click({ timeout: 60_000 });
  const byBatch = page.getByRole("region", { name: "norm[fc2] vs batch" });
  await expect(byBatch.getByRole("combobox", { name: "norm: combine over batches" })).toHaveValue("mean", { timeout: 30_000 });
  await expect(byBatch.getByLabel("norm/fc2: mean")).toContainText("n 3");
});
