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
  await expect(page).toHaveURL(/:\d+\/$/);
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

  await page.goto(new URL(`/launches/${mission}`, address).toString());
  await expect(page.getByRole("link", { name: "Open experiment run/base/000" })).toBeVisible();     // its run, on its tree

  // Queued jobs cannot be resumed, so the action is unavailable up front.
  await expect(page.getByRole("button", { name: "Resume", exact: true })).toBeDisabled();

  // Cancelled by itself (a launch's others would go on): ticked in "Cancel some…".
  await page.locator("summary").filter({ hasText: /^More actions$/ }).click();
  await page.getByRole("button", { name: "Cancel some…" }).click();
  const picker = page.getByRole("dialog", { name: "Cancel some experiments" });
  await picker.getByRole("checkbox", { name: /run\/base\/000/ }).check();
  expect(await confirmAndFollow(page, "Cancel 1 experiment")).toMatch(/\b1 job asked to stop/);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();

  // Cancelled before a checkpoint: once its jobs have ended, it runs again
  // from its config as a new attempt.
  const again = "Resume or restart";
  await expect(async () => {
    await page.getByRole("button", { name: again, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: again });
    try {
      // Long enough for the preparation to read the status on a busy machine; closing sooner throws it away.
      await expect(dialog.getByRole("list", { name: "What it would do" })).toBeVisible({ timeout: 15_000 });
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
  await page.keyboard.press("Escape");

  // Launched by itself, the session file is launched as its generated mission file: the launch names
  // it, and its page says what it is generated from and lists the launch.
  const ofMission = page.getByText("of mission", { exact: false });
  await expect(ofMission).toBeVisible();
  await ofMission.getByRole("link", { name: sessionFile, exact: true }).click();
  // (It opens on the mission's overview, the launch followed from lit: a query may follow the file.)
  await expect(page).toHaveURL(new RegExp(`/missions/${sessionFile.replace(/[.]/g, "\\.")}(\\?|$)`));
  await expect(page.getByLabel("Generated from")).toContainText(sessionFile);
  // (The launch page, kept open in its tab, has the badge too, hidden.)
  await expect(page.getByText("generated", { exact: true }).locator("visible=true")).toHaveCount(1);
  // Launched, its launches are listed under its history, once unfolded.
  await page.getByRole("button", { name: /show the list/ }).click({ timeout: 30_000 });
  await expect(page.getByRole("link", { name: mission!, exact: true })).toBeVisible({ timeout: 30_000 });
});

test("session launch validates engine parameters and sends explicit overrides for preparation", async ({ page }) => {
  await open(page, `/sessions/${sessionFile}`);
  await page.getByRole("button", { name: "Launch", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Launch with" });
  await dialog.getByText("Engine parameters", { exact: true }).click();
  const heartbeat = dialog.getByLabel("Heartbeat timeout");
  const poll = dialog.getByLabel("Stop sync poll interval");
  await expect(heartbeat).toHaveAttribute("placeholder", "30");
  await poll.fill("0");
  await expect(dialog.getByText("Enter a number greater than zero.")).toBeVisible();
  const next = dialog.getByRole("button", { name: "Preview", exact: true });
  await expect(next).toBeDisabled();
  await poll.fill("");
  await heartbeat.fill("45");

  const prepared = page.waitForResponse((response) => response.url().endsWith("/operations/launch/prepare"));
  await next.click();
  const response = await prepared;
  expect(response.ok(), await response.text()).toBeTruthy();
  expect(response.request().postDataJSON().engine_options).toEqual(["--heartbeat-timeout=45"]);
  // What launching would do is shown in the same box, with Launch: no second box.
  await expect(dialog.getByRole("list", { name: "What it would do" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Launch", exact: true })).toBeEnabled();
  await expect(page.getByRole("dialog")).toHaveCount(1);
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
  const node = canvas.locator('.react-flow__node[data-id="panel-own"]');
  const before = (await node.boundingBox())!;
  await page.mouse.move(before.x + 10, before.y + 6);
  await page.mouse.down();
  await page.mouse.move(before.x + 130, before.y + 86, { steps: 8 });
  await page.mouse.up();
  const dragged = (await node.boundingBox())!;
  expect(dragged.x - before.x).toBeGreaterThan(50);
  await page.reload();
  await expect(settings).toBeVisible({ timeout: 30_000 });
  const reset = page.getByRole("button", { name: "Reset layout" });
  await expect(reset).toBeEnabled();
  await reset.click();
  await expect(reset).toBeDisabled();
  // The steps and the frames inside the outermost stay where they are laid out; the outermost takes them all along.
  const step = canvas.locator('.react-flow__node[data-id="integration_train"]');
  const hook = canvas.locator('.react-flow__node[data-id="forward_context"]');
  const tier = canvas.locator('.react-flow__node[data-id="tier-outermost"]');
  const offset = async () => {
    const [inner, outer] = [(await step.boundingBox())!, (await tier.boundingBox())!];
    return { x: Math.round(inner.x - outer.x), y: Math.round(inner.y - outer.y) };
  };
  const inside = await offset();
  await expect(step).not.toHaveClass(/\bdraggable\b/);
  await expect(hook).not.toHaveClass(/\bdraggable\b/);
  const titleBox = (await canvas.getByText("Outermost tier").boundingBox())!;
  const tierBefore = (await tier.boundingBox())!;
  await page.mouse.move(titleBox.x + 4, titleBox.y + 4);
  await page.mouse.down();
  await page.mouse.move(titleBox.x + 84, titleBox.y + 24, { steps: 8 });
  await page.mouse.up();
  expect((await tier.boundingBox())!.x - tierBefore.x).toBeGreaterThan(50);
  expect(await offset()).toEqual(inside);
  await reset.click();
  await expect(reset).toBeDisabled();
  // Pointing at a step brings out the steps it is linked to.
  const linked = canvas.locator('.react-flow__node[data-id="integration_data"]');
  await step.hover();
  await expect(linked).toHaveCSS("outline-style", "solid");
  // Every line is drawn; those not at it fade while it is pointed at.
  await expect(canvas.locator('.react-flow__edge path[style*="opacity: 0.2"]').first()).toBeAttached();
  await page.mouse.move(5, 5);
  await expect(linked).toHaveCSS("outline-style", "none");
  await settings.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Form")).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();

  // An edit not saved: its tab says so, and keeps it while another tab shows. (Saved by hand here: with
  // auto-save on, the edit is saved moments later, and whether closing the tab still asks is a race.)
  await page.getByRole("switch", { name: "Auto-save" }).uncheck({ force: true });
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
    .getByRole("link", { name: "Comparisons" })
    .click({ modifiers: ["ControlOrMeta"] });
  await expect(
    tabs.getByRole("tab", { name: "Comparisons", selected: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/comparisons/);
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

test("components are inserted and wired pin to pin; a role's selector says what fills it", async ({ page }) => {
  await open(page, `/sessions/${sessionFile}`);
  const canvas = page.getByRole("figure", { name: "Session canvas" });
  await expect(canvas.getByRole("button", { name: "Open Session settings" })).toBeVisible({ timeout: 30_000 });
  // The role data_manager needs, on what fills it.
  await expect(canvas.locator('.react-flow__node[data-id="integration_dataset"]').getByText("role · dataset")).toBeVisible();
  // Saved by hand: the changes wait in Changes, open, to be read (with auto-save on they save, unseen).
  await page.getByRole("switch", { name: "Auto-save" }).uncheck({ force: true });

  // Inserted: drawn in its place (a hook's frame), red while call_every is still to fill in.
  await page.getByRole("button", { name: "Insert", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Insert", exact: true });
  // A new component's tab per category; the shared files of the campaign and the repository beside.
  await expect(picker.getByText("Global components")).toBeVisible();
  await picker.getByText("Naavik", { exact: true }).click();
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

  // A role unbound from its dialog, opened from its card.
  await canvas.getByLabel("Fill the role dataset", { exact: true }).click();
  await page.getByRole("dialog", { name: "Role dataset", exact: true }).getByRole("button", { name: "Unbind" }).click();
  await expect(changes.getByText("role_bindings.dataset")).toBeVisible();
});
