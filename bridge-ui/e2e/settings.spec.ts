// Editing a host's and the project's safe settings, and adding a host,
// against a real bridge (src/tests/bridge/test_bridge_e2e.py).
import { expect, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";

test("a host and the project are changed, a host is added, and views share a side", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(address);
  await page.getByRole("button", { name: "Campaigns", exact: true }).click();
  await page.getByRole("button", { name: "Hosts", exact: true }).click();
  const top = await page.getByRole("region", { name: "Campaigns" }).boundingBox();
  const bottom = await page.getByRole("region", { name: "Hosts" }).boundingBox();
  expect(bottom!.y).toBeGreaterThanOrEqual(top!.y + top!.height);
  expect(bottom!.x).toBe(top!.x);

  const hosts = page.getByRole("region", { name: "Hosts" });
  await hosts.getByRole("link", { name: "Settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings of box" });
  await settings.getByLabel("GPU pool").fill("2");
  await page.getByRole("button", { name: "Review the change" }).click();
  await expect(page.getByRole("dialog", { name: "What will change" })).toContainText("gpus: 2");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("GPU pool")).toHaveValue("2");
  await expect(page.getByRole("button", { name: "Review the change" })).toBeDisabled();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-host.png` });
  await settings.press("Escape");
  await expect(settings).toBeHidden();

  await hosts.getByRole("button", { name: "Add host" }).click();
  await page.getByLabel("Name", { exact: true }).fill("other");
  await page.getByLabel("SSH name").fill("other-login");
  await page.getByLabel("Missions directory").fill("/o/m");
  await page.getByLabel("Python environments directory").fill("/o/e");
  await page.getByLabel("Datasets directory").fill("/o/d");
  await page.getByRole("button", { name: "Review the addition" }).click();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(hosts.getByRole("list", { name: "Hosts" }).getByRole("link", { name: "other", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Project settings" }).click();
  const project = page.getByRole("region", { name: "Project settings" });
  await project.getByLabel("Code to run", { exact: true }).fill("working_tree");
  await project.getByRole("button", { name: "Review the change" }).click();
  await expect(page.getByRole("dialog", { name: "What will change" })).toContainText("working_tree");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(project.getByRole("button", { name: "Review the change" })).toBeDisabled();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-project.png` });
});
