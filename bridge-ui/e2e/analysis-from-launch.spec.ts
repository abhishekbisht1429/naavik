// A trained mission's checkpoints, against a real bridge serving the
// repository it was trained from (src/tests/bridge/test_bridge_e2e.py):
// one selected on its launch page's run tree and analysed with the analysis
// session file, then another: each is a launch of the session file's own
// mission, previewed and launched in the launch box, with no mission file
// made. The test then reads what the two launches recorded.
import { expect, type Page, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const mission = process.env.MISSION ?? "";
const sessionFile = process.env.SESSION_FILE ?? "";

test.beforeAll(() => {
  expect(address, "BRIDGE_URL: the bridge's address with its #token=").toContain("#token=");
  expect(mission, "MISSION: the trained mission").not.toBe("");
  expect(sessionFile, "SESSION_FILE: the analysis session file").not.toBe("");
});

/** The checkpoint `dot` names selected alone and analysed: the launch box previewed and launched. */
async function analyse(page: Page, dot: string) {
  const box = page.getByRole("checkbox", { name: dot });
  await box.click();
  await expect(box).toHaveAttribute("aria-checked", "true");
  const analysis = page.getByRole("region", { name: "New analysis" });
  await expect(analysis.getByRole("textbox", { name: "Analysis session file" }).or(analysis.getByRole("combobox", { name: "Analysis session file" }))).toHaveValue(sessionFile);
  await expect(analysis).toContainText(/Would launch 1 experiment/, { timeout: 60_000 });
  await analysis.getByRole("button", { name: "Analyse selected checkpoints (1)" }).click();

  // The launch box, not the mission builder: the page stays the launch's.
  const dialog = page.getByRole("dialog", { name: `Analyse 1 selected checkpoint of ${mission}` });
  const prepared = page.waitForResponse((response) => response.url().endsWith("/operations/launch/prepare"));
  await dialog.getByRole("button", { name: "Preview", exact: true }).click();
  const response = await prepared;
  expect(response.ok(), await response.text()).toBeTruthy();
  const asked = response.request().postDataJSON();
  expect(asked.edit.base_file).toBe(sessionFile);
  expect(asked.analysed.mission).toBe(mission);
  await expect(dialog.getByRole("list", { name: "What it would do" })).toBeVisible({ timeout: 60_000 });
  const launch = dialog.getByRole("button", { name: "Launch", exact: true });
  await expect(launch).toBeEnabled({ timeout: 30_000 });
  await launch.click();
  await expect(dialog.getByText("succeeded", { exact: true })).toBeVisible({ timeout: 90_000 });
  await expect(page).toHaveURL(new RegExp(`/launches/${mission}`));
  await dialog.getByRole("button", { name: "Close" }).first().click();
  await box.click();                                    // deselected for the next
  await expect(box).toHaveAttribute("aria-checked", "false");
}

test("two analyses from a launch's page are two launches of the analysis session file's one mission", async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto(address);
  await page.goto(new URL("/launches", address).toString());
  await page.getByRole("link", { name: mission }).click();
  const runs = page.getByRole("tree", { name: `The runs of ${mission}` });
  await expect(runs.getByRole("treeitem", { name: "seed 2 (cpu/seeds/001)" })).toBeVisible({ timeout: 60_000 });

  await analyse(page, "Select cpu/seeds/000 at 2");
  await analyse(page, "Select cpu/seeds/001 at 4");

  // One mission, the session file's own, with both launches; each says what it analysed.
  await page.goto(new URL(`/missions/${sessionFile}?tab=launches`, address).toString());
  const launches = page.getByRole("table", { name: "Launches" });
  await expect(launches.getByRole("link", { name: `Analysed launch ${mission}` })).toHaveCount(2, { timeout: 60_000 });
  await expect(launches).toContainText("1 checkpoint");

  // An analysis launch's page leads with what it analysed and its results; the rest is under Run details.
  const shots = process.env.SCREENSHOTS;
  await launches.getByRole("row").nth(1).getByRole("link").last().click();
  await expect(page.getByRole("heading", { name: /^Analysis launch: / })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByLabel("What it analysed, with what, where")).toContainText(mission);
  await expect(page.getByRole("heading", { name: "Results", exact: true })).toBeVisible();
  // Its one analysis is counted under the runs it read, and listed with its page.
  const standing = page.getByLabel("Where its analyses stand");
  await expect(standing).toContainText("1 analysis", { timeout: 60_000 });
  const details = page.getByRole("button", { name: "Run details" });
  await expect(details).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("heading", { name: "Setup" })).toHaveCount(0);
  if (shots) await page.screenshot({ path: `${shots}/analysis-launch.png`, fullPage: true });
  await details.click();
  await expect(page.getByRole("heading", { name: "Setup" })).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/analysis-launch-details.png`, fullPage: true });

  // Its experiment's page says what it analysed, and shows what it recorded and its log without a tab.
  await standing.getByText("Each analysis").click();
  await standing.getByRole("list", { name: "Each analysis" }).getByRole("link").first().click();
  await expect(page.getByRole("heading", { name: /^Analysis: cpu\/seeds\/00[01] at iteration [24]$/ })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("heading", { name: "Recorded" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Log", exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: /^(Metrics|Logs|Record)/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Run details" })).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/analysis-experiment.png`, fullPage: true });

  // A training launch's page is as it was: its phases in sight, no fold.
  await page.goto(new URL(`/launches/${mission}`, address).toString());
  await expect(page.getByRole("heading", { name: `Launch: ${mission}` })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("heading", { name: "Setup" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Run details" })).toHaveCount(0);
});
