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
  // A step never leaves the hook around it: dragged right and down, the hook grows with it.
  const step = canvas.locator('.react-flow__node[data-id="integration_train"]');
  const frameNode = canvas.locator('.react-flow__node[data-id="forward_context"]');
  const frame = (await frameNode.boundingBox())!;
  const at = (await step.boundingBox())!;
  await page.mouse.move(at.x + 8, at.y + 8);
  await page.mouse.down();
  await page.mouse.move(at.x + 300, at.y + 200, { steps: 10 });
  await page.mouse.up();
  const kept = (await step.boundingBox())!;
  const grownFrame = (await frameNode.boundingBox())!;
  expect(grownFrame.width).toBeGreaterThan(frame.width + 50);
  expect(kept.x + kept.width).toBeLessThanOrEqual(grownFrame.x + grownFrame.width + 1);
  expect(kept.y + kept.height).toBeLessThanOrEqual(grownFrame.y + grownFrame.height + 1);
  // Nor over the frame's `· after` line; nor past its left or its title.
  const after = (await frameNode.getByText("forward_context · after").boundingBox())!;
  expect(kept.y + kept.height).toBeLessThanOrEqual(after.y + 1);
  await page.mouse.move(kept.x + 8, kept.y + 8);
  await page.mouse.down();
  await page.mouse.move(kept.x - 900, kept.y - 700, { steps: 10 });
  await page.mouse.up();
  const left = (await step.boundingBox())!;
  expect(left.x).toBeGreaterThanOrEqual(grownFrame.x - 1);
  expect(left.y).toBeGreaterThan(grownFrame.y + 20);
  await reset.click();
  await expect(reset).toBeDisabled();
  // A frame keeps its look; pointed at, a plus at its bottom-right corner makes it larger.
  const hook = canvas.locator('.react-flow__node[data-id="forward_context"]');
  const grow = hook.getByLabel("Resize forward_context").locator("xpath=..");
  await page.mouse.move(5, 5);
  await expect(grow).toHaveCSS("opacity", "0");
  await hook.hover({ position: { x: 20, y: 10 } });
  await expect(grow).toHaveCSS("opacity", "1");
  // The frames and bands round it, which grow with it.
  const boxes = async () => Promise.all((await canvas.locator(".react-flow__node").all()).map(async (item) =>
    ({ id: await item.getAttribute("data-id"), box: (await item.boundingBox())! })));
  const contains = (outer: { x: number; y: number; width: number; height: number }, inner: typeof outer) =>
    outer.x <= inner.x + 1 && outer.y <= inner.y + 1 &&
    outer.x + outer.width + 1 >= inner.x + inner.width && outer.y + outer.height + 1 >= inner.y + inner.height;
  const start = (await hook.boundingBox())!;
  const round = (await boxes()).filter((item) => item.id !== "forward_context" && contains(item.box, start)).map((item) => item.id);
  const corner = (await grow.boundingBox())!;
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
  await page.mouse.down();
  await page.mouse.move(corner.x + 160, corner.y + 120, { steps: 8 });
  await page.mouse.up();
  const grown = (await hook.boundingBox())!;
  expect(grown.width).toBeGreaterThan(start.width + 100);
  expect(round.length).toBeGreaterThan(0);
  for (const item of await boxes()) if (round.includes(item.id)) expect(contains(item.box, grown)).toBe(true);
  // Dragged against its parent's edge, a frame takes the frames round it along.
  await hook.getByText("forward_context · before").hover();
  const title = (await hook.getByText("forward_context · before").boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(title.x + 200, title.y + 150, { steps: 10 });
  await page.mouse.up();
  const carried = (await hook.boundingBox())!;
  expect(carried.x).toBeGreaterThan(grown.x + 100);
  for (const item of await boxes()) if (round.includes(item.id)) expect(contains(item.box, carried)).toBe(true);
  // A frame made smaller takes in what is in it: a frame in it is made smaller too, and stays inside.
  const smallest = (ids: (string | null)[], all: { id: string | null; box: { width: number; height: number } }[]) =>
    all.filter((item) => ids.includes(item.id)).sort((a, b) => a.box.width * a.box.height - b.box.width * b.box.height)[0]!.id!;
  const parentId = smallest(round, await boxes());
  const parent = canvas.locator(`.react-flow__node[data-id="${parentId}"]`);
  const drag = async (node: typeof parent, label: string, dx: number, dy: number) => {
    await node.hover({ position: { x: 20, y: 10 } });
    const at = (await node.getByLabel(`Resize ${label}`).locator("xpath=..").boundingBox())!;
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await page.mouse.down();
    await page.mouse.move(at.x + at.width / 2 + dx, at.y + at.height / 2 + dy, { steps: 8 });
    await page.mouse.up();
  };
  await page.setViewportSize({ width: 1600, height: 1400 }); // the corners, once grown, are below the default
  await drag(parent, parentId, 300, 220);
  const roomy = (await parent.boundingBox())!;
  await drag(hook, "forward_context", 240, 170);
  const big = (await hook.boundingBox())!;
  expect(big.width).toBeGreaterThan(carried.width + 150);
  await drag(parent, parentId, -300, -220);
  const tight = (await parent.boundingBox())!;
  const taken = (await hook.boundingBox())!;
  expect(tight.width).toBeLessThan(roomy.width - 150);
  expect(taken.width).toBeLessThan(big.width - 20);
  expect(contains(tight, taken)).toBe(true);
  await page.mouse.move(5, 5);
  await page.setViewportSize({ width: 1280, height: 720 });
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

test("in edit mode components are inserted and wired pin to pin; a role's selector says what fills it", async ({ page }) => {
  await open(page, `/sessions/${sessionFile}`);
  const canvas = page.getByRole("figure", { name: "Session canvas" });
  await expect(canvas.getByRole("button", { name: "Open Session settings" })).toBeVisible({ timeout: 30_000 });
  // The role data_manager needs, on what fills it, read-only.
  await expect(canvas.locator('.react-flow__node[data-id="integration_dataset"]').getByText("role · dataset")).toBeVisible();
  await page.getByRole("button", { name: "Edit the canvas" }).click();

  // Inserted: drawn in its place (a hook's frame), red while call_every is still to fill in.
  await page.getByRole("button", { name: "Insert", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Insert", exact: true });
  // A new component's tab per category; the shared files of the campaign and the repository beside.
  await expect(picker.getByText("In the repository")).toBeVisible();
  await picker.getByRole("tab", { name: "Hooks" }).click();
  await picker.getByRole("button", { name: "timer", exact: true }).click();
  await picker.getByRole("button", { name: "Insert", exact: true }).click();
  await expect(canvas.locator('.react-flow__node[data-id="timer"]').getByText("needs fixing")).toBeVisible({ timeout: 15_000 });
  const changes = page.getByLabel("Changes");

  /** Drag `from`'s output pin onto the pin `pin` of `to`. */
  const drag = async (from: string, to: string, pin: string) => {
    const out = (await canvas.getByLabel(`Output ${from}`, { exact: true }).boundingBox())!;
    const into = (await canvas.getByLabel(`Pin ${to}.${pin}`, { exact: true }).boundingBox())!;
    await page.mouse.move(out.x + out.width / 2, out.y + out.height / 2);
    await page.mouse.down();
    await page.mouse.move(into.x + into.width / 2, into.y + into.height / 2, { steps: 12 });
    await page.mouse.up();
  };
  // A step does not fit a resource's pin: nothing happens.
  await drag("integration_train", "data_manager", "ddp");
  await expect(changes.getByText("data_manager.dependency_bindings.ddp")).toHaveCount(0);
  // A resource does: wired for data_manager only.
  await drag("integration_ddp_model", "data_manager", "ddp");
  await expect(changes.getByText("data_manager.dependency_bindings.ddp")).toBeVisible();

  // A role unbound from its selector.
  await canvas.getByLabel("Fill the role dataset", { exact: true }).click();
  await page.getByRole("option", { name: "None (unbind)" }).click();
  await expect(changes.getByText("role_bindings.dataset")).toBeVisible();
});
