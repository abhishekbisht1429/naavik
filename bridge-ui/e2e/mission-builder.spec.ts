// The sweep builder, against a real bridge serving a project repository
// whose default host runs on this machine (src/tests/bridge/test_bridge_e2e.py):
// a mission file started from a session file, an override and a vary row
// picked from the session's places, previewed and saved. The test commits
// it; mission-launch.spec.ts then launches it.
import { expect, type Page, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const sessionFile = process.env.SESSION_FILE ?? "";

test.beforeAll(() => {
  expect(address, "BRIDGE_URL: the bridge's address with its #token=").toContain("#token=");
  expect(sessionFile, "SESSION_FILE: the session file to start from").not.toBe("");
});

async function pick(page: Page, label: string, search: string, option: string): Promise<void> {
  const select = page.getByRole("combobox", { name: label });
  await select.click();
  await select.fill(search);
  await page.getByRole("option", { name: option, exact: true }).click();
}

test("a mission file is built from a session file, previewed and saved", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(address);
  await expect(page).toHaveURL(/\/campaigns$/);
  // Mission files, all campaigns' (each campaign's page lists its own).
  await page.goto(new URL("/mission-files", address).toString());
  await page.getByLabel("Start from a session file").getByRole("link", { name: sessionFile }).click();
  await expect(page.getByRole("heading", { name: "New mission config" })).toBeVisible();
  await expect(page.getByLabel("Mission file", { exact: true })).toHaveValue("missions/base.yaml");

  await page.getByText("Overrides (0 configured)").click();
  await page.getByRole("button", { name: "Add an override to recipe 1 in run" }).click();
  await pick(page, "Override 1 of recipe 1 in run: address", "max_iter", "session_config.max_iterations");
  await page.getByLabel("Override 1 of recipe 1 in run: value").fill("2");
  await page.getByText("Vary (0 configured)").click();
  await page.getByRole("button", { name: "Add a vary row to recipe 1 in run" }).click();
  await pick(page, "Vary 1 of recipe 1 in run: address", "rng_seed", "session_config.rng_seed");
  await page.getByLabel("Vary 1 of recipe 1 in run: values").fill("1, 2");

  const experiments = page.getByRole("table", { name: "Experiments" });
  await expect(experiments).toContainText("run/base/001", { timeout: 60_000 });
  await expect(experiments).toContainText("session_config.rng_seed=2");
  await expect(page.getByText("missions/base.yaml is not committed", { exact: false })).toBeVisible();

  await page.getByText("Saved code to run", { exact: true }).click();
  await page.getByRole("textbox", { name: "code_to_run as YAML" }).fill("commit: {}");
  await page.getByRole("button", { name: "Save mission" }).click();
  await expect(page.getByRole("alert", { name: "Commit it to launch it" })).toBeVisible();
  const yaml = page.locator("details").filter({ has: page.getByText("Mission YAML", { exact: true }) });
  await yaml.getByText("Mission YAML", { exact: true }).click();
  await expect(yaml.locator("pre")).toContainText(/code_to_run:\s+commit:/);
  expect(await yaml.evaluate((item) => item.compareDocumentPosition(
    [...document.querySelectorAll("h5")].find((heading) => heading.textContent?.startsWith("Launch preview"))!,
  ) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();

  const code = page.getByRole("combobox", { name: "Code override for this launch" });
  await code.click();
  await page.getByRole("option", { name: "the working tree, as a snapshot", exact: true }).click();
  const remember = page.getByRole("checkbox", { name: "Remember these choices" });
  await remember.check();
  await page.goto(new URL("/mission-files/missions/base.yaml", address).toString());
  await expect(remember).toBeChecked();
  await expect(code).toHaveValue("the working tree, as a snapshot");
  await page.getByText("Mission YAML", { exact: true }).click();
  await expect(yaml.locator("pre")).toContainText(/code_to_run:\s+commit:/);
  await remember.uncheck();
  await page.reload();
  await expect(remember).not.toBeChecked();
  await expect(code).toHaveValue("");
});
