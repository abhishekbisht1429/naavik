// Getting around the control room, against a real bridge (src/tests/bridge/test_bridge_navigation_e2e.py): the
// trail under the tabs, a closed tab opened again, the graph's colours and experiments, and the map.
import { expect, type Locator, type Page, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const training = process.env.TRAINING ?? "";
const analysis = process.env.ANALYSIS ?? "";

// A launch's short name says when it was made in the browser's zone.
test.use({ timezoneId: "UTC", viewport: { width: 1600, height: 1000 } });

const trail = (page: Page) => page.getByRole("navigation", { name: "Trail" });
/** A picture of the page, when asked for (`SHOT`); of a `drawing`, once it has stopped moving. */
const shot = async (page: Page, name: string, drawing?: Locator) => {
  if (!process.env.SHOT) return;
  if (drawing) await still(drawing);
  await page.screenshot({ path: `${process.env.SHOT}-${name}.png` });
};
test.beforeEach(async ({ page }) => {
  const theme = process.env.THEME;
  if (theme) await page.addInitScript((value) => localStorage.setItem("naavik-theme", value), theme);
});
/** Waits until `drawing` is the same twice, a moment apart. */
async function still(drawing: Locator): Promise<void> {
  let before: Buffer | null = null;
  await expect.poll(async () => {
    const now = await drawing.screenshot();
    const same = before !== null && before.equals(now);
    before = now;
    return same;
  }, { intervals: [500], timeout: 30_000, message: "the dots settle" }).toBe(true);
}
/** `address` at another page: its token is after the page's path. */
const at = (path: string) => address.replace(/\/#/, `${path}#`);

test("a tab's trail is the way it came, from where its first page belongs; it comes back with a closed tab", async ({ page }) => {
  await page.goto(at(`/launches/${analysis}`));
  await expect(trail(page)).toHaveText("Campaign vitMission sweepLaunch 12-07 05:57Analysis 12-08 09:10");
  await shot(page, "analysis");

  await trail(page).getByRole("link", { name: "Launch 12-07 05:57" }).click();
  await expect(page).toHaveURL(new RegExp(`/launches/${training}$`));
  await expect(trail(page).locator("[aria-current]")).toHaveText("Launch 12-07 05:57");
  // Gone back from, the analysis is off the trail; the browser's back and forward still go to it.
  await expect(trail(page)).toHaveText("Campaign vitMission sweepLaunch 12-07 05:57");
  await shot(page, "back");
  await page.goBack();
  await expect(trail(page)).toHaveText("Campaign vitMission sweepLaunch 12-07 05:57Analysis 12-08 09:10");
  await page.goForward();
  await expect(trail(page)).toHaveText("Campaign vitMission sweepLaunch 12-07 05:57");

  await page.reload();
  await expect(trail(page)).toHaveText("Campaign vitMission sweepLaunch 12-07 05:57");
  await expect(page.getByRole("tab")).toHaveCount(1);

  await page.getByRole("tab", { selected: true }).locator("..").getByRole("button", { name: /^Close/ }).click();
  await expect(trail(page)).toHaveText("Launches");
  await page.getByRole("button", { name: "Reopen closed tab" }).click();
  await expect(page).toHaveURL(new RegExp(`/launches/${training}$`));
  await expect(trail(page).getByRole("link", { name: "Mission sweep" })).toBeVisible();

  // Too narrow for every page: the middle folds into a menu.
  await page.setViewportSize({ width: 340, height: 900 });
  await trail(page).getByRole("button", { name: /more page/ }).first().click();
  await expect(page.getByRole("menuitem").first()).toBeVisible();
  await shot(page, "folded");
});

test("Home draws missions and sessions by their type, and launches with their experiments, which open their pages", async ({ page }) => {
  // A launch's experiments are known here once it has been looked at.
  for (const [launch, experiment] of [[training, "j/small/001"], [analysis, "j/probe/000"]]) {
    await page.goto(at(`/launches/${launch}`));
    await expect(page.getByRole("link", { name: `Open experiment ${experiment}` })).toBeVisible();
  }
  await page.goto(address);
  const legend = page.getByLabel("Colours");
  for (const group of ["Training missions", "Analysis missions", "Mixed missions", "Training sessions", "Analysis sessions"]) {
    await expect(legend.getByRole("button", { name: group, exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: /^Shown: \d+ of \d+ kinds$/ }).click();
  await page.getByRole("checkbox", { name: "Launches (2)" }).check();
  await page.getByRole("checkbox", { name: "Experiments (5)" }).check();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^View/ }).click();
  await page.getByText("Tiers", { exact: true }).click();
  await page.keyboard.press("Escape");
  await shot(page, "home", page.getByRole("img", { name: "Files and launches" }));
  await page.getByText("List", { exact: true }).click();
  const list = page.getByRole("table", { name: "Shown" });
  await expect(list.getByRole("row", { name: /both\.yaml mixed mission/ })).toBeVisible();
  await expect(list.getByRole("row", { name: new RegExp(`${analysis} analysis launch`) })).toBeVisible();
  await list.getByRole("row", { name: /j\/small\/001/ }).getByRole("button", { name: "Open" }).click();
  await expect(page).toHaveURL(new RegExp(`/launches/${training}/experiments/j/small/001$`));
  await expect(trail(page).locator("[aria-current]")).toHaveText("Experiment small/001");
});

test("Home's controls are one row at 1380 px wide, the legend and zoom on the drawing, which fills the window", async ({ page }) => {
  await page.setViewportSize({ width: 1380, height: 900 });
  await page.goto(address);
  const drawing = page.getByRole("img", { name: "Files and launches" });
  await expect(drawing.locator("canvas")).toHaveCount(1);
  const controls = (await page.getByRole("group", { name: "Graph controls" }).boundingBox())!;
  expect(controls.height).toBeLessThan(40);
  const box = (await drawing.boundingBox())!;
  for (const [name, part] of [["legend", page.getByRole("region", { name: "Legend" })], ["zoom", page.getByRole("button", { name: "Zoom in" })]] as const) {
    const at = (await part.boundingBox())!;
    expect(at.y >= box.y && at.y + at.height <= box.y + box.height, `the ${name} is on the drawing`).toBe(true);
  }
  expect(900 - (box.y + box.height), "the drawing reaches the window's bottom").toBeLessThan(40);
  await shot(page, "home-toolbar");
});

test("a page's back button goes where its trail came from, named as the trail names it", async ({ page }) => {
  // An analysis launch opened on its own: its trail comes from the training it analyses, its mission named in its header.
  await page.goto(at(`/launches/${analysis}`));
  await expect(trail(page)).toHaveText("Campaign vitMission sweepLaunch 12-07 05:57Analysis 12-08 09:10");
  await expect(page.getByRole("link", { name: /^Up to / })).toHaveCount(0);
  await page.getByRole("link", { name: "Back to Launch 12-07 05:57" }).click();
  await expect(page).toHaveURL(new RegExp(`/launches/${training}$`));
  await expect(trail(page).locator("[aria-current]")).toHaveText("Launch 12-07 05:57");
  await expect(page.getByRole("link", { name: "Open experiment j/small/001" })).toBeVisible();
  // Before it on the trail is where it belongs.
  await expect(page.getByRole("link", { name: "Back to Mission sweep" })).toBeVisible();
  await shot(page, "back-to-parent");

});

test("the trail is a bar the page starts below, with a shadow along it only while the page is scrolled", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 420 });
  await page.goto(at(`/launches/${training}`));
  await expect(page.getByRole("link", { name: "Open experiment j/small/001" })).toBeVisible();
  const bar = trail(page);
  const content = page.locator("[data-page-content]:visible");
  const below = (await bar.boundingBox())!.y + (await bar.boundingBox())!.height;
  const first = (await content.locator(":scope > *").first().boundingBox())!;
  expect(first.y - below, "the page's first line starts a little below the trail's").toBeGreaterThan(4);
  expect(first.y - below).toBeLessThan(40);
  expect(await content.evaluate((box) => box.scrollHeight > box.clientHeight + 100), "the page scrolls").toBe(true);

  const shadow = () => bar.evaluate((nav) => getComputedStyle(nav).boxShadow);
  const flat = await shadow();
  await content.evaluate((box) => box.scrollTo(0, 120));
  await expect.poll(shadow).not.toBe(flat);
  await shot(page, "scrolled");
  await content.evaluate((box) => box.scrollTo(0, 0));
  await expect.poll(shadow).toBe(flat);
});

test("Home's rings are switched on by kind in View, and kept", async ({ page }) => {
  // A launch's experiments are known here once it has been looked at.
  for (const [launch, experiment] of [[training, "j/small/001"], [analysis, "j/probe/000"]]) {
    await page.goto(at(`/launches/${launch}`));
    await expect(page.getByRole("link", { name: `Open experiment ${experiment}` })).toBeVisible();
  }
  await page.goto(address);
  await page.getByRole("button", { name: /^Shown: \d+ of \d+ kinds$/ }).click();
  await page.getByRole("checkbox", { name: /^Launches/ }).check();
  await page.getByRole("checkbox", { name: /^Experiments/ }).check();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^View/ }).click();
  const rings = page.getByRole("group", { name: "Rings" });
  await expect(rings.getByRole("switch", { name: "Campaigns" })).toBeChecked();
  for (const kind of ["Folders", "Missions", "Launches"]) {
    await expect(rings.getByRole("switch", { name: kind })).not.toBeChecked();
    await rings.getByRole("switch", { name: kind }).check();
  }
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "View (changed)" })).toBeVisible();
  await shot(page, "home-rings", page.getByRole("img", { name: "Files and launches" }));

  await page.reload();
  await page.getByRole("button", { name: /^View/ }).click();
  for (const kind of ["Campaigns", "Folders", "Missions", "Launches"]) await expect(rings.getByRole("switch", { name: kind })).toBeChecked();
});

test("a state hidden in Home's View is hidden on Home and on the map, with nothing of it left to light", async ({ page }) => {
  await page.goto(at(`/launches/${training}`));
  await expect(page.getByRole("link", { name: "Open experiment j/small/001" })).toBeVisible();
  await page.goto(address);
  await page.getByRole("button", { name: /^Shown: \d+ of \d+ kinds$/ }).click();
  await page.getByRole("checkbox", { name: /^Launches/ }).check();
  await page.getByRole("checkbox", { name: /^Experiments/ }).check();
  await page.keyboard.press("Escape");
  const states = page.getByRole("group", { name: "States" });
  await expect(states.getByRole("button", { name: "Failed", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^View/ }).click();
  const hide = page.getByRole("group", { name: "Hide" });
  await hide.getByText(/^Failed \(\d+\)$/).click();
  await expect(hide.getByRole("checkbox", { name: /^Failed/ })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "View (changed)" })).toBeVisible();
  await expect(states.getByRole("button", { name: "Failed", exact: true })).toHaveCount(0);
  await shot(page, "home-hide-failed", page.getByRole("img", { name: "Files and launches" }));

  await page.goto(at(`/launches/${training}`));
  await page.getByRole("button", { name: "Map", exact: true }).click();
  const map = page.getByRole("region", { name: "Map" });
  await expect(map.getByRole("img", { name: "Where this page is" }).locator("canvas")).toHaveCount(1);
  await expect(map.getByRole("group", { name: "States" }).getByRole("button").first()).toBeVisible();
  await expect(map.getByRole("button", { name: "Failed", exact: true })).toHaveCount(0);
});

/** Where the dot whose words on hover have `words` is in `drawing`, looked for from its middle outwards. */
async function dotSaying(page: Page, drawing: Locator, words: RegExp): Promise<{ x: number; y: number }> {
  const box = (await drawing.boundingBox())!;
  const points: { x: number; y: number; far: number }[] = [];
  for (let x = 8; x < box.width; x += 7) for (let y = 8; y < box.height; y += 7) points.push({ x, y, far: Math.hypot(x - box.width / 2, y - box.height / 2) });
  for (const { x, y } of points.sort((a, b) => a.far - b.far)) {
    await page.mouse.move(box.x + x, box.y + y);
    if (words.test(await drawing.innerText())) return { x: box.x + x, y: box.y + y };
  }
  throw new Error(`no dot says ${words}`);
}

test("the map projects from the page's corner about its dot, goes where its dots are clicked, and starts anew when opened again", async ({ page }) => {
  await page.goto(at(`/launches/${training}`));
  await expect(page.getByRole("link", { name: "Open experiment j/small/001" })).toBeVisible();
  const button = page.getByRole("button", { name: "Map", exact: true });
  // The page's last line can be scrolled clear of it.
  const clear = await page.locator("[data-page-content]:visible").evaluate((content) => {
    content.scrollTop = content.scrollHeight;
    const last = Math.max(...[...content.querySelectorAll("*")].map((each) => each.getBoundingClientRect().bottom));
    content.scrollTop = 0;
    return last;
  });
  expect(clear).toBeLessThanOrEqual((await button.boundingBox())!.y);
  await button.click();
  const map = page.getByRole("region", { name: "Map" });
  const drawing = map.getByRole("img", { name: "Where this page is" });
  await expect(drawing.locator("canvas")).toHaveCount(1);
  /** The dot in the map's middle says `words`: pointed at again until it does (the panel opens, the map glides). */
  const middleSays = (words: string) => expect(async () => {
    const box = (await drawing.boundingBox())!;
    await page.mouse.move(box.x + 5, box.y + 5);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect(drawing).toContainText(words, { timeout: 200 });
  }).toPass();
  await middleSays(training);
  await shot(page, "map");

  const failed = map.getByRole("button", { name: "Failed", exact: true });
  await failed.click();
  await expect(failed).toHaveAttribute("aria-pressed", "true");
  await shot(page, "map-failed");
  await failed.click();

  const mission = await dotSaying(page, drawing, /missions\/sweep\.yaml/);
  await page.mouse.click(mission.x, mission.y);
  await expect(page).toHaveURL(/\/missions\/campaigns\/vit\/missions\/sweep\.yaml$/);
  await expect(map).toBeVisible();
  // The map has gone there.
  await middleSays("missions/sweep.yaml");
  await shot(page, "map-moved");

  // With less motion asked for, nothing on it moves by itself.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await map.getByRole("button", { name: "Larger map" }).click();
  const large = page.getByRole("dialog", { name: "Map" });
  await expect(large.getByLabel("Search the graph")).toBeVisible();
  await shot(page, "map-large", large.getByRole("img", { name: "The map" }));
  await page.keyboard.press("Escape");
  await expect(large).toBeHidden();
  await expect(map).toBeVisible();
  // Escape in a tool window closes that window alone.
  await page.getByRole("button", { name: "Hosts", exact: true }).click();
  const hosts = page.getByRole("region", { name: "Hosts" });
  await hosts.getByRole("button", { name: /Hosts options/ }).focus();
  await page.keyboard.press("Escape");
  await expect(hosts).toBeHidden();
  await expect(map).toBeVisible();
  // With a button's tooltip open as well.
  await page.mouse.move(5, 5);
  await map.getByRole("button", { name: "Larger map" }).hover();
  await expect(page.getByRole("tooltip")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(map).toBeHidden();
});
