// A host's page in the control room, against a real bridge serving a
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

test("the hosts are listed, and a host's page shows its GPUs and the experiment running there", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto(address);
  await expect(page).toHaveURL(/\/campaigns$/);
  await page.getByRole("button", { name: "Hosts", exact: true }).click();
  await page.getByRole("table", { name: "Hosts" }).getByRole("link", { name: "cluster" }).click();
  await expect(page).toHaveURL(/\/hosts\/cluster$/);

  const gpus = page.getByRole("table", { name: "GPUs" });
  await expect(gpus).toContainText("busy outside naavik");
  await expect(gpus).toContainText("5000 / 16384 MiB");
  const jobs = page.getByRole("table", { name: "Your jobs" });
  await jobs.getByRole("link", { name: experiment }).click();
  await expect(page).toHaveURL(new RegExp(`/missions/${mission}/experiments/`));
});
