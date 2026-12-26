/** The row over the mission's tree: each column's heading, then what the scores are. Nothing in it is written over
 * anything else: the scores' heading starts past the last column's, and what may be added is a list beside the
 * zoom's buttons, not marks in the row. */

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { MISSION_PATH, renderOverviewAt } from "./overviewPageTesting";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

test("the scores' heading starts past the last column's heading, and the scores' tracks under it", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`);
  fireEvent.click(await screen.findByRole("radio", { name: "Tree" }));
  const drawing = await screen.findByRole("img", { name: "Configurations as a tree" });
  const tree = within(drawing);

  const boxes = tree.getAllByRole("button", { name: /^Level / }).map((heading) => heading.querySelector(".heading-box")!);
  const ends = boxes.map((box) => Number(box.getAttribute("x")) + Number(box.getAttribute("width")));
  const scores = tree.getByLabelText(/^Scores: /);
  const starts = Number(scores.querySelector("text")!.getAttribute("x"));
  expect(starts).toBeGreaterThanOrEqual(Math.max(...ends));
  // Each row's scores are held where their heading is, their track first.
  for (const track of tree.getAllByLabelText(/ on the scores' track$/)) {
    expect(Number(track.closest("[data-hold-x]")!.getAttribute("data-hold-x")) + Number(track.getAttribute("x"))).toBe(starts);
  }
});

test("what may be added is no mark in the headings' row: it is in the list beside the zoom's buttons", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`);
  fireEvent.click(await screen.findByRole("radio", { name: "Tree" }));
  const drawing = await screen.findByRole("img", { name: "Configurations as a tree" });
  expect(within(drawing).queryByRole("button", { name: /^Split by .* too$/ })).toBeNull();
  expect(drawing.contains(screen.getByRole("button", { name: "Add a column" }))).toBe(false);

  fireEvent.click(within(drawing).getByRole("button", { name: "Split no more by lr" }));
  fireEvent.click(screen.getByRole("button", { name: "Add a column" }));
  const offer = await screen.findByRole("menuitem", { name: "Split by lr too" });
  expect(offer.textContent).toContain("hidden in every tree");
});
