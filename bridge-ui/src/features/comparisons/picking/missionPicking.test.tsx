/** Picking a mission's configurations for comparison on its overview: Compare turns picking on, a leaf or a dot
 * clicked is picked into the tray, two or more open the Comparisons page as sides. */

import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { forgetRemembered } from "../../../ui/kept";
import { MISSION_PATH, renderOverviewAt } from "../overview/overviewPageTesting";
import { FIRST, overviewAnswer, SECOND } from "../overview/overviewTesting";
import { NOT_RUN } from "./configurations";

afterEach(() => { cleanup(); forgetRemembered(); });

const experiments = (launch: string, name: string) => [`experiment:${launch}/${name}/000`, `experiment:${launch}/${name}/001`];
const A1 = { name: "A1", targets: experiments(FIRST, "probes/lr") };
const B1 = { name: "B1", targets: experiments(SECOND, "probes/attn-lr") };

/** The mission's page as the tree (a reader who chose no view: the helper opens it as one who chose the Graph). */
async function openTree(overview = () => overviewAnswer()) {
  const rendered = renderOverviewAt(`/missions/${MISSION_PATH}`, overview);
  forgetRemembered();
  return { ...rendered, tree: within(await screen.findByRole("img", { name: "Configurations as a tree" })) };
}

async function openRing(overview = () => overviewAnswer()) {
  const rendered = renderOverviewAt(`/missions/${MISSION_PATH}`, overview);
  return { ...rendered, ring: within(await screen.findByRole("img", { name: "Configurations on the mission ring" })) };
}

const tray = () => within(screen.getByRole("region", { name: "Picked to compare" }));
const picked = () => tray().queryAllByRole("listitem").map((item) => item.getAttribute("aria-label"));
const pressed = (among: ReturnType<typeof within>, name: RegExp) => among.getByRole("button", { name }).getAttribute("aria-pressed");

/** The overview with a configuration more that no experiment ran (A2). */
function withNeverRun() {
  const base = overviewAnswer();
  return overviewAnswer({
    configurations: [...base.configurations, { ...base.configurations[1]!, experiments: [], launches: [], score: null, rank: null, key: "train-4" }],
    facts: base.facts.map((fact) => ({ ...fact, values: [...fact.values, fact.values[1]!] })),
    training_scores: [...base.training_scores, null],
    training_ranks: [...base.training_ranks, null],
  });
}

test("Compare turns picking on: a leaf clicked is picked into the tray in place of being selected, and two open the Comparisons page as sides", async () => {
  const { tree, router } = await openTree();
  // Not picking: no tray, and the best is the one selected.
  expect(screen.queryByRole("region", { name: "Picked to compare" })).toBeNull();
  expect(pressed(tree, /^B1 /)).toBe("true");

  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  expect(screen.getByRole("button", { name: "Compare" }).getAttribute("aria-pressed")).toBe("true");
  expect(tray().getByText("click a configuration to pick it")).toBeTruthy();
  // While picking, a leaf says whether it is picked.
  expect(pressed(tree, /^B1 /)).toBe("false");

  fireEvent.click(tree.getByRole("button", { name: /^A1 / }));
  expect(picked()).toEqual(["Picked A1"]);
  expect(pressed(tree, /^A1 .*picked$/)).toBe("true");
  expect(within(tree.getByRole("button", { name: /^A1 / })).getByLabelText("Picked to compare")).toBeTruthy();
  // One alone is not compared, and the tray says why.
  const alone = tray().getByRole("button", { name: "Compare 1" });
  expect(alone.hasAttribute("disabled")).toBe(true);
  expect(alone.getAttribute("title")).toMatch(/two or more/);

  fireEvent.click(tree.getByRole("button", { name: /^B1 / }));
  expect(picked()).toEqual(["Picked A1", "Picked B1"]);
  // The first picked is the baseline.
  expect(within(tray().getByRole("listitem", { name: "Picked A1" })).getByText("baseline")).toBeTruthy();
  expect(within(tray().getByRole("listitem", { name: "Picked B1" })).queryByText("baseline")).toBeNull();

  const compare = tray().getByRole("link", { name: "Compare 2" });
  const address = new URL(compare.getAttribute("href")!, "http://control.room");
  expect(address.pathname).toBe("/comparisons");
  expect(JSON.parse(address.searchParams.get("sides")!)).toEqual([A1, B1]);
  fireEvent.click(compare);
  await waitFor(() => expect(router.state.location.pathname).toBe("/comparisons"));
  expect(router.state.location.search).toMatchObject({ sides: [A1, B1], baseline: "A1", lens: "overview" });
});

test("a pick clicked again or removed in the tray is taken out; Clear empties it; leaving picking, a click selects again and the picks stay", async () => {
  const { tree } = await openTree();
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  for (const name of [/^A0 /, /^A1 /, /^B0 /]) fireEvent.click(tree.getByRole("button", { name }));
  expect(picked()).toEqual(["Picked A0", "Picked A1", "Picked B0"]);

  fireEvent.click(tree.getByRole("button", { name: /^A1 / }));
  expect(picked()).toEqual(["Picked A0", "Picked B0"]);
  fireEvent.click(tray().getByRole("button", { name: "Remove A0" }));
  expect(picked()).toEqual(["Picked B0"]);
  expect(within(tray().getByRole("listitem", { name: "Picked B0" })).getByText("baseline")).toBeTruthy();

  // Done: the tray stays with what is picked, the leaf picked keeps its mark, and a click selects as ever.
  fireEvent.click(tray().getByRole("button", { name: "Done" }));
  expect(screen.getByRole("button", { name: "Compare" }).getAttribute("aria-pressed")).toBe("false");
  expect(picked()).toEqual(["Picked B0"]);
  expect(tray().queryByRole("button", { name: "Done" })).toBeNull();
  expect(within(tree.getByRole("button", { name: /^B0 / })).getByLabelText("Picked to compare")).toBeTruthy();
  fireEvent.click(tree.getByRole("button", { name: /^A0 / }));
  expect(pressed(tree, /^A0 /)).toBe("true");
  expect(picked()).toEqual(["Picked B0"]);
  expect(within(screen.getByRole("region", { name: "The selected configuration" })).getAllByText(/A0/).length).toBeGreaterThan(0);

  fireEvent.click(tray().getByRole("button", { name: "Clear" }));
  expect(screen.queryByRole("region", { name: "Picked to compare" })).toBeNull();
  expect(within(tree.getByRole("button", { name: /^B0 / })).queryByLabelText("Picked to compare")).toBeNull();
});

test("a configuration nobody ran cannot be picked, and says why by the pointer", async () => {
  const { tree } = await openTree(withNeverRun);
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  const never = tree.getByRole("button", { name: /^A2 / });
  expect(never.getAttribute("aria-disabled")).toBe("true");
  expect(never.querySelector("title")!.textContent).toContain(NOT_RUN);
  fireEvent.click(never);
  expect(picked()).toEqual([]);
  // One that ran says what a click does.
  expect(tree.getByRole("button", { name: /^A1 / }).querySelector("title")!.textContent).toContain("click: pick it to compare");
});

test("the ring picks as the tree does: a dot clicked is picked, marked, and what is picked is the same in both views", async () => {
  const { ring } = await openRing(withNeverRun);
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  fireEvent.click(ring.getByRole("button", { name: /^A1 / }));
  fireEvent.click(ring.getByRole("button", { name: /^B1 / }));
  expect(picked()).toEqual(["Picked A1", "Picked B1"]);
  expect(pressed(ring, /^A1 /)).toBe("true");
  expect(pressed(ring, /^A0 /)).toBe("false");
  expect(within(ring.getByRole("button", { name: /^B1 / })).getByLabelText("Picked to compare")).toBeTruthy();
  expect(JSON.parse(new URL(tray().getByRole("link", { name: "Compare 2" }).getAttribute("href")!, "http://control.room").searchParams.get("sides")!))
    .toEqual([A1, B1]);

  // One nobody ran: not picked, and its tip says why.
  const never = ring.getByRole("button", { name: /^A2 / });
  fireEvent.click(never);
  expect(picked()).toEqual(["Picked A1", "Picked B1"]);
  fireEvent.mouseEnter(never);
  fireEvent.mouseMove(never);
  expect((await screen.findByRole("tooltip")).textContent).toContain(NOT_RUN);

  // The tree shows the same picks.
  fireEvent.click(screen.getByRole("radio", { name: "Tree" }));
  const tree = within(await screen.findByRole("img", { name: "Configurations as a tree" }));
  expect(pressed(tree, /^A1 /)).toBe("true");
  expect(pressed(tree, /^B0 /)).toBe("false");
});

test("the selected panel's own \"Compare with…\" is as it was, and takes the click back from picking", async () => {
  const { ring } = await openRing();
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  fireEvent.click(screen.getByRole("button", { name: "Compare with…" }));
  expect(screen.getByRole("button", { name: "Compare" }).getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(ring.getByRole("button", { name: /^A0 / }));
  expect(await screen.findByRole("region", { name: "B1 compared with A0" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Picked to compare" })).toBeNull();
});
