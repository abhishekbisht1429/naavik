/** A session file that leaves a mapping, a list and a choice to its launch: its form says so, and the mission builder and
 * the launch box give each in the fields it has there. */
import { expect, type Locator, type Page, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const session = process.env.SESSION_FILE ?? "";
const shot = async (page: Page, name: string) => {
  const path = process.env.NAAVIK_SHOT?.replace(".png", `-${name}.png`);
  if (path) await page.screenshot({ path });
};

async function giveWidth(given: Locator, width: string) {
  await given.getByRole("button", { name: "Add fields for head" }).click();
  await given.getByRole("textbox", { name: "head.width" }).fill(width);
  await given.getByRole("textbox", { name: "head.width" }).press("Enter");
}

async function giveShapeAndExtra(shape: Locator, extra: Locator) {
  await shape.getByRole("button", { name: "Add fields for shape" }).click();
  await expect(shape.getByText(/one of these sets of settings: length; or radius/)).toBeVisible();
  await shape.getByRole("button", { name: "+ radius" }).click();
  await shape.getByRole("textbox", { name: "shape.radius" }).fill("2.5");
  await shape.getByRole("textbox", { name: "shape.radius" }).press("Enter");
  await expect(shape.getByText(/length/)).toHaveCount(0);
  await extra.getByRole("button", { name: "Add fields for extra" }).click();
  await extra.getByRole("textbox", { name: "New key in extra", exact: true }).fill("depth");
  await extra.getByRole("textbox", { name: "Value for new key in extra" }).fill("[1, 2]");
  await extra.getByRole("button", { name: "Add", exact: true }).click();
}

test("the builder gives an asked mapping in its fields, writes nothing before, and varies it value by value", async ({ page }) => {
  await page.goto(address);
  await expect(page).toHaveURL(/:\d+\/$/);
  await page.goto(new URL(`/missions/new?from=${session}&openedFrom=session`, address).toString());
  const asked = page.getByRole("alert", { name: "Asked at launch by the session file" });
  await asked.getByRole("button", { name: "Override headed: head in recipe 1" }).click({ timeout: 30_000 });
  await expect(asked.getByText("give its value below")).toBeVisible();
  const head = page.getByRole("group", { name: /^Override 1 of recipe 1 .*: value$/ });
  await expect(head.getByRole("textbox")).toHaveCount(0);      // nothing is written for it yet, null neither
  await expect(page.getByText("No value given yet")).toBeVisible();
  await giveWidth(head, "8");
  await expect(page.getByText("No value given yet")).toHaveCount(0);
  await asked.getByRole("button", { name: "Vary headed: sizes in recipe 1" }).click();
  const sizes = page.getByRole("group", { name: /^Vary 1 of recipe 1 .*: values$/ });
  const first = sizes.getByRole("group", { name: /value 1$/ });
  await first.getByRole("textbox", { name: "New item of sizes" }).fill("4");
  await first.getByRole("button", { name: "Add to sizes" }).click();
  await sizes.getByRole("button", { name: /^Add a value to/ }).click();
  const second = sizes.getByRole("group", { name: /value 2$/ });
  await second.getByRole("button", { name: "An empty list" }).click();
  await asked.getByRole("button", { name: "Override headed: kind in recipe 1" }).click();
  await page.getByRole("combobox", { name: /^Override 2 of recipe 1 .*: value$/ }).click();
  await page.getByRole("option", { name: "wide" }).click();
  for (const key of ["shape", "extra"]) await asked.getByRole("button", { name: `Override headed: ${key} in recipe 1` }).click();
  const shape = page.getByRole("group", { name: /^Override 3 of recipe 1 .*: value$/ });
  await giveShapeAndExtra(shape, page.getByRole("group", { name: /^Override 4 of recipe 1 .*: value$/ }));
  await expect(asked).toHaveCount(0);
  await expect(page.getByRole("table", { name: "Experiments" })).toContainText("base/001", { timeout: 60_000 });
  await head.scrollIntoViewIfNeeded();
  await shot(page, "mission");
  await shape.scrollIntoViewIfNeeded();
  await shot(page, "sections");
});

test("the session's form says each is asked, and the launch box gives them in their fields", async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto(address);
  await expect(page).toHaveURL(/:\d+\/$/);
  await page.goto(new URL(`/sessions/${session}`, address).toString());
  await page.getByLabel("Open headed", { exact: true }).click({ timeout: 30_000 });
  const card = page.getByRole("dialog");
  for (const key of ["head", "sizes", "kind", "shape", "extra"])
    await expect(card.getByRole("note", { name: new RegExp(`headed\\.${key} is asked at launch`) })).toBeVisible();
  await expect(card.getByRole("button", { name: /^Give .*head here$/ })).toBeVisible();
  await expect(card.getByText("ask_at_launch")).toHaveCount(0);
  await shot(page, "form");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Launch", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Launch with" });
  const asked = dialog.getByLabel("Asked at launch", { exact: true });
  const preview = dialog.getByRole("button", { name: "Preview", exact: true });
  await expect(preview).toBeDisabled();
  await giveWidth(asked.getByRole("group", { name: "resources.headed.head", exact: true }), "8");
  const sizes = asked.getByRole("group", { name: "resources.headed.sizes", exact: true });
  for (const size of ["4", "5"]) {
    await sizes.getByRole("textbox", { name: "New item of sizes" }).fill(size);
    await sizes.getByRole("button", { name: "Add to sizes" }).click();
  }
  await asked.getByRole("combobox", { name: "resources.headed.kind" }).click();
  await page.getByRole("option", { name: "wide" }).click();
  const field = (key: string) => asked.getByRole("group", { name: `resources.headed.${key}`, exact: true });
  await giveShapeAndExtra(field("shape"), field("extra"));
  await shot(page, "launch");
  await preview.click();
  const launch = dialog.getByRole("button", { name: "Launch", exact: true });
  await expect(launch).toBeEnabled({ timeout: 60_000 });
  await launch.click();
  await expect(dialog.getByText("succeeded", { exact: true })).toBeVisible({ timeout: 90_000 });
});
