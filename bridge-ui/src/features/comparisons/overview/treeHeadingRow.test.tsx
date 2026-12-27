/** The row over the mission's tree: each column's heading, then what the scores are. Nothing in it is written over
 * anything else: the scores' heading starts past the last column's, and what may be added is a list beside the
 * zoom's buttons, not marks in the row. */

import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { json } from "../../../api/testing";
import { MISSION_PATH, renderOverviewAt } from "./overviewPageTesting";
import { overviewAnswer } from "./overviewTesting";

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

test("a column's heading clicked offers its column: the runs compared by it alone, its place, and hiding it", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`);
  fireEvent.click(await screen.findByRole("radio", { name: "Tree" }));
  const tree = within(await screen.findByRole("img", { name: "Configurations as a tree" }));
  const levels = () => tree.getAllByRole("button", { name: /^Level / }).map((heading) => heading.getAttribute("aria-label")!.replace(/^Level ([^:]+).*$/, "$1"));
  const first = levels();
  expect(first.length).toBeGreaterThan(1);
  expect(first).toContain("lr");

  // Pressed and let go in place: a click.
  const lr = tree.getByRole("button", { name: /^Level lr/ });
  fireEvent.pointerDown(lr, { button: 0, clientX: 10 });
  fireEvent.pointerUp(lr, { button: 0, clientX: 10 });
  // A side per value of lr: the address of the comparison names them, each with its runs.
  const compare = await screen.findByRole("menuitem", { name: "Compare by lr" });
  const sides = JSON.parse(new URL(compare.getAttribute("href")!, "http://x").searchParams.get("sides")!) as { name: string; targets: string[] }[];
  expect(sides.length).toBeGreaterThan(1);
  for (const side of sides) {
    expect(side.name).toMatch(/^lr /);
    expect(side.targets.length).toBeGreaterThan(0);
  }
  expect(new Set(sides.flatMap((side) => side.targets)).size).toBe(sides.flatMap((side) => side.targets).length);   // a run is on one side

  // Its place among the columns.
  const at = first.indexOf("lr");
  fireEvent.click(screen.getByRole("menuitem", { name: at === 0 ? "Move right" : "Move left" }));
  await waitFor(() => expect(levels().indexOf("lr")).toBe(at === 0 ? 1 : at - 1));

  // By the keys too; hidden from the same list.
  fireEvent.keyDown(tree.getByRole("button", { name: /^Level lr/ }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Hide column" }));
  await waitFor(() => expect(tree.queryByRole("button", { name: /^Level lr/ })).toBeNull());
});

test("the launch and the run added as columns: a leaf is a run, named by its configuration and its run", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`);
  fireEvent.click(await screen.findByRole("radio", { name: "Tree" }));
  const tree = within(await screen.findByRole("img", { name: "Configurations as a tree" }));
  const leaves = () => tree.getAllByRole("button", { name: /^[AB]\d / });
  const configurations = leaves().length;

  for (const level of ["launch", "run"]) {
    fireEvent.click(screen.getByRole("button", { name: "Add a column" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: `Split by ${level} too` }));
    expect(await tree.findByRole("button", { name: new RegExp(`^Level ${level}`) })).toBeTruthy();
  }
  // More leaves than configurations, each a run: its configuration, then its run's name.
  await waitFor(() => expect(leaves().length).toBeGreaterThan(configurations));
  for (const leaf of leaves()) expect(leaf.getAttribute("aria-label")).toMatch(/^[AB]\d · \S+ /);
  // A click on a run selects its configuration.
  const one = leaves()[0]!;
  fireEvent.click(one);
  const name = one.getAttribute("aria-label")!.slice(0, 2);
  expect(within(screen.getByRole("region", { name: "The selected configuration" })).getByText(`${name} · selected`)).toBeTruthy();

  // Taken out again, a leaf is a configuration.
  fireEvent.click(tree.getByRole("button", { name: "Split no more by run" }));
  fireEvent.click(tree.getByRole("button", { name: "Split no more by launch" }));
  await waitFor(() => expect(leaves()).toHaveLength(configurations));
});

test("what the runs' records say is offered once the list of columns is opened: a run's environment as a column", async () => {
  const overview = overviewAnswer();
  const experiments = overview.experiments.map((experiment) => experiment.experiment);
  const asked: string[][] = [];
  // Every other run ran with another torch; they all ran the same python (so that is no column).
  const fact = (group: string, name: string, of: (at: number) => unknown) => {
    const values = experiments.map((_, at) => of(at));
    return { group, name, values, differs: new Set(values.map((value) => JSON.stringify(value))).size > 1, unit: null };
  };
  renderOverviewAt(`/missions/${MISSION_PATH}`, () => overview, (url) => {
    if (url.pathname !== "/api/v1/comparisons/records") return undefined;
    asked.push(url.searchParams.getAll("target"));
    return json({
      warnings: [], experiments, attempts: experiments.map(() => 1), not_here: [], problems: [],
      facts: [fact("environment", "torch", (at) => (at % 2 ? "2.5.0" : "2.4.1")), fact("environment", "python", () => "3.11.9"), fact("cost", "hours", (at) => at)],
    });
  });
  fireEvent.click(await screen.findByRole("radio", { name: "Tree" }));
  const tree = within(await screen.findByRole("img", { name: "Configurations as a tree" }));
  expect(asked).toEqual([]);                                             // not asked for until wanted
  const leaves = () => tree.getAllByRole("button", { name: /^[AB]\d / }).length;
  const configurations = leaves();

  fireEvent.click(screen.getByRole("button", { name: "Add a column" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Split by torch too" }));
  expect(asked[0]).toEqual(overview.launches.map((launch) => `launch:${launch.launch}`));     // of every launch here
  expect(screen.queryByRole("menuitem", { name: "Split by python too" })).toBeNull();        // the same for all: no column
  expect(screen.queryByRole("menuitem", { name: "Split by hours too" })).toBeNull();         // what a run cost: no column
  expect(await tree.findByRole("button", { name: /^Level torch/ })).toBeTruthy();
  // Each configuration's runs are apart by their torch: more leaves than configurations.
  await waitFor(() => expect(leaves()).toBeGreaterThan(configurations));
});

test("the scores held at the right say a row's score and its short name alone; more columns than fit, the leaves are held with them", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`);
  fireEvent.click(await screen.findByRole("radio", { name: "Tree" }));
  const drawing = await screen.findByRole("img", { name: "Configurations as a tree" });
  const tree = within(drawing);
  const leaves = () => tree.getAllByRole("button", { name: /^[AB]\d / });
  const scroller = drawing.closest(".tree-scroller")!;

  // The columns fit: each leaf is in the tree, at its column; its scores beside it say its score and short name.
  expect(scroller.hasAttribute("data-wide")).toBe(false);
  expect(leaves().every((leaf) => leaf.closest("[data-held-scores]") === null)).toBe(true);
  expect(drawing.querySelector("[data-held-leaf]")).toBeNull();
  for (const row of drawing.querySelectorAll("[data-scores-of]")) {
    const said = [...row.querySelectorAll("text")].map((each) => each.textContent).filter((each) => each !== "★ best");
    expect(said).toEqual([expect.stringMatching(/^(\d|no score|not run|…)/), expect.stringMatching(/^[AB]\d$/)]);
  }

  // Every column there is to add, added: more than fit across, so they scroll sideways under the scores.
  for (;;) {
    fireEvent.click(screen.getByRole("button", { name: "Add a column" }));
    const offered = (await screen.findAllByRole("menuitem")).find((item) => /^Split by .* too$/.test(item.getAttribute("aria-label") ?? item.textContent ?? ""));
    if (!offered || scroller.hasAttribute("data-wide")) { fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }); break; }
    fireEvent.click(offered);
    await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());
  }
  expect(scroller.hasAttribute("data-wide")).toBe(true);
  // Each leaf is then held with its scores (its mark before its track: never half under them), and is the button.
  const held = leaves();
  expect(held.length).toBeGreaterThan(0);
  for (const leaf of held) {
    expect(leaf.closest("[data-held-scores]")).not.toBeNull();
    expect(leaf.querySelector("[data-held-leaf] circle")).not.toBeNull();
    expect(leaf.hasAttribute("data-hold-x")).toBe(true);
  }
  // The leaves' column keeps its one heading, held over them (not moving with the columns).
  const last = tree.getAllByRole("button", { name: /^Level / }).at(-1)!;
  expect(last.parentElement!.hasAttribute("data-pin-x")).toBe(false);
  expect(last.parentElement!.getAttribute("transform")).toMatch(/^translate\(-/);
  // A held leaf clicked selects its configuration.
  fireEvent.click(held[0]!);
  expect(within(screen.getByRole("region", { name: "The selected configuration" })).getByText(`${held[0]!.getAttribute("aria-label")!.slice(0, 2)} · selected`)).toBeTruthy();
});

test("a leaf held with the scores is still on its branch: the branch is drawn on to it from where the columns pass under", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`);
  fireEvent.click(await screen.findByRole("radio", { name: "Tree" }));
  const drawing = await screen.findByRole("img", { name: "Configurations as a tree" });
  const scroller = drawing.closest(".tree-scroller")!;
  const branches = () => [...drawing.querySelectorAll("path")].map((path) => path.getAttribute("d") ?? "").filter((d) => /^M[\d.-]+,[\d.-]+ C/.test(d));
  // The columns fit: a leaf is at its column, its branch bending all the way to it; nothing is drawn on to it.
  expect(drawing.querySelector("[data-held-branch]")).toBeNull();
  expect(branches().some((d) => / H/.test(d))).toBe(false);

  for (;;) {
    fireEvent.click(screen.getByRole("button", { name: "Add a column" }));
    const offered = (await screen.findAllByRole("menuitem")).find((item) => /^Split by .* too$/.test(item.getAttribute("aria-label") ?? item.textContent ?? ""));
    if (!offered || scroller.hasAttribute("data-wide")) { fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }); break; }
    fireEvent.click(offered);
    await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());
  }
  expect(scroller.hasAttribute("data-wide")).toBe(true);
  // Each held leaf has its branch drawn to its mark's middle, along its row, from the start of the scores' ground.
  const held = [...drawing.querySelectorAll("[data-held-leaf]")];
  expect(held.length).toBeGreaterThan(0);
  const starts = new Set<string>();
  for (const leaf of held) {
    const line = leaf.querySelector("[data-held-branch] line:last-of-type")!;
    const mark = [...leaf.querySelectorAll(":scope > circle")].at(0)!;
    expect([line.getAttribute("y1"), line.getAttribute("y2")]).toEqual(["0", "0"]);
    expect(line.getAttribute("x2")).toBe(mark.getAttribute("cx"));
    expect(Number(line.getAttribute("x1"))).toBeLessThan(Number(line.getAttribute("x2")));
    starts.add(line.getAttribute("x1")!);
  }
  expect(starts.size).toBe(1);
  // In the tree, a branch to a leaf of the last column is at its row soon after its parent, and straight from there.
  expect(branches().some((d) => / H/.test(d))).toBe(true);
});
