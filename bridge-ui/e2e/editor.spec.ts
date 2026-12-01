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
  await expect(page).toHaveURL(/\/campaigns$/);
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
  // A step cannot be dragged out of the hook around it.
  const step = canvas.locator('.react-flow__node[data-id="integration_train"]');
  const frame = (await canvas.locator('.react-flow__node[data-id="forward_context"]').boundingBox())!;
  const at = (await step.boundingBox())!;
  await page.mouse.move(at.x + 8, at.y + 8);
  await page.mouse.down();
  await page.mouse.move(at.x + 900, at.y + 700, { steps: 10 });
  await page.mouse.up();
  const kept = (await step.boundingBox())!;
  expect(kept.x + kept.width).toBeLessThanOrEqual(frame.x + frame.width + 1);
  expect(kept.y + kept.height).toBeLessThanOrEqual(frame.y + frame.height + 1);
  // Pointing at a step brings out the steps it is linked to.
  const linked = canvas.locator('.react-flow__node[data-id="integration_data"]');
  const edges = canvas.locator(".react-flow__edge");
  const unpointed = await edges.count();
  await step.hover();
  await expect(linked).toHaveCSS("outline-style", "solid");
  // What it needs, and its hooks' reads, are drawn while it is pointed at.
  expect(await edges.count()).toBeGreaterThan(unpointed);
  await page.mouse.move(5, 5);
  await expect(linked).toHaveCSS("outline-style", "none");
  await reset.click();
  await settings.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Form")).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();

  // An edit not saved: its tab says so, and keeps it while another tab shows.
  await settings.click();
  await dialog
    .getByLabel("session_config.max_iterations", { exact: true })
    .fill("7");
  await dialog.getByRole("button", { name: "Done" }).click();
  const tabs = page.getByRole("tablist", { name: "Pages" });
  const sessionTab = tabs.getByRole("tab", { name: /^Session · / });
  await expect(tabs.getByTitle("unsaved changes")).toBeVisible();
  const openBefore = await tabs.getByRole("tab").count();
  await page
    .getByRole("navigation", { name: "Pages" })
    .getByRole("link", { name: "Hosts" })
    .click({ modifiers: ["ControlOrMeta"] });
  await expect(
    tabs.getByRole("tab", { name: "Hosts", selected: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/hosts$/);
  await expect(tabs.getByRole("tab")).toHaveCount(openBefore + 1);
  await sessionTab.click();
  await expect(page).toHaveURL(/\/sessions\//);
  await settings.click();
  await expect(
    dialog.getByLabel("session_config.max_iterations", { exact: true }),
  ).toHaveValue("7");
  await dialog.getByRole("button", { name: "Done" }).click();
  // Closing it asks first.
  await tabs.getByRole("button", { name: /^Close Session · / }).click();
  const leave = page.getByRole("dialog", { name: "Unsaved changes" });
  await leave.getByRole("button", { name: "Stay" }).click();
  await expect(tabs.getByRole("tab")).toHaveCount(openBefore + 1);
  await tabs.getByRole("button", { name: /^Close Session · / }).click();
  await leave.getByRole("button", { name: "Leave" }).click();
  await expect(tabs.getByRole("tab")).toHaveCount(openBefore);
  await expect(sessionTab).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("in edit mode a component is wired by drawing from it, and a role bound by dropping it on one", async ({ page }) => {
  await open(page, `/sessions/${sessionFile}`);
  const canvas = page.getByRole("figure", { name: "Session canvas" });
  await expect(canvas.getByRole("button", { name: "Open Session settings" })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Edit the canvas" }).click();
  const roles = canvas.getByLabel("Roles");
  await expect(roles.getByText("dataset → integration_dataset")).toBeVisible();

  // Drawn from data_manager to ddp: the dependency data_manager declares on ddp.
  const from = (await canvas.locator('.react-flow__node[data-id="data_manager"] [data-handleid="s-bottom"]').boundingBox())!;
  const to = (await canvas.locator('.react-flow__node[data-id="ddp"] [data-handleid="s-top"]').boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
  await page.mouse.up();
  const changes = page.getByLabel("Changes");
  await expect(changes.getByText("data_manager.dependency_bindings.ddp")).toBeVisible();

  // A role unbound from its slot, then dropped back on a component of its kind.
  await roles.getByRole("button", { name: "Unbind dataset" }).click();
  await expect(roles.getByText("dataset → its default")).toBeVisible();
  await roles.getByLabel("Role dataset").dragTo(canvas.locator('.react-flow__node[data-id="integration_dataset"]'));
  await expect(roles.getByText("dataset → integration_dataset")).toBeVisible();
  await expect(changes.getByText("role_bindings.dataset")).toBeVisible();

  // A role dropped on a component of another kind is refused, saying why.
  await roles.getByLabel("Role dataset").dragTo(canvas.locator('.react-flow__node[data-id="integration_train"]'));
  await expect(page.getByRole("alert").filter({ hasText: "dataset is a resource" })).toBeVisible();
});
