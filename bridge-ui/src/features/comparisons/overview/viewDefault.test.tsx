import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { forgetRemembered } from "../../../ui/kept";
import { against, cellOf, comparisonsPath, FIRST, renderComparisons, SECOND, sideOf, sidesAnswer, verdict } from "../sidesTesting";
import { MISSION_PATH, renderOverviewAt } from "./overviewPageTesting";

afterEach(cleanup);

const tree = () => screen.queryByRole("img", { name: "Configurations as a tree" });
const ring = () => screen.queryByRole("img", { name: "Configurations on the mission ring" });

/** The mission's page, opened by a reader who has chosen no view (the helper opens it as one who chose the Graph:
 * forgotten before the overview is read and drawn). */
function openFresh() {
  const rendered = renderOverviewAt(`/missions/${MISSION_PATH}`);
  forgetRemembered();
  return rendered;
}

test("a mission's overview opens as the tree; the Graph is the second choice; a view chosen is kept", async () => {
  openFresh();
  await waitFor(() => expect(tree()).toBeTruthy());
  expect(ring()).toBeNull();
  expect(screen.getByText(/^Configurations · tree/)).toBeTruthy();
  const choice = within(screen.getByRole("radiogroup", { name: "Configurations as" }));
  expect(choice.getAllByRole("radio").map((each) => (each as HTMLInputElement).value)).toEqual(["tree", "graph"]);
  expect((choice.getByRole("radio", { name: "Tree" }) as HTMLInputElement).checked).toBe(true);

  // The Graph chosen: the ring, with the path to the best under it; and it is what the mission opens as again.
  fireEvent.click(choice.getByRole("radio", { name: "Graph" }));
  await waitFor(() => expect(ring()).toBeTruthy());
  expect(tree()).toBeNull();
  cleanup();
  renderOverviewAt(`/missions/${MISSION_PATH}`);
  await waitFor(() => expect(ring()).toBeTruthy());

  // The Tree chosen again is kept as well.
  fireEvent.click(screen.getByRole("radio", { name: "Tree" }));
  await waitFor(() => expect(tree()).toBeTruthy());
  cleanup();
  renderOverviewAt(`/missions/${MISSION_PATH}`);
  await waitFor(() => expect(tree()).toBeTruthy());
  expect(ring()).toBeNull();
});

/** The two launches as sides, the second against the first as a pair. */
const sides = () => sidesAnswer({
  sides: [sideOf(FIRST, FIRST, [0], 0), sideOf(SECOND, SECOND, [1], 1)], cells: [cellOf(1, FIRST, 0.73), cellOf(3, SECOND, 0.75)],
  against: [null, against("pair", { verdict: verdict(0.02, 1), apart: [1] })],
});

test("sides compared are shown on the ring, where their pairs are joined, until the reader chooses a view; one side alone opens as the tree", async () => {
  renderComparisons(comparisonsPath({ mission: [FIRST, SECOND], lens: "overview" }), sides);
  await waitFor(() => expect(ring()).toBeTruthy());
  expect(await within(ring()!).findByLabelText("Pair A1 – B1")).toBeTruthy();
  expect((screen.getByRole("radio", { name: "Graph" }) as HTMLInputElement).checked).toBe(true);

  // The tree chosen for them is kept.
  fireEvent.click(screen.getByRole("radio", { name: "Tree" }));
  await waitFor(() => expect(tree()).toBeTruthy());
  cleanup();
  renderComparisons(comparisonsPath({ mission: [FIRST, SECOND], lens: "overview" }), sides);
  await waitFor(() => expect(tree()).toBeTruthy());
  expect(ring()).toBeNull();

  // One side picked: an overview as a mission's is.
  cleanup();
  renderComparisons(comparisonsPath({ mission: [FIRST], lens: "overview" }), () => undefined);
  await waitFor(() => expect(tree()).toBeTruthy());
  expect(ring()).toBeNull();
});
