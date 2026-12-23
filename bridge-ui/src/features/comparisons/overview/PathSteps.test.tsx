import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { configurationNames } from "./overview";
import { analysisMissionAnswer, overviewAnswer } from "./overviewTesting";
import { PathSteps } from "./PathSteps";

afterEach(cleanup);

/** The steps as read: each line's ends, change and verdict. */
function steps() {
  return within(screen.getByRole("group", { name: "The path to the best" })).getAllByRole("button")
    .map((step) => [...step.children].map((part) => part.textContent));
}

test("each step of the path to the best is a line: its two configurations, what changed, and its verdict", () => {
  // A0 → A1 (source lr) → A3 (depth), the best.
  const overview = analysisMissionAnswer();
  render(<PathSteps overview={overview} names={configurationNames(overview)} selected={3} onSelect={() => {}} />);

  expect(steps()).toEqual([
    ["A0 → A1", "source lr → 3e-4", "A1 better by 0.040 ±0.002, past the 0.005 its noise allows"],
    ["A1 → A3", "depth → 12", "A3 better by 0.060 ±0.002, past the 0.005 its noise allows"],
  ]);
});

test("a step says what else may explain its verdict, and a step with no verdict says so", () => {
  // A0 → B0 (the session file: each launched at its own commit) → B1; B0 with no score.
  const base = overviewAnswer();
  const overview = overviewAnswer({
    configurations: base.configurations.map((configuration, index) => (index === 2 ? { ...configuration, score: null } : configuration)),
    links: base.links.map((link, index) => (index === 3 ? { ...link, verdict: "unknown", difference: null, better: null } : link)),
    path: [0, 2, 3], path_links: [1, 3], path_scored: false,
  });
  render(<PathSteps overview={overview} names={configurationNames(overview)} selected={3} onSelect={() => {}} />);

  expect(steps()).toEqual([
    ["A0 → B0", "frozen → [\"head.*\"]", "B0 better by 0.010 ±0.002, past the 0.005 its noise allows · their runs are of different code (more than one commit)"],
    ["B0 → B1", "lr → 3e-4", "no verdict: a side has no finished run"],
  ]);
});

test("a step clicked selects the configuration it leads to; the selected one's step is marked", () => {
  const overview = analysisMissionAnswer();
  const onSelect = vi.fn();
  render(<PathSteps overview={overview} names={configurationNames(overview)} selected={3} onSelect={onSelect} />);
  const list = within(screen.getByRole("group", { name: "The path to the best" }));

  expect(list.getByRole("button", { name: /^A1 → A3/ }).getAttribute("aria-current")).toBe("true");
  expect(list.getByRole("button", { name: /^A0 → A1/ }).getAttribute("aria-current")).toBeNull();
  fireEvent.click(list.getByRole("button", { name: /^A0 → A1/ }));

  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(onSelect).toHaveBeenCalledWith(1);
});

test("no path to the best (none known, or the best is a starting point): no list", () => {
  for (const change of [{ path: [], path_links: [] }, { path: [3], path_links: [] }]) {
    const overview = overviewAnswer(change);
    const { container } = render(<PathSteps overview={overview} names={configurationNames(overview)} selected={3} onSelect={() => {}} />);
    expect(container.textContent).toBe("");
    cleanup();
  }
});
