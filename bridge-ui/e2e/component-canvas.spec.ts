import { expect, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";

test("a missing import leaves the session editable, and a shared component saves from its canvas", async ({ page }) => {
  await page.goto(address);
  await expect(page).toHaveURL(/\/campaigns$/);
  await page.goto(new URL("/sessions/settings.yaml?focus=timer", address).toString());
  const timer = page.getByRole("dialog", { name: "timer" });
  await expect(timer.getByLabel("timer.call_every", { exact: true })).toHaveValue("5");
  await timer.getByRole("button", { name: "Done" }).click();
  const canvas = page.getByRole("figure", { name: "Session canvas" });
  await canvas.getByRole("button", { name: "Open import_components.model", exact: true }).click();
  const imported = page.getByRole("dialog", { name: "import_components.model" });
  await expect(imported.getByText("Checkpoint unavailable")).toBeVisible();
  await expect(imported.getByLabel("import_components.model.checkpoint", { exact: true })).toHaveValue("runs/missing");

  await page.goto(new URL("/components", address).toString());
  const sharedFile = page.getByLabel("Shared file shared-components/periodic.yaml");
  await sharedFile.getByRole("link", { name: "Open in canvas" }).click();
  await expect(page.getByRole("figure", { name: "Component canvas" })).toBeVisible();
  const field = page.getByLabel("timer.call_every", { exact: true });
  await field.fill("12");
  const review = page.getByLabel("Affected sessions");
  await expect(review.getByRole("link", { name: "settings.yaml" })).toBeVisible();
  await page.getByRole("button", { name: "Save component", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await expect(review).toHaveCount(0);
  await page.reload();
  await expect(field).toHaveValue("12");
});

test("shared YAML opens in the component canvas from Open canvas and from existing links", async ({ page }) => {
  await page.goto(address);
  await expect(page).toHaveURL(/\/campaigns$/);

  const file = "shared-components/periodic.yaml";
  await page.goto(new URL(`/configs/${file}`, address).toString());
  await page.getByRole("link", { name: "Open canvas", exact: true }).click();
  await expect(page.getByRole("figure", { name: "Component canvas" })).toBeVisible();
  await expect(page.getByLabel("timer.call_every", { exact: true })).toBeVisible();

  await page.goto(new URL(`/sessions/${file}`, address).toString());
  await expect(page.getByRole("figure", { name: "Component canvas" })).toBeVisible();
  await expect(page.getByLabel("timer.call_every", { exact: true })).toBeVisible();
});
