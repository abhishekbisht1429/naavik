// A session file edited, checked and launched from the control room, and
// the mission it made resumed and cancelled, against a real bridge serving
// a project repository whose default host runs on this machine
// (src/tests/bridge/test_bridge_e2e.py).
import { expect, type Page, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const sessionFile = process.env.SESSION_FILE ?? "";

test.beforeAll(() => {
  expect(address, "BRIDGE_URL: the bridge's address with its #token=").toContain("#token=");
  expect(sessionFile, "SESSION_FILE: the session file to edit").not.toBe("");
});

/** Open `path` of the UI in this tab, the token taken from the address first. */
async function open(page: Page, path: string): Promise<void> {
  await page.goto(address);
  await expect(page).toHaveURL(/\/missions$/);
  await page.goto(new URL(path, address).toString());
}

/** Prepare `action`, see what it would do, confirm it, and follow it to its end:
 * the drawer's "It did" text. */
async function confirmAndFollow(page: Page, action: string): Promise<string> {
  await page.getByRole("button", { name: action, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: action });
  await expect(dialog.getByRole("list", { name: "What it would do" })).toBeVisible();
  await dialog.getByRole("button", { name: "Confirm" }).click();
  const drawer = page.getByRole("dialog", { name: action });
  await expect(drawer.getByText("succeeded", { exact: true })).toBeVisible({ timeout: 45_000 });
  return (await drawer.getByRole("alert").filter({ hasText: "It did" }).innerText()).trim();
}

test("a session file is edited, checked, launched and its mission followed", async ({ page }) => {
  test.setTimeout(150_000);
  await open(page, `/configs/${sessionFile}`);
  await page.getByLabel("Outline", { exact: true }).getByText("session_config", { exact: true }).click();
  await page.getByLabel("session_config.max_iterations", { exact: true }).fill("2");

  const changes = page.getByLabel("Changes");
  await expect(changes.getByText("session_config.max_iterations = 2")).toBeVisible();
  const wouldDo = changes.getByRole("list", { name: "What launching would do" });
  await expect(wouldDo).toBeVisible({ timeout: 45_000 });
  await expect(wouldDo).toContainText("run/base/000");

  const did = await confirmAndFollow(page, "Launch");
  const mission = /mission (\S+) submitted/.exec(did)?.[1];
  expect(mission, did).toBeTruthy();

  await page.goto(new URL(`/missions/${mission}`, address).toString());
  await expect(page.getByRole("table", { name: "Experiments" })).toContainText("run/base/000");

  // While its jobs are queued it cannot be resumed; it says why, once.
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  const refused = page.getByRole("dialog", { name: "Resume" });
  await expect(refused.getByRole("alert")).toContainText("still has jobs in the queue");
  expect(((await refused.getByRole("alert").innerText()).match(/still has jobs/g) ?? []).length).toBe(1);
  await refused.getByRole("button", { name: "Close" }).click();

  expect(await confirmAndFollow(page, "Cancel")).toMatch(/[1-9]\d* jobs asked to stop/);
  await page.keyboard.press("Escape");

  // Cancelled before a checkpoint: once its jobs have ended, it runs again
  // from its config as a new attempt.
  const again = "Resume or restart";
  await expect(async () => {
    await page.getByRole("button", { name: again, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: again });
    try {
      await expect(dialog.getByRole("list", { name: "What it would do" })).toBeVisible({ timeout: 2_000 });
    } catch (error) {
      await dialog.getByRole("button", { name: "Close" }).click();
      throw error;
    }
  }).toPass({ timeout: 60_000 });
  const dialog = page.getByRole("dialog", { name: again });
  await expect(dialog.getByRole("list", { name: "What it would do" })).toContainText("run/base/000");
  await dialog.getByRole("button", { name: "Confirm" }).click();
  const drawer = page.getByRole("dialog", { name: again });
  await expect(drawer.getByText("succeeded", { exact: true })).toBeVisible({ timeout: 45_000 });
  await expect(drawer.getByRole("alert").filter({ hasText: "It did" })).toContainText(/attempt 2: 1 experiments resubmitted/);
});

test("a session opens as its canvas, drawn under the bridge's policy, and a component opens from it", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await open(page, `/sessions/${sessionFile}`);
  const canvas = page.getByRole("figure", { name: "Session canvas" });
  const settings = canvas.getByRole("button", { name: "Open Session settings" });
  await expect(settings).toBeVisible({ timeout: 30_000 });
  // At least one step in the lane, seen (React Flow measured it).
  await expect(canvas.locator(".react-flow__node").filter({ has: page.getByRole("button") }).nth(1)).toBeVisible();
  // The hooks' tiers as bands around the steps.
  await expect(canvas.getByRole("group", { name: "Outermost tier" })).toBeVisible();
  // A node dragged stays where it was put, in this browser, until the layout is reset.
  const node = canvas.locator('.react-flow__node[data-id="session-settings"]');
  const before = (await node.boundingBox())!;
  await page.mouse.move(before.x + 10, before.y + 10);
  await page.mouse.down();
  await page.mouse.move(before.x + 130, before.y + 90, { steps: 8 });
  await page.mouse.up();
  const dragged = (await node.boundingBox())!;
  expect(dragged.x - before.x).toBeGreaterThan(50);
  await page.reload();
  await expect(settings).toBeVisible({ timeout: 30_000 });
  const reset = page.getByRole("button", { name: "Reset layout" });
  await expect(reset).toBeEnabled();
  await reset.click();
  await expect(reset).toBeDisabled();
  await settings.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Form")).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();
  expect(errors).toEqual([]);
});
