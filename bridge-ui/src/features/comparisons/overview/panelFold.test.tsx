import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { MISSION_PATH, renderOverviewAt } from "./overviewPageTesting";

afterEach(() => { cleanup(); window.localStorage.clear(); });

const panel = () => screen.queryByRole("region", { name: "The selected configuration" });
const middle = () => screen.getByRole("region", { name: "Configurations" }).parentElement!;

test("the selected panel folds to a strip at the ring's side that names the selection, opens again, and is remembered folded", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`);

  // Open at first: the panel beside the ring, no strip.
  const selected = within(await screen.findByRole("region", { name: "The selected configuration" }));
  expect(selected.getByLabelText("Its score").textContent).toBe("0.750");
  expect(screen.queryByRole("button", { name: /^Open the panel/ })).toBeNull();
  expect(middle().hasAttribute("data-folded")).toBe(false);

  // Folded from its header: the panel is gone, the ring has the room, and the strip says what is selected.
  fireEvent.click(selected.getByRole("button", { name: "Fold this panel" }));
  await waitFor(() => expect(panel()).toBeNull());
  expect(middle().hasAttribute("data-folded")).toBe(true);
  expect(middle().children).toHaveLength(2);                                               // the ring and the strip: no handle between them
  expect(screen.getByRole("button", { name: "Open the panel: B1 · 0.750" })).toBeTruthy();

  // Another dot selected while folded: the strip says it, the panel stays folded.
  const ring = within(screen.getByRole("img", { name: "Configurations on the mission ring" }));
  fireEvent.click(ring.getByRole("button", { name: /^A0 / }));
  expect(await screen.findByRole("button", { name: "Open the panel: A0 · 0.700" })).toBeTruthy();
  expect(panel()).toBeNull();

  // Shown again later (the page left and come back to): still folded.
  cleanup();
  renderOverviewAt(`/missions/${MISSION_PATH}`);
  const strip = await screen.findByRole("button", { name: /^Open the panel: / });
  expect(panel()).toBeNull();

  // The strip clicked opens the panel again.
  fireEvent.click(strip);
  expect(await screen.findByRole("region", { name: "The selected configuration" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Open the panel/ })).toBeNull();
  expect(middle().hasAttribute("data-folded")).toBe(false);
});
