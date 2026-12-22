// A host in the control room's Hosts panel, against a real bridge serving a
// repository with a mission running on this machine with the `host`
// scheduler; `nvidia-smi` is a fake with one GPU used by something else
// (src/tests/bridge/test_bridge_e2e.py).
import { expect, test } from "@playwright/test";

const address = process.env.BRIDGE_URL ?? "";
const mission = process.env.MISSION ?? "";
const experiment = process.env.EXPERIMENT ?? "";

test.beforeAll(() => {
  expect(address, "BRIDGE_URL: the bridge's address with its #token=").toContain("#token=");
  expect(mission, "MISSION: the mission running there").not.toBe("");
});

test("the hosts are listed, and a host chosen shows its GPUs and the experiment running there in the panel", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto(address);
  await expect(page).toHaveURL(/:\d+\/$/);
  await page.getByRole("button", { name: "Hosts", exact: true }).click();
  // In the panel itself: no page opens.
  const panel = page.getByRole("region", { name: "Hosts" });
  await panel.getByRole("link", { name: "cluster", exact: true }).click();
  await expect(panel.getByRole("button", { name: "All hosts" })).toBeVisible();
  await expect(page).toHaveURL(/:\d+\/$/);

  const gpus = panel.getByRole("list", { name: "GPUs" });
  await expect(gpus).toContainText("busy outside naavik");
  await expect(gpus).toContainText("4.9 GiB / 16 GiB");
  const jobs = panel.getByRole("list", { name: `Jobs of ${mission}` });
  await jobs.getByRole("link", { name: experiment }).click();
  await expect(page).toHaveURL(new RegExp(`/launches/${mission}/experiments/`));
});

const LAUNCH = "vit-small-patch16-masked-pretraining-20261207-055700-a1b2c3";

/** A busy host: 8 GPUs, and more jobs with long names than the panel is wide or high. */
const BUSY = {
  warnings: ["the GPU pool names GPU 9, which is not there"], host: "cluster", scheduler: "host", gpu_pool: null, gpu_limit: 6, gpu_problem: null,
  gpus: Array.from({ length: 8 }, (_, index) => ({
    index, uuid: `GPU-${index}`, memory_used_mib: index < 5 ? 41459 : 0, memory_total_mib: 49140, in_pool: index !== 7,
    held_by: index < 4 ? `h1.1_${index}` : null, mission: index < 4 ? LAUNCH : null,
    experiment: index < 4 ? `pretraining/learning_rate_and_weight_decay_sweep/00${index}` : null, busy_outside: index === 4,
  })),
  jobs: Array.from({ length: 24 }, (_, index) => ({
    job: `h1.1_${index}`, name: "a-job", state: index < 4 ? "running" : "pending", gpus: 1, mission: index < 16 ? LAUNCH : `${LAUNCH}-second`,
    node: "pretraining", experiment: `pretraining/learning_rate_and_weight_decay_sweep/${String(index).padStart(3, "0")}`,
    waiting: index < 4 ? null : "waiting for GPUs: needs 1; 0 free now (limit 6)",
  })),
};

test("a busy host fits a narrow panel, which scrolls sideways only when narrower still", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.route("**/api/v1/hosts/cluster/usage", (route) => route.fulfill({ json: BUSY }));
  await page.goto(address);
  await page.getByRole("button", { name: "Hosts", exact: true }).click();
  const panel = page.getByRole("region", { name: "Hosts" });
  await panel.getByRole("link", { name: "cluster", exact: true }).click();
  await expect(panel.getByRole("list", { name: "GPUs" }).getByRole("listitem")).toHaveCount(8);

  /** Drags the panel's edge until it is about `width` wide; how far its content is wider than it. */
  const overflowAt = async (width: number) => {
    const box = (await panel.boundingBox())!;
    await page.mouse.move(box.x + box.width + 2, box.y + 300);
    await page.mouse.down();
    await page.mouse.move(box.x + width + 2, box.y + 300, { steps: 5 });
    await page.mouse.up();
    expect(Math.abs((await panel.boundingBox())!.width - width)).toBeLessThan(8);
    if (process.env.SHOT) await panel.screenshot({ path: `${process.env.SHOT}-panel-${width}.png` });
    return panel.evaluate((region) => Math.max(...[...region.querySelectorAll("*")].map((each) =>
      getComputedStyle(each).overflowX === "auto" ? each.scrollWidth - each.clientWidth : 0)));
  };
  expect(await overflowAt(380)).toBe(0);
  expect(await overflowAt(288)).toBe(0);
  expect(await overflowAt(200)).toBeGreaterThan(0);
  await expect(panel.getByRole("list", { name: "GPUs" })).toContainText("busy outside naavik");
});
