// Annotations and failure triage against a real bridge
// (src/tests/bridge/test_bridge_e2e.py): a mission whose experiments failed
// is starred, tagged and noted on its page, its failures grouped, and the
// annotation found again on the Starred & tagged page. The test then reads
// them with `naavik annotations`.
import { expect, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const mission = process.env.MISSION ?? "";

test.beforeAll(() => {
  expect(address, "BRIDGE_URL: the bridge's address with its #token=").toContain("#token=");
  expect(mission, "MISSION: a mission whose experiments failed").not.toBe("");
});

test("a failed mission is annotated and its failures grouped", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(address);
  await page.goto(new URL("/missions", address).toString());
  await page.getByRole("link", { name: mission }).click();
  await page.getByText("More actions", { exact: true }).click();
  await page.getByRole("button", { name: "Edit mission annotations" }).click();
  const bar = page.getByLabel(`Annotations of ${mission}`);
  await bar.getByRole("button", { name: `Star ${mission}` }).click();
  await expect(bar.getByRole("button", { name: `Unstar ${mission}` })).toBeVisible();
  await bar.getByLabel(`A tag for ${mission}`).fill("bad-dataset");
  await bar.getByLabel(`A tag for ${mission}`).press("Enter");
  await expect(bar.getByText("bad-dataset", { exact: true })).toBeVisible();
  await bar.getByLabel("Note").fill("dataset_size must be a number");
  await bar.getByRole("button", { name: "Save note" }).click();
  await expect(bar.getByRole("button", { name: "Clear note" })).toBeVisible();

  await page.getByRole("button", { name: "Close mission annotations" }).click();
  const run = page.getByRole("region", { name: "Experiment Run" });
  await run.getByRole("button", { name: "Common errors", exact: true }).click();
  const groups = run.getByLabel("Experiment error groups");
  await expect(groups).toContainText("ValueError: invalid literal for int()", { timeout: 60_000 });
  await groups.getByRole("button", { name: /ValueError: invalid literal for int\(\)/ }).click();
  await expect(groups.getByRole("link", { name: "cpu/seeds/001" })).toBeVisible();

  await page.getByRole("link", { name: "Starred & tagged" }).click();
  const annotated = page.getByRole("table", { name: "Annotated" });
  await expect(annotated).toContainText("dataset_size must be a number");
  await expect(annotated.getByRole("link", { name: mission })).toBeVisible();
});
