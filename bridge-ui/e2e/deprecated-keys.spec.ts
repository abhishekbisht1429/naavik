/** A session that writes a deprecated key: the canvas and the form say what to do instead, the key is offered nowhere it is
 * not written, and removing it leaves nothing to say. */
import { expect, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const shot = (name: string) => process.env.NAAVIK_SHOT?.replace(".png", `${name}.png`);

test("a deprecated key is marked where it is written, and gone once removed", async ({ page }) => {
  await page.goto(address);
  await expect(page).toHaveURL(/:\d+\/$/);

  // The mission builder names it so in its list of places, and says what to do instead once it is picked.
  await page.goto(new URL("/missions/new?from=old.yaml&openedFrom=session", address).toString());
  await page.getByText("Overrides (0 configured)").click({ timeout: 15_000 });
  await page.getByRole("button", { name: /^Add an override to recipe 1/ }).click();
  await page.getByRole("combobox", { name: /^Override 1 of recipe 1 .*address$/ }).click();
  await expect(page.getByRole("option", { name: "recorder.call_every" })).toBeVisible();
  await page.getByRole("option", { name: "recorder.log_every (deprecated)" }).click();
  await expect(page.getByText("deprecated: use call_every")).toBeVisible();
  if (shot("-mission")) await page.screenshot({ path: shot("-mission") });

  await page.goto(new URL("/sessions/old.yaml", address).toString());
  await expect(page.getByText("deprecated settings", { exact: true })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Errors and warnings: 2 warnings" }).click();
  const warnings = page.getByRole("group", { name: "recorder: warnings" });
  await expect(warnings.getByText("log_every is deprecated: use call_every")).toBeVisible();
  await expect(warnings.getByText("section.every is deprecated: the section follows call_every")).toBeVisible();
  // Nothing of it stops a launch.
  await expect(page.getByRole("button", { name: "Launch", exact: true })).toBeEnabled();
  if (shot("")) await page.screenshot({ path: shot("") });

  await warnings.getByRole("button", { name: "recorder" }).click();
  const card = page.getByRole("dialog");
  const old = card.getByRole("group", { name: "recorder.log_every is deprecated" });
  await expect(old.getByText("use call_every")).toBeVisible();
  // One it does not write is not offered: a folded line tells of it.
  const unused = card.getByRole("group", { name: "Deprecated settings not used here" });
  await expect(unused).toBeHidden();
  await card.getByText("1 deprecated setting, not used here").click();
  await expect(unused).toContainText("prefix: lines have no prefix any more");
  if (shot("-card")) await page.screenshot({ path: shot("-card") });
  await old.getByRole("button", { name: "remove recorder.log_every" }).click();
  await expect(old).toHaveCount(0);
  await card.getByRole("button", { name: "remove recorder.section.every" }).click();
  await expect(card.getByText("deprecated", { exact: true })).toHaveCount(0);
  await expect(card.getByLabel("recorder.log_every", { exact: true })).toHaveCount(0);
  await expect(card.getByText("2 deprecated settings, not used here")).toBeVisible();
  if (shot("-unused")) await card.getByText("2 deprecated settings, not used here").scrollIntoViewIfNeeded();
  if (shot("-unused")) await page.screenshot({ path: shot("-unused") });
  await expect(page.getByLabel("Errors and warnings: no errors or warnings")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("deprecated settings", { exact: true })).toHaveCount(0);
});

test("one a checkpoint recorded is marked on the component imported from it", async ({ page }) => {
  await page.goto(address);
  await expect(page).toHaveURL(/:\d+\/$/);
  await page.goto(new URL("/sessions/importing.yaml", address).toString());
  await expect(page.getByText("deprecated setting", { exact: true })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Errors and warnings: 1 warning" }).click();
  await expect(page.getByText("log_every is deprecated: use call_every")).toBeVisible();
  await page.getByLabel("Open recorder#imported", { exact: true }).click();
  const saved = page.getByRole("dialog").getByRole("group", { name: "Deprecated settings it was saved with" });
  await expect(saved).toContainText("log_every is deprecated: use call_every");
  if (shot("-imported")) await page.screenshot({ path: shot("-imported") });
});
