// Home against a real bridge (src/tests/bridge/test_bridge_home_e2e.py): the files drawn as a graph that the
// search changes, launches shown on asking, a file selected into its side panel, Open going to its page,
// that page's graph around it, Home's choices kept when it is visited again, and a file tagged from its panel, lit
// from the Tags panel under the graph's Tags button.
import { expect, type Locator, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const launch = process.env.LAUNCH ?? "";

/** A screenshot of `drawing` once it has stopped moving: the same twice, a moment apart; `mask`: what is laid over
 * it, left out. */
async function still(drawing: Locator, mask: Locator[] = []): Promise<Buffer> {
  let before = Buffer.alloc(0);
  let now = Buffer.alloc(0);
  await expect.poll(async () => {
    before = now;
    now = await drawing.screenshot({ mask });
    return before.length > 0 && before.equals(now);
  }, { intervals: [500], timeout: 30_000, message: "the dots settle" }).toBe(true);
  return now;
}

test("Home draws the files, searches them, shows launches on asking, opens a file from its panel, and keeps its choices",
  async ({ page }) => {
  await page.goto(address);
  await expect(page).toHaveURL(/:\d+\/$/);
  await expect(page.getByLabel("Counts").getByRole("link", { name: "1 mission" })).toBeVisible();
  const drawing = page.getByRole("img", { name: "Files and launches" });
  await expect(drawing.locator("canvas")).toHaveCount(1);

  const settled = await still(drawing);
  await page.getByLabel("Search the graph").fill("small");
  await expect.poll(async () => (await drawing.screenshot()).equals(settled), "the search dims the rest").toBe(false);
  await page.getByLabel("Search the graph").fill("");

  await page.getByRole("button", { name: /^Shown: \d+ of \d+ kinds$/ }).click();
  await page.getByRole("checkbox", { name: "Launches (1)" }).check();
  await page.keyboard.press("Escape");
  await page.getByText("List", { exact: true }).click();
  const list = page.getByRole("table", { name: "Shown" });
  await expect(list.getByText(launch, { exact: true })).toBeVisible();

  await list.getByText("campaigns/vit/sessions/small.yaml", { exact: true }).click();
  const panel = page.getByLabel("Selected");
  await expect(panel.getByText("campaigns/vit/sessions/small.yaml", { exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: "campaigns/vit/missions/sweep.yaml" })).toBeVisible();
  await panel.getByRole("button", { name: "Open" }).click();
  await expect(page).toHaveURL(/\/sessions\/campaigns\/vit\/sessions\/small\.yaml$/);

  await page.getByRole("button", { name: "Graph around it" }).click();
  const around = page.getByRole("dialog", { name: "Around small" });
  await expect(around.getByRole("img", { name: "Around small" }).locator("canvas")).toHaveCount(1);
  await around.getByText("List", { exact: true }).click();
  const near = around.getByRole("table", { name: "Shown" });
  await expect(near.getByText("campaigns/vit/missions/sweep.yaml", { exact: true })).toBeVisible();
  await expect(near.getByText("shared-components/optimizer.yaml", { exact: true })).toBeVisible();

  // Home visited again still shows the launches: its choices are kept in this browser.
  await page.keyboard.press("Escape");
  await page.goto(address);
  await page.getByRole("button", { name: /^Shown: \d+ of \d+ kinds$/ }).click();
  await expect(page.getByRole("checkbox", { name: "Launches (1)" })).toBeChecked();
});

test("a panel opened over Home's graph closes on a press in the graph's empty space", async ({ page }) => {
  await page.goto(address);
  const drawing = page.getByRole("img", { name: "Files and launches" });
  await expect(drawing.locator("canvas")).toHaveCount(1);
  await still(drawing);
  await page.getByRole("button", { name: /^View/ }).click();
  // The pill's label (its checkbox is drawn by the pill, so not visible itself).
  const names = page.getByText("All names", { exact: true });
  await expect(names).toBeVisible();
  // A corner of the drawing: no dot there once it has fitted the graph in.
  await drawing.click({ position: { x: 6, y: 6 } });
  await expect(names).toBeHidden();
});

test("a file tagged from its panel gets a row in the Tags panel; lighting it, or pointing at a tag's row, changes what is lit; the tag is taken off and deleted again",
  async ({ page }) => {
  await page.goto(address);
  const drawing = page.getByRole("img", { name: "Files and launches" });
  await expect(drawing.locator("canvas")).toHaveCount(1);
  // The Tags panel opens under the Tags button among the graph's controls, and closes on a press outside it.
  const tags = page.getByRole("dialog").filter({ has: page.getByRole("list", { name: "Tags" }) });
  // Open by its button (not by whether it is seen: one closing is seen while it fades).
  const openTags = async () => {
    const button = page.getByRole("button", { name: /^Tags/ });
    if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
    await expect(button).toHaveAttribute("aria-expanded", "true");
    await expect(tags.getByRole("list", { name: "Tags" })).toBeVisible();
  };
  const offTheRows = () => tags.getByRole("button", { name: "Undo" }).hover();
  // The drawing as seen with the panel over it left out.
  const shot = () => drawing.screenshot({ mask: [tags] });

  const choose = async () => {
    await page.getByText("List", { exact: true }).click();
    await page.getByRole("table", { name: "Shown" }).getByText("campaigns/vit/sessions/small.yaml", { exact: true }).click();
    return page.getByLabel("Selected");
  };
  let panel = await choose();
  await panel.getByPlaceholder("+ Tag…").fill("baseline");
  await panel.getByPlaceholder("+ Tag…").press("Enter");
  await expect(panel.getByRole("button", { name: "Take baseline off" })).toBeVisible();
  await openTags();
  const baseline = tags.getByRole("button", { name: "baseline", exact: true });
  await expect(tags.getByRole("listitem", { name: "baseline" })).toContainText("1");
  await tags.getByRole("textbox", { name: "A new tag's name" }).fill("empty");
  await tags.getByRole("textbox", { name: "A new tag's name" }).press("Enter");
  await expect(tags.getByRole("listitem", { name: "empty" })).toBeVisible();

  await panel.getByRole("button", { name: "Close" }).click();
  await page.getByText("Graph", { exact: true }).click();
  await openTags();
  await offTheRows();
  const settled = await still(drawing, [tags]);
  await baseline.click();
  await expect(baseline).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Tags (1 lit)" })).toBeVisible();
  await offTheRows();
  await expect.poll(async () => (await shot()).equals(settled), "lighting the tag dims the rest").toBe(false);
  const lit = await still(drawing, [tags]);
  await tags.getByRole("listitem", { name: "empty" }).hover();
  await expect.poll(async () => (await shot()).equals(lit), "pointing at a tag on nothing shows only it: nothing").toBe(false);
  await offTheRows();
  await expect.poll(async () => (await shot()).equals(lit), "off the rows, the lit tag again").toBe(true);
  await baseline.click();
  await offTheRows();
  await expect.poll(async () => (await shot()).equals(settled), "and turning it off lights all again").toBe(true);

  panel = await choose();
  await panel.getByRole("button", { name: "Take baseline off" }).click();
  await expect(panel.getByRole("button", { name: "Take baseline off" })).toHaveCount(0);
  await openTags();
  await expect(tags.getByRole("listitem", { name: "baseline" })).toContainText("0");
  // A choice in a tag's menu leaves the panel open.
  for (const name of ["baseline", "empty"]) {
    await tags.getByRole("button", { name: `More for ${name}` }).click();
    await tags.getByRole("menuitem", { name: "Delete" }).click();
    await expect(tags.getByRole("listitem", { name })).toHaveCount(0);
  }
});
