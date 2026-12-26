import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { against, cellOf, comparisonsPath, FIRST, renderComparisons, SECOND, sideOf, sidesAnswer, verdict } from "../sidesTesting";
import { overviewLink } from "./overviewAddress";
import { MISSION_PATH, renderOverviewAt } from "./overviewPageTesting";

afterEach(cleanup);

const sharedPanel = () => screen.queryByRole("region", { name: "What every configuration is made of" });
const selectedPanel = () => screen.queryByRole("region", { name: "The selected configuration" });
const SHARED = "What every configuration shares";
/** What the drawing marks as selected, by name. */
const pressed = (drawing: { getAllByRole: (role: string) => HTMLElement[] }) =>
  drawing.getAllByRole("button").filter((each) => each.getAttribute("aria-pressed") === "true").map((each) => each.getAttribute("aria-label"));

test("the ring's middle clicked selects what every configuration shares: its panel is beside the ring in the selected one's place, and the page stays where it is", async () => {
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
  try {
    const { router } = renderOverviewAt(`/missions/${MISSION_PATH}`);
    const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));
    await waitFor(() => expect(selectedPanel()).toBeTruthy());
    expect(sharedPanel()).toBeNull();
    const middle = ring.getByRole("button", { name: SHARED });
    expect(middle.getAttribute("aria-pressed")).toBe("false");
    expect(pressed(ring)).toEqual(["B1 0.750"]);
    scroll.mockClear();

    fireEvent.click(middle);
    await waitFor(() => expect(sharedPanel()).toBeTruthy());
    expect(selectedPanel()).toBeNull();
    // The middle is the one selected, no dot is; and it is in the address, as a configuration selected is.
    expect(pressed(ring)).toEqual([SHARED]);
    await waitFor(() => expect(router.state.location.search).toMatchObject({ shared: true }));
    // Nothing is brought into view: the mission's summary (where it is launched) is the New launch button's.
    expect(scroll).not.toHaveBeenCalled();

    // A configuration selected replaces it.
    fireEvent.click(ring.getByRole("button", { name: /^A0 / }));
    await waitFor(() => expect(selectedPanel()).toBeTruthy());
    expect(sharedPanel()).toBeNull();
    expect(pressed(ring)).toEqual(["A0 0.700"]);
    await waitFor(() => expect(router.state.location.search).toMatchObject({ configuration: "train-0" }));
    expect(router.state.location.search).not.toHaveProperty("shared");
  } finally {
    scroll.mockRestore();
  }
});

test("the middle is selected from the keyboard, and its tip says what a click opens", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`);
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));
  const middle = ring.getByRole("button", { name: SHARED });
  fireEvent.mouseMove(middle);
  expect(await screen.findByText("click: everything they share, component by component")).toBeTruthy();
  fireEvent.keyDown(middle, { key: "Enter" });
  await waitFor(() => expect(sharedPanel()).toBeTruthy());
});

test("as a tree, the root (the mission) clicked selects what every configuration shares; a configuration clicked replaces it", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`);
  fireEvent.click(await screen.findByRole("radio", { name: "Tree" }));
  const tree = within(await screen.findByRole("img", { name: "Configurations as a tree" }));
  const root = tree.getByRole("button", { name: SHARED });
  expect(root.getAttribute("aria-pressed")).toBe("false");
  expect(root.textContent).toContain("click: everything they share, component by component");

  fireEvent.click(root);
  await waitFor(() => expect(sharedPanel()).toBeTruthy());
  expect(selectedPanel()).toBeNull();
  expect(pressed(tree)).toEqual([SHARED]);

  fireEvent.click(tree.getByRole("button", { name: /^A1 / }));
  await waitFor(() => expect(selectedPanel()).toBeTruthy());
  expect(sharedPanel()).toBeNull();
  expect(pressed(tree)).toEqual(["A1 0.730"]);
});

test("an address that says what they share is selected opens on its panel, the configuration it names kept for when one is selected again", async () => {
  const link = overviewLink(MISSION_PATH, { shared: true, configuration: "train-0" });
  const query = Object.entries(link.search).map(([key, value]) => `${key}=${encodeURIComponent(typeof value === "string" ? value : JSON.stringify(value))}`).join("&");
  renderOverviewAt(`/missions/${MISSION_PATH}?${query}`);

  await waitFor(() => expect(sharedPanel()).toBeTruthy());
  expect(selectedPanel()).toBeNull();
  const ring = within(screen.getByRole("img", { name: "Configurations on the mission ring" }));
  expect(pressed(ring)).toEqual([SHARED]);
});

test("folded while what they share is selected, the strip says so, and opens its panel again", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`);
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));
  fireEvent.click(ring.getByRole("button", { name: SHARED }));
  await waitFor(() => expect(sharedPanel()).toBeTruthy());

  fireEvent.click(within(sharedPanel()!).getByRole("button", { name: "Fold this panel" }));
  await waitFor(() => expect(sharedPanel()).toBeNull());
  expect(screen.getByRole("button", { name: "Open the panel: shared" })).toBeTruthy();
  // A configuration selected while folded: the strip says it; the middle again: "shared" again.
  fireEvent.click(ring.getByRole("button", { name: /^A0 / }));
  expect(await screen.findByRole("button", { name: "Open the panel: A0 · 0.700" })).toBeTruthy();
  fireEvent.click(ring.getByRole("button", { name: SHARED }));
  expect(await screen.findByRole("button", { name: "Open the panel: shared" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Open the panel: shared" }));
  await waitFor(() => expect(sharedPanel()).toBeTruthy());
  expect(screen.queryByRole("button", { name: /^Open the panel/ })).toBeNull();
});

test("where sides are compared, the middle clicked puts what they share under the verdict, in the selected configuration's place", async () => {
  renderComparisons(comparisonsPath({ mission: [FIRST, SECOND], lens: "overview" }), () => sidesAnswer({
    sides: [sideOf(FIRST, FIRST, [0], 0), sideOf(SECOND, SECOND, [1], 1)], cells: [cellOf(1, FIRST, 0.73), cellOf(3, SECOND, 0.75)],
    against: [null, against("pair", { verdict: verdict(0.02, 1), apart: [1] })],
  }));
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));
  const reading = await screen.findByRole("region", { name: "The verdict of the sides" });
  await waitFor(() => expect(selectedPanel()).toBeTruthy());

  fireEvent.click(ring.getByRole("button", { name: SHARED }));
  await waitFor(() => expect(sharedPanel()).toBeTruthy());
  expect(selectedPanel()).toBeNull();
  expect(reading.isConnected).toBe(true);
  expect(reading.compareDocumentPosition(sharedPanel()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
