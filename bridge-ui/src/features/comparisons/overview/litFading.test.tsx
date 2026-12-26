import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { fadedBy } from "./overview";
import { overviewLink } from "./overviewAddress";
import { MISSION_PATH, renderOverviewAt } from "./overviewPageTesting";
import { FIRST, SECOND } from "./overviewTesting";

afterEach(cleanup);

test("while some configurations are lit the others are faint, but never the selected one nor the best; none is faint when none is lit", () => {
  const lit = new Set([0, 1]);
  const faint = (fades: (index: number) => boolean) => [0, 1, 2, 3, 4].filter(fades);
  expect(faint(fadedBy(lit, null, null))).toEqual([2, 3, 4]);
  expect(faint(fadedBy(lit, 2, null))).toEqual([3, 4]);
  expect(faint(fadedBy(lit, 2, 4))).toEqual([3]);
  expect(faint(fadedBy(lit, 0, 1))).toEqual([2, 3, 4]);
  expect(faint(fadedBy(lit, null, undefined))).toEqual([2, 3, 4]);
  expect(faint(fadedBy(null, 2, 4))).toEqual([]);
  expect(faint(fadedBy(new Set(), 2, 4))).toEqual([0, 1, 3]);
});

/** The mission's page with `launch` lit (as its address says a launch pinned). */
function renderLit(launch: string) {
  const link = overviewLink(MISSION_PATH, { launch });
  const query = Object.entries(link.search).map(([key, value]) => `${key}=${encodeURIComponent(typeof value === "string" ? value : JSON.stringify(value))}`).join("&");
  return renderOverviewAt(`/missions/${MISSION_PATH}?${query}`);
}

const ring = async () => within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));
const tree = async () => within(await screen.findByRole("img", { name: "Configurations as a tree" }));
const strength = (drawing: ReturnType<typeof within>, names: readonly string[]) =>
  names.map((name) => drawing.getByRole("button", { name: new RegExp(`^${name} `) }).getAttribute("opacity"));
/** How strongly a link of the ring is drawn: its line's opacity. */
const linkStrength = (drawing: ReturnType<typeof within>, name: string) =>
  drawing.getByLabelText(`Link ${name}`).querySelector("path[stroke-opacity]:not([stroke='transparent'])")!.getAttribute("stroke-opacity");

test("with a launch lit, the best outside it is not faded, on the ring and in the tree; another configuration outside it is", async () => {
  // The first launch ran A0 and A1; B1, of the second, is the best (and the one selected at first).
  renderLit(FIRST);
  const drawn = await ring();
  await waitFor(() => expect(screen.getByText(/launch #1 lit/)).toBeTruthy());
  expect(strength(drawn, ["A0", "A1", "B0", "B1"])).toEqual(["1", "1", "0.18", "1"]);

  // Another selected: the best is still at full strength, with its name and its star.
  fireEvent.click(drawn.getByRole("button", { name: /^A0 / }));
  await waitFor(() => expect(drawn.getByRole("button", { name: /^A0 / }).getAttribute("aria-pressed")).toBe("true"));
  expect(strength(drawn, ["A0", "A1", "B0", "B1"])).toEqual(["1", "1", "0.18", "1"]);
  expect(within(drawn.getByRole("button", { name: /^B1 / })).getByText("★ best")).toBeTruthy();
  // A link is as its fainter end: the best's to A1 (lit) at full strength, the path's from B0 (faded) faint.
  expect(Number(linkStrength(drawn, "A1 – B1"))).toBeGreaterThan(0.3);
  expect(linkStrength(drawn, "B0 – B1")).toBe("0.08");

  fireEvent.click(screen.getByRole("radio", { name: "Tree" }));
  const leaves = await tree();
  expect(strength(leaves, ["A0", "A1", "B0", "B1"])).toEqual(["1", "1", "0.25", "1"]);
});

test("with a launch lit, a configuration outside it that is selected is not faded, on the ring and in the tree; another outside it is", async () => {
  // The second launch ran B0 and B1 (the best): A0 and A1 are outside it.
  renderLit(SECOND);
  const drawn = await ring();
  await waitFor(() => expect(screen.getByText(/launch #2 lit/)).toBeTruthy());
  expect(strength(drawn, ["A0", "A1", "B0", "B1"])).toEqual(["0.18", "0.18", "1", "1"]);

  fireEvent.click(drawn.getByRole("button", { name: /^A0 / }));
  await waitFor(() => expect(drawn.getByRole("button", { name: /^A0 / }).getAttribute("aria-pressed")).toBe("true"));
  expect(strength(drawn, ["A0", "A1", "B0", "B1"])).toEqual(["1", "0.18", "1", "1"]);
  // Its link to B0 (lit) is at full strength; its link to A1 (faded) is faint.
  expect(Number(linkStrength(drawn, "A0 – B0"))).toBeGreaterThan(0.3);
  expect(linkStrength(drawn, "A0 – A1")).toBe("0.08");

  fireEvent.click(screen.getByRole("radio", { name: "Tree" }));
  const leaves = await tree();
  expect(strength(leaves, ["A0", "A1", "B0", "B1"])).toEqual(["1", "0.25", "1", "1"]);
});
