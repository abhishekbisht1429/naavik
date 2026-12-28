/** The row over the mission's tree: each column's heading, then what the scores are. Nothing in it is written over
 * anything else: the scores' heading starts past the last column's, and what may be added is a list beside the
 * zoom's buttons, not marks in the row. */

import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { json } from "../../../api/testing";
import { BEST_COLOUR } from "./overview";
import { MISSION_PATH, renderOverviewAt } from "./overviewPageTesting";
import { FIRST, overviewAnswer } from "./overviewTesting";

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

/** Every column there is to add, added, until there are more than fit across. */
async function widened(scroller: Element) {
  for (;;) {
    fireEvent.click(screen.getByRole("button", { name: "Add a column" }));
    const offered = (await screen.findAllByRole("menuitem")).find((item) => /^Split by .* too$/.test(item.getAttribute("aria-label") ?? item.textContent ?? ""));
    if (!offered || scroller.hasAttribute("data-wide")) { fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }); break; }
    fireEvent.click(offered);
    await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());
  }
  expect(scroller.hasAttribute("data-wide")).toBe(true);
}

test("the scores held at the right say a row's score and its short name alone, however many columns there are", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`);
  fireEvent.click(await screen.findByRole("radio", { name: "Tree" }));
  const drawing = await screen.findByRole("img", { name: "Configurations as a tree" });
  const scroller = drawing.closest(".tree-scroller")!;
  const said = () => {
    const rows = [...drawing.querySelectorAll("[data-scores-of]")];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const texts = [...row.querySelectorAll("text")].map((each) => each.textContent).filter((each) => each !== "★ best");
      expect(texts).toEqual([expect.stringMatching(/^(\d|no score|not run|…)/), expect.stringMatching(/^[AB]\d$/)]);
    }
  };
  expect(scroller.hasAttribute("data-wide")).toBe(false);
  said();
  await widened(scroller);
  said();
});

test("a leaf's mark is part of the tree, its branch ending in it, however many columns there are and wherever they are scrolled to", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`);
  fireEvent.click(await screen.findByRole("radio", { name: "Tree" }));
  const drawing = await screen.findByRole("img", { name: "Configurations as a tree" });
  const tree = within(drawing);
  const scroller = drawing.closest(".tree-scroller")!;
  const leaves = () => tree.getAllByRole("button", { name: /^[AB]\d / });
  const joined = () => {
    // Where each line of the tree ends: a branch at its node, a row that ended sooner at the last column.
    const ends = new Set([
      ...[...drawing.querySelectorAll("path")].flatMap((path) => /^M\S+ C\S+ \S+ (\S+)$/.exec(path.getAttribute("d") ?? "")?.[1] ?? []),
      ...[...drawing.querySelectorAll("line")].map((line) => `${line.getAttribute("x2")},${line.getAttribute("y2")}`),
    ]);
    expect(leaves().length).toBeGreaterThan(0);
    for (const leaf of leaves()) {
      const mark = leaf.querySelector("circle")!;
      expect(ends).toContain(`${mark.getAttribute("cx")},${mark.getAttribute("cy")}`);
      // Moved with the branches, never held apart from them.
      expect(leaf.closest("[data-hold-x]")).toBeNull();
    }
  };
  joined();
  await widened(scroller);
  joined();

  // More columns than fit: it is shown from its leaves' end, each mark just before its scores; no mark under them.
  const zoomed = drawing.querySelector(":scope > g")!;
  const across = () => Number(/^translate\((-?[\d.]+),/.exec(zoomed.getAttribute("transform")!)![1]);
  const mark = Number(leaves()[0]!.querySelector("circle")!.getAttribute("cx"));
  const track = Number(tree.getByLabelText(/^Scores: /).querySelector("text")!.getAttribute("x"));
  expect(across()).toBeLessThan(0);
  expect(mark + across()).toBeLessThan(track - 10);

  // Scrolled back to the root, the marks move with their branches.
  scroller.scrollLeft = 0;
  fireEvent.scroll(scroller);
  await waitFor(() => expect(across()).toBe(0));
  joined();

  // A leaf clicked selects its configuration.
  const leaf = leaves()[0]!;
  fireEvent.click(leaf);
  expect(within(screen.getByRole("region", { name: "The selected configuration" })).getByText(`${leaf.getAttribute("aria-label")!.slice(0, 2)} · selected`)).toBeTruthy();
});

/** The thick line of each branch drawn thick (its glow left out), by its colour. */
const thick = (drawing: Element) => [...drawing.querySelectorAll('path[stroke-width="2.8"]')].map((path) => path.getAttribute("stroke"));
/** The points across and down where the thick branches end. */
const thickEnds = (drawing: Element) => [...drawing.querySelectorAll('path[stroke-width="2.8"]')].map((path) => / (\S+)$/.exec(path.getAttribute("d")!)![1]);

test("a line selected among every experiment moves the tree's thick branch to its leaf", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`);
  fireEvent.click(await screen.findByRole("radio", { name: "Tree" }));
  const drawing = await screen.findByRole("img", { name: "Configurations as a tree" });
  const leaf = (name: string) => within(drawing).getByRole("button", { name: new RegExp(`^${name} `) });
  const centre = (name: string) => ["cx", "cy"].map((at) => leaf(name).querySelector("circle")!.getAttribute(at)).join(",");
  // The best is selected as the page opens: its branch, gold.
  expect(new Set(thick(drawing))).toEqual(new Set([BEST_COLOUR]));
  expect(thickEnds(drawing)).toContain(centre("B1"));

  fireEvent.click(screen.getByRole("radio", { name: "Every experiment" }));
  const lines = within(await screen.findByRole("img", { name: "Every experiment across the settings" }));
  for (const name of ["A0", "B0"]) {
    fireEvent.click(lines.getAllByLabelText(new RegExp(` of ${name}$`))[0]!);
    await screen.findByText(`${name} · selected`);
    expect(leaf(name).getAttribute("aria-pressed")).toBe("true");
    expect(new Set(thick(drawing))).toEqual(new Set(["#ffffff"]));
    expect(thickEnds(drawing)).toContain(centre(name));
    expect(thickEnds(drawing)).not.toContain(centre("B1"));
    // The best keeps its gold.
    expect(drawing.querySelectorAll(`path[stroke="${BEST_COLOUR}"]`).length).toBeGreaterThan(0);
  }
});

test("the headings pass under the buttons at the left of their row, never written over them", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`);
  fireEvent.click(await screen.findByRole("radio", { name: "Tree" }));
  const drawing = await screen.findByRole("img", { name: "Configurations as a tree" });
  const add = screen.getByRole("button", { name: "Add a column" });
  const ground = [...drawing.querySelectorAll("[data-held-ground]")].find((each) => each.getAttribute("x") === "0")!;
  // To past the last of them (22 wide), over every heading.
  const left = Number.parseFloat((add.closest("div[style*='position: absolute']") as HTMLElement).style.left);
  expect(Number(ground.getAttribute("width"))).toBeGreaterThanOrEqual(left + 22);
  for (const heading of drawing.querySelectorAll("[data-level]")) {
    expect(heading.compareDocumentPosition(ground) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // At rest, no heading is under them.
    expect(Number(heading.querySelector(".heading-box")!.getAttribute("x"))).toBeGreaterThanOrEqual(Number(ground.getAttribute("width")));
  }
});

/** The overview with `count` more configurations, each at an lr of its own: a tree longer than the page. */
function longAnswer(count: number) {
  const base = overviewAnswer();
  const like = base.configurations[1]!;
  const run = base.experiments.find((experiment) => experiment.configuration === 1)!;
  const more = Array.from({ length: count }, (_, at) => ({ index: base.configurations.length + at, experiment: `experiment:${FIRST}/probes/more/${String(at).padStart(3, "0")}` }));
  return overviewAnswer({
    configurations: [...base.configurations, ...more.map(({ index, experiment }) => ({ ...like, key: `train-${index}`, experiments: [experiment], rank: null }))],
    experiments: [...base.experiments, ...more.map(({ index, experiment }) => ({ ...run, experiment, name: experiment.split("/").slice(1).join("/"), configuration: index }))],
    facts: base.facts.map((fact, which) => ({ ...fact,
      values: [...fact.values, ...more.map((_, at) => ({ ...fact.values[1]!, value: which === 0 ? (at + 2) / 100 : fact.values[1]!.value }))] })),
  });
}

test("a configuration selected elsewhere on the page is scrolled to in a tree longer than the page; one in sight moves nothing", async () => {
  const high = vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  try {
    renderOverviewAt(`/missions/${MISSION_PATH}`, () => longAnswer(30));
    fireEvent.click(await screen.findByRole("radio", { name: "Tree" }));
    let drawing = await screen.findByRole("img", { name: "Configurations as a tree" });
    const down = () => Number(/,(-?[\d.]+)\)/.exec(drawing.querySelector(":scope > g")!.getAttribute("transform")!)![1]);
    const room = Number(drawing.getAttribute("height"));
    const pressed = () => within(drawing).getAllByRole("button", { pressed: true }).find((each) => /^[AB]\d+ /.test(each.getAttribute("aria-label")!))!;
    /** Where the selected leaf is down what is shown. */
    const at = () => Number(pressed().querySelector("circle")!.getAttribute("cy")) + down();
    // As it opens: from its top, whichever is the best.
    expect(room).toBeLessThan(34 * 30);
    expect(down()).toBe(0);

    fireEvent.click(screen.getByRole("radio", { name: "Every experiment" }));
    const lines = within(await screen.findByRole("img", { name: "Every experiment across the settings" }));
    const select = async (name: string) => {
      fireEvent.click(lines.getAllByLabelText(new RegExp(` of ${name}$`))[0]!);
      await screen.findByText(`${name} · selected`);
      expect(pressed().getAttribute("aria-label")).toMatch(new RegExp(`^${name} `));
      expect(at()).toBeGreaterThan(34);
      expect(at()).toBeLessThan(room);
    };
    const leaves = within(drawing).getAllByRole("button", { name: /^[AB]\d+ / }).map((each) => each.getAttribute("aria-label")!.split(" ")[0]!);
    const [first, last, beforeLast] = [leaves[0]!, leaves[leaves.length - 1]!, leaves[leaves.length - 2]!];
    await select(last);
    const there = down();
    expect(there).toBeLessThan(0);
    await select(beforeLast);
    expect(down()).toBe(there);
    await select(first);
    expect(down()).toBeGreaterThan(there);

    // Selected while the ring is shown: in sight once the tree is.
    fireEvent.click(screen.getByRole("radio", { name: "Graph" }));
    await screen.findByRole("img", { name: "Configurations on the mission ring" });
    fireEvent.click(lines.getAllByLabelText(new RegExp(` of ${last}$`))[0]!);
    await screen.findByText(`${last} · selected`);
    fireEvent.click(screen.getByRole("radio", { name: "Tree" }));
    drawing = await screen.findByRole("img", { name: "Configurations as a tree" });
    await waitFor(() => expect(at()).toBeLessThan(room));
    expect(down()).toBeLessThan(0);
  } finally {
    high.mockRestore();
  }
});
