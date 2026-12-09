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
  await sharedFile.getByLabel("Its components").getByRole("link", { name: /^timer/ }).click();
  await expect(page.getByRole("figure", { name: "Component canvas" })).toBeVisible();
  // Saved by hand here (auto-save off, remembered by the browser): the affected sessions are reviewed first.
  await page.getByRole("switch", { name: "Auto-save" }).uncheck({ force: true });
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


test("the session canvas groups mixed includes by file and keeps the groups after a component is removed and auto-saved", async ({ page }) => {
  await page.goto(address);
  await expect(page).toHaveURL(/\/campaigns$/);
  await page.goto(new URL("/sessions/shared-mix.yaml", address).toString());

  const canvas = page.getByRole("figure", { name: "Session canvas" });
  await expect(canvas.getByRole("group", { name: "Shared", exact: true })).toBeVisible();
  await expect(canvas.getByRole("group", { name: "whole.yaml", exact: true })).toBeVisible();
  await expect(canvas.getByRole("group", { name: "selective.yaml", exact: true })).toBeVisible();
  // Saved by itself (auto-save is on unless turned off).
  const saved = page.waitForResponse((response) => response.url().endsWith("/api/v1/session-edits") && response.request().method() === "POST");
  await canvas.getByRole("button", { name: "Open canvas_resource#remove", exact: true }).click();
  await page.getByRole("dialog", { name: "canvas_resource#remove" })
    .getByRole("button", { name: "Remove from the session" }).click();

  const response = await saved;
  expect(response.ok(), await response.text()).toBeTruthy();
  expect((await response.json())[0].version).toBeTruthy();
  await expect(page.getByRole("region", { name: "Changes" })).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await page.reload();

  await expect(canvas.getByRole("group", { name: "whole.yaml", exact: true })).toBeVisible();
  await expect(canvas.getByRole("group", { name: "selective.yaml", exact: true })).toBeVisible();
  await expect(canvas.getByRole("button", { name: "Open canvas_resource#keep", exact: true })).toBeVisible();
  await expect(canvas.getByRole("button", { name: "Open canvas_resource#other", exact: true })).toBeVisible();
  await expect(canvas.getByRole("button", { name: "Open canvas_resource#remove", exact: true })).toHaveCount(0);

  // Reloaded, the saved removal is still undone from the header: through the history, the file written back.
  const undone = page.waitForResponse((response) => response.url().endsWith("/api/v1/config-versions/undo"));
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  expect((await undone).ok()).toBeTruthy();
  await expect(canvas.getByRole("button", { name: "Open canvas_resource#remove", exact: true })).toBeVisible();
  await page.reload();
  await expect(canvas.getByRole("button", { name: "Open canvas_resource#remove", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Redo", exact: true })).toBeEnabled();

  // History lists the save and its undo; restoring the save removes the component again (itself undoable).
  await page.getByRole("button", { name: "History", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "History of shared-mix.yaml" });
  const rows = drawer.getByLabel(/^Version /);
  await expect(rows.filter({ hasText: "undo" }).first()).toBeVisible();
  const restored = page.waitForResponse((response) => response.url().endsWith("/api/v1/config-versions/restore"));
  await rows.filter({ has: page.getByText("canvas", { exact: true }) }).first().getByRole("button", { name: "Restore" }).click();
  expect((await restored).ok()).toBeTruthy();
  await page.keyboard.press("Escape");
  await expect(canvas.getByRole("button", { name: "Open canvas_resource#remove", exact: true })).toHaveCount(0);
});
