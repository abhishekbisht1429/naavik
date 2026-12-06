// An experiment's recorded data and session files in the control room,
// against a real bridge: arrays drawn by ECharts and as an image, a picture
// decoded in the page, all under the page's Content-Security-Policy
// (src/tests/bridge/test_bridge_e2e.py, the fake cluster's mission).
import { expect, type Locator, type Page, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const mission = process.env.MISSION ?? "";
const experiment = process.env.EXPERIMENT ?? "";

test.beforeAll(() => {
  expect(address, "BRIDGE_URL: the bridge's address with its #token=").toContain("#token=");
  expect(mission, "MISSION: the mission").not.toBe("");
  expect(experiment, "EXPERIMENT: its experiment with recorded data").not.toBe("");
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
  await expect(page).toHaveURL(/\/campaigns$/);
  await page.goto(new URL(`/missions/${mission}/experiments/${experiment}`, address).toString());

  await page.getByRole("tab", { name: "Data (2)" }).click();
  await expect(page.getByText("Iteration 2 (newest) · 2 of 2")).toBeVisible();
  const heatmap = page.getByRole("img", { name: "attention as a heatmap" }).locator("canvas").first();
  await expect(heatmap).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => paintedPixels(heatmap)).toBeGreaterThan(1000);

  await page.getByRole("combobox", { name: "Recorded value" }).click();
  await page.getByRole("option", { name: "picture" }).click();
  const image = page.getByRole("img", { name: "picture as an image" });
  await expect(image).toBeVisible();
  await expect.poll(() => paintedPixels(image)).toBe(4 * 5);
  await expect(page.getByText("5 × 4; scaled from 0 (black) to 1 (white)")).toBeVisible();

  await page.getByRole("tab", { name: "Files" }).click();
  await page.getByRole("button", { name: "diagram.png" }).click();
  const picture = page.getByRole("img", { name: "diagram.png" });
  await expect.poll(() => paintedPixels(picture)).toBe(2 * 2);

  expect(refused).toEqual([]);
});
