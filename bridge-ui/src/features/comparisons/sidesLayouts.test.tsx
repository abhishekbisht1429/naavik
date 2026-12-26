import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { against, cellOf, comparisonsPath, FIRST, renderComparisons, SECOND, sideOf, sidesAnswer, valueOf, verdict } from "./sidesTesting";
import type { Sides } from "./sides";

afterEach(() => { cleanup(); window.localStorage.clear(); });

const pick = (target: string, kind: string) => ({ target, kind, nodes: [target], experiments: [] });

/** Two files picked, each with the runs of one launch: the second's against the first's, pair by pair. */
function filesAnswer(kind: string, files: [string, string]): Sides {
  return sidesAnswer({
    sides: [sideOf("old", FIRST, [0, 1], 1, { picks: [pick(`file:${files[0]}`, kind)] }), sideOf("new", SECOND, [2, 3], 3, { picks: [pick(`file:${files[1]}`, kind)] })],
    cells: [cellOf(0, FIRST, 0.7), cellOf(1, FIRST, 0.73), cellOf(2, SECOND, 0.701), cellOf(3, SECOND, 0.75)],
    differences: [{ fact: 1, kind: "between", values: [[valueOf([], files[0])], [valueOf(["head.*"], files[1])]], groups: [[0], [1]], lacking: [] }],
    against: [null, against("matched", { apart: [1], matched: {
      pairs: [[0, 2], [1, 3]], facts: [1], verdicts: [verdict(0.001, null), verdict(0.02, 3)], of: 2, ahead: 2, clear: 1, behind: 0, gain: 0.012, unmatched: [[], []],
    } })],
  });
}

const filesAt = (files: [string, string]) => comparisonsPath({
  sides: [{ name: "old", targets: [`file:${files[0]}`] }, { name: "new", targets: [`file:${files[1]}`] }], lens: "overview",
});

test.each([
  ["session files", "session_file", ["configs/train.yaml", "configs/attn.yaml"] as [string, string]],
  ["mission files", "mission_file", ["missions/sweep.yaml", "missions/wide.yaml"] as [string, string]],
])("%s against each other are, for now, shown as runs are: the frame, the ring with both on it, the verdict and what differs", async (said, kind, files) => {
  renderComparisons(filesAt(files), () => filesAnswer(kind, files));

  const frame = within(await screen.findByRole("region", { name: "What is compared" }));
  expect(within(await frame.findByRole("listitem", { name: "Side new" })).getByText(new RegExp(`${said.slice(0, -1)} ${files[1]} · 4 runs of 2 configurations · best 0.750`))).toBeTruthy();
  const panel = within(screen.getByRole("region", { name: "The verdict of the sides" }));
  expect(panel.getByLabelText("How the pairs went").textContent).toMatch(/^2 pairs of configurations, each differing in fine_tuned_model: frozen alone: new ahead in 2 of 2/);
  expect(panel.getByLabelText("What differs").textContent).toContain(`new["head.*"] [session: ${files[1]}]`);
  const ring = within(screen.getByRole("img", { name: "Configurations on the mission ring" }));
  expect(ring.getByLabelText("Pair A1 – B1").hasAttribute("data-ahead")).toBe(true);
});
