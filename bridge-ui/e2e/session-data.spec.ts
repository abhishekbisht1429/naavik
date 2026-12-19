// An experiment's recorded data and session files in the control room,
// against a real bridge: arrays drawn by ECharts and as an image, a picture
// decoded in the page, all under the page's Content-Security-Policy
// (src/tests/bridge/test_bridge_e2e.py, the fake cluster's mission).
import { expect, type Locator, type Page, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const mission = process.env.MISSION ?? "";
const experiment = process.env.EXPERIMENT ?? "";
const other = process.env.EXPERIMENT_B ?? "";

test.beforeAll(() => {
  expect(address, "BRIDGE_URL: the bridge's address with its #token=").toContain("#token=");
  expect(mission, "MISSION: the mission").not.toBe("");
  expect(experiment, "EXPERIMENT: its experiment with recorded data").not.toBe("");
  expect(other, "EXPERIMENT_B: another, recording one value at an iteration in common").not.toBe("");
});

/** How many of a canvas's pixels are not fully transparent. */
function paintedPixels(canvas: Locator): Promise<number> {
  return canvas.evaluate((element: HTMLCanvasElement) => {
    const data = element.getContext("2d")!.getImageData(0, 0, element.width, element.height).data;
    let painted = 0;
    for (let index = 3; index < data.length; index += 4) if (data[index]! > 0) painted += 1;
    return painted;
  });
}

function refusedByPolicy(page: Page): string[] {
  const refused: string[] = [];
  page.on("console", (message) => {
    if (/Content Security Policy|Refused to/.test(message.text())) refused.push(message.text());
  });
  return refused;
}

test("recorded arrays are drawn, and a session's picture is previewed", async ({ page }) => {
  test.setTimeout(120_000);
  const refused = refusedByPolicy(page);
  await page.goto(address);
  await expect(page).toHaveURL(/:\d+\/$/);
  await page.goto(new URL(`/launches/${mission}/experiments/${experiment}`, address).toString());

  await page.getByRole("tab", { name: "Data (2)" }).click();
  await expect(page.getByText("Iteration 2 (newest) · 2 of 2")).toBeVisible();
  const heatmap = page.getByRole("figure", { name: "attention as a heatmap" }).locator("canvas").first();
  await expect(heatmap).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => paintedPixels(heatmap)).toBeGreaterThan(1000);

  // The same grid as a surface (WebGL, so its pixels are compared, not read), and back to flat.
  const attention = page.getByRole("figure", { name: "attention as a heatmap" });
  const flat = await attention.screenshot();
  await attention.getByText("Surface", { exact: true }).click();
  await expect(attention.getByRole("button", { name: "Taller" })).toBeVisible();
  await expect.poll(async () => (await attention.getByRole("group", { name: /surface in 3-D; the arrow keys turn it/ }).screenshot()).length).toBeGreaterThan(0);
  await expect.poll(async () => (await attention.screenshot()).equals(flat)).toBe(false);
  await attention.getByRole("button", { name: "above" }).click();
  await attention.getByText("Flat", { exact: true }).click();
  await expect.poll(() => paintedPixels(attention.locator("canvas").first())).toBeGreaterThan(1000);

  await page.getByRole("combobox", { name: "Recorded value" }).click();
  await page.getByRole("option", { name: "picture" }).click();
  const picture_figure = page.getByRole("figure", { name: "picture as an image" });
  const image = picture_figure.locator("canvas");
  await expect(image).toBeVisible();
  await expect.poll(() => paintedPixels(image)).toBe(4 * 5);
  await expect(picture_figure.getByText("5 × 4; 0 is black, 1 white")).toBeVisible();
  const width = async () => Math.round((await image.boundingBox())!.width);
  const whole = await width();
  await picture_figure.getByRole("button", { name: "Zoom in" }).click();           // its controls zoom it, and put it back
  await expect.poll(width).toBe(2 * whole);
  await picture_figure.getByRole("button", { name: "Show everything" }).click();
  await expect.poll(width).toBe(whole);

  await page.getByRole("tab", { name: "Files" }).click();
  await page.getByRole("button", { name: "diagram.png" }).click();
  const picture = page.getByRole("img", { name: "diagram.png" });
  await expect.poll(() => paintedPixels(picture)).toBe(2 * 2);

  expect(refused).toEqual([]);
});

test("two experiments' recorded data are compared, A, B and A − B drawn", async ({ page }) => {
  test.setTimeout(120_000);
  const refused = refusedByPolicy(page);
  await page.goto(address);
  await expect(page).toHaveURL(/:\d+\/$/);
  const search = new URLSearchParams({ a: JSON.stringify({ mission, experiment }), b: JSON.stringify({ mission, experiment: other }) });
  await page.goto(new URL(`/data-comparison?${search}`, address).toString());

  await expect(page.getByText("only A recorded picture")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByLabel("Difference")).toHaveText("max |A − B| 53, mean 23.2188; 63 of 64 elements differ");
  for (const label of ["A as a heatmap", "B as a heatmap", "A − B as a heatmap"]) {
    const canvas = page.getByRole("figure", { name: label }).locator("canvas").first();
    await expect.poll(() => paintedPixels(canvas)).toBeGreaterThan(1000);
  }
  expect(refused).toEqual([]);
});
