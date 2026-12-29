import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { MISSION_PATH, renderOverviewAt } from "./overviewPageTesting";
import { SECOND } from "./overviewTesting";

afterEach(cleanup);

test("each run of the selected configuration has two links, each said as what it opens: its launch's page, and the run's own page", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`);

  const runs = within(await screen.findByLabelText("Its runs"));
  // B1 is selected (the best): two runs of the second launch, a row each.
  const launches = runs.getAllByRole("link", { name: "Launch #2's page" });
  expect(launches.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([["launch #2 ↗", `/launches/${SECOND}`], ["launch #2 ↗", `/launches/${SECOND}`]]);
  const run = runs.getByRole("link", { name: "Open #2 probes/attn-lr/000" });
  expect(run.getAttribute("href")).toBe(`/launches/${SECOND}/experiments/probes/attn-lr/000`);
  // Two targets side by side on the row: the launch's number is no part of the run's link.
  expect(run.textContent).toBe("probes/attn-lr/000 seed 1 ↗");
  expect(run.parentElement).toBe(launches[0]!.parentElement);
  expect(run.parentElement!.textContent).toBe("launch #2 ↗ · probes/attn-lr/000 seed 1 ↗");
  expect(runs.getAllByRole("link")).toHaveLength(4);
});
