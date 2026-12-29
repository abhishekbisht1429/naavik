import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { against, cellOf, comparisonsPath, FIRST, renderComparisons, SECOND, sideOf, sidesAnswer, verdict } from "../sidesTesting";
import { MISSION_PATH, renderOverviewAt } from "./overviewPageTesting";

afterEach(() => { cleanup(); window.localStorage.clear(); });

test("the panel beside the ring keeps its head and scrolls what is under it: the selected configuration, and what they share", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`);

  // The selected configuration: what it holds is a named region the keyboard reaches; its head is not in it.
  const selected = await screen.findByRole("region", { name: "The selected configuration" });
  const held = within(selected).getByRole("region", { name: "Of the selected configuration" });
  expect(held.tabIndex).toBe(0);
  expect(held.parentElement).toBe(selected);
  expect(held.contains(within(selected).getByLabelText("Its score"))).toBe(true);
  expect(held.contains(within(selected).getByRole("button", { name: "Compare with…" }))).toBe(true);
  expect(held.contains(within(selected).getByText("B1 · selected"))).toBe(false);
  expect(held.contains(within(selected).getByRole("button", { name: "Fold this panel" }))).toBe(false);

  // What every configuration shares, in its place: its components scroll; its head, counts and files stay.
  const ring = within(screen.getByRole("img", { name: "Configurations on the mission ring" }));
  fireEvent.click(ring.getByRole("button", { name: "What every configuration shares" }));
  const shared = await screen.findByRole("region", { name: "What every configuration is made of" });
  const components = within(shared).getByRole("region", { name: "Its components and their settings" });
  expect(components.tabIndex).toBe(0);
  expect(components.parentElement).toBe(shared);
  expect(within(components).getAllByRole("group").length).toBeGreaterThan(0);
  expect(within(shared).getAllByRole("group").every((component) => components.contains(component))).toBe(true);
  expect(components.contains(within(shared).getByLabelText("Its counts"))).toBe(false);
  expect(components.contains(within(shared).getByLabelText("Its session files"))).toBe(false);
  expect(components.contains(within(shared).getByRole("button", { name: "Fold this panel" }))).toBe(false);
});

test("where sides are compared, the verdict and the selected configuration under it are one named region beside the ring", async () => {
  renderComparisons(comparisonsPath({ mission: [FIRST, SECOND], lens: "overview" }), () => sidesAnswer({
    sides: [sideOf(FIRST, FIRST, [0], 0), sideOf(SECOND, SECOND, [1], 1)], cells: [cellOf(1, FIRST, 0.73), cellOf(3, SECOND, 0.75)],
    against: [null, against("pair", { verdict: verdict(0.02, 1), apart: [1] })],
  }));
  const beside = await screen.findByRole("region", { name: "Beside the configurations" });
  expect(within(beside).getByRole("region", { name: "The verdict of the sides" })).toBeTruthy();
  expect(await within(beside).findByRole("region", { name: "The selected configuration" })).toBeTruthy();
  // It stands in the row with the ring's panel, which it is as tall as.
  expect(beside.parentElement).toBe(screen.getByRole("region", { name: "Configurations" }).parentElement);
});
