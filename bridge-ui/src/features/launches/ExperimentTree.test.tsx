import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useMemo, useState } from "react";
import { afterEach, expect, test } from "vitest";

import type { Listed } from "./checkpointSelection";
import { ExperimentTree } from "./ExperimentTree";
import { runsOfListing, type TreeNode } from "./experimentTree";
import { type RunProgress, treeProgressOf } from "./runProgress";
import { withSettings } from "./listedForTests";

afterEach(cleanup);

const LR = { component: "optimizer", path: ["optimizer", "kwargs", "lr"] };
const SEED = { path: ["session_config", "rng_seed"] };

/** lr (`lrs`) x seed (`seeds`), each with a checkpoint every 100 iterations up to `per`. */
function sweep(lrs: number[], seeds: number, per: number): Listed {
  return {
    warnings: [], mission: "train-1", where: "here",
    experiments: lrs.flatMap((lr, l) => Array.from({ length: seeds }, (_, s) => {
      const name = `cpu/sweep/${String(l * seeds + s).padStart(3, "0")}`;
      return withSettings({
        experiment: name, variant: [{ address: LR, value: lr }, { address: SEED, value: s + 1 }],
        checkpoints: Array.from({ length: per }, (_, k) => ({ path: `/p/${name}/${k}`, iteration: (k + 1) * 100, total_iterations: per * 100, created_at: null })),
      });
    })),
  };
}

function Picking({ listed, onBranch }: { listed: Listed; onBranch?: (node: TreeNode | null) => void }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [branch, setBranch] = useState<string | null>(null);
  const runs = useMemo(() => runsOfListing(listed), [listed]);
  return (
    <>
      <span aria-label="Picked">{[...picked].sort().join(" ")}</span>
      <ExperimentTree runs={runs} selecting={{ selected: picked, onSelected: setPicked }} branch={branch}
        onBranch={(node) => { setBranch(node?.id ?? null); onBranch?.(node); }} />
    </>
  );
}

const show = (element: React.ReactElement) => render(<MantineProvider>{element}</MantineProvider>);
const item = (name: string | RegExp) => screen.getByRole("treeitem", { name });
const picked = () => screen.getByLabelText("Picked").textContent;

test("the runs open as a tree: a branch per value, its runs and their checkpoints when opened", () => {
  show(<Picking listed={sweep([0.1, 0.01], 2, 3)} />);
  expect(screen.getByRole("tree", { name: "The runs of train-1" })).toBeTruthy();
  expect(item("seed 2 (cpu/sweep/003)")).toBeTruthy();                                      // a few runs: open whole
  fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
  expect(item("train-1, 4 runs").getAttribute("aria-expanded")).toBe("true");
  expect(item("lr 0.01, 2 runs").getAttribute("aria-expanded")).toBe("false");          // values in order, collapsed
  expect(screen.queryByRole("checkbox", { name: /^Select / })).toBeNull();
  fireEvent.click(item("lr 0.1, 2 runs"));
  expect(item("seed 1 (cpu/sweep/000)")).toBeTruthy();
  expect(screen.getAllByRole("checkbox", { name: /^Select cpu\/sweep\/00[01] at / })).toHaveLength(6);
  fireEvent.click(screen.getByRole("checkbox", { name: "Select cpu/sweep/001 at 200" }));
  expect(picked()).toBe("200@cpu/sweep/001");
  expect(screen.getByRole("checkbox", { name: "Select cpu/sweep/001 at 200" }).getAttribute("aria-checked")).toBe("true");
  expect(item("lr 0.1, 2 runs, 1 selected")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
  expect(screen.getAllByRole("checkbox", { name: /^Select / })).toHaveLength(12);
  fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
  expect(screen.queryByRole("checkbox", { name: /^Select / })).toBeNull();
});

test("a branch clicked is selected for the page's picking; the keyboard moves through the tree and picks", () => {
  let selected: TreeNode | null = null;
  show(<Picking listed={sweep([0.1, 0.01], 2, 3)} onBranch={(node) => { selected = node; }} />);
  fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
  fireEvent.click(item("lr 0.01, 2 runs"));
  expect(selected!.runs).toEqual(["cpu/sweep/002", "cpu/sweep/003"]);
  expect(item("lr 0.01, 2 runs").getAttribute("aria-selected")).toBe("true");

  const top = item("train-1, 4 runs");
  top.focus();
  fireEvent.keyDown(top, { key: "ArrowDown" });
  expect(document.activeElement).toBe(item("lr 0.01, 2 runs"));
  fireEvent.keyDown(document.activeElement!, { key: "Enter" });                            // closes the branch opened
  expect(item("lr 0.01, 2 runs").getAttribute("aria-expanded")).toBe("false");
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });                       // opens it
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });                       // into its first run
  expect(document.activeElement).toBe(item("seed 1 (cpu/sweep/002)"));
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });                       // its first checkpoint
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
  expect(document.activeElement).toBe(screen.getByRole("checkbox", { name: "Select cpu/sweep/002 at 200" }));
  fireEvent.keyDown(document.activeElement!, { key: " " });
  expect(picked()).toBe("200@cpu/sweep/002");
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });                        // up to its branch
  fireEvent.keyDown(document.activeElement!, { key: " " });                                // selected already: unselects
  expect(selected).toBeNull();
  fireEvent.keyDown(document.activeElement!, { key: " " });
  expect(selected!.label).toBe("0.01");
});

test("dragging across the checkpoints of runs picks that part of their training; with Alt it unpicks", async () => {
  show(<Picking listed={sweep([0.1, 0.01], 2, 4)} />);
  fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
  const x = (name: string) => Number(screen.getByRole("checkbox", { name }).querySelector("circle:last-child")!.getAttribute("cx"));
  const surface = screen.getByRole("tree").closest("svg")!;
  const row = (name: string) => {
    const dot = screen.getByRole("checkbox", { name }).querySelector("circle:last-child")!;
    return Number(dot.getAttribute("cy"));
  };
  const drag = (from: [number, number], to: [number, number], altKey = false) => {
    fireEvent.pointerDown(surface, { button: 0, clientX: from[0], clientY: from[1], altKey, pointerId: 1 });
    fireEvent.pointerMove(surface, { clientX: to[0], clientY: to[1], pointerId: 1 });
    fireEvent.pointerUp(surface, { clientX: to[0], clientY: to[1], pointerId: 1 });
  };
  const left = (x("Select cpu/sweep/000 at 100") + x("Select cpu/sweep/000 at 200")) / 2;
  const right = (x("Select cpu/sweep/000 at 300") + x("Select cpu/sweep/000 at 400")) / 2;
  drag([left, row("Select cpu/sweep/000 at 100")], [right, row("Select cpu/sweep/001 at 100")]);   // two runs, 200..300
  expect(picked()).toBe("200@cpu/sweep/000 200@cpu/sweep/001 300@cpu/sweep/000 300@cpu/sweep/001");
  drag([right, row("Select cpu/sweep/001 at 100")], [(left + right) / 2, row("Select cpu/sweep/001 at 100")], true);
  expect(picked()).toBe("200@cpu/sweep/000 200@cpu/sweep/001 300@cpu/sweep/000");

  // Pressed on a dot (on a crowded row every press is): a drag still, and the click after it picks nothing more.
  const dot = screen.getByRole("checkbox", { name: "Select cpu/sweep/002 at 100" });
  fireEvent.pointerDown(dot, { button: 0, clientX: x("Select cpu/sweep/002 at 100"), clientY: row("Select cpu/sweep/002 at 100"), pointerId: 2 });
  fireEvent.pointerMove(surface, { clientX: x("Select cpu/sweep/002 at 200"), clientY: row("Select cpu/sweep/002 at 100"), pointerId: 2 });
  fireEvent.pointerUp(surface, { clientX: x("Select cpu/sweep/002 at 200"), clientY: row("Select cpu/sweep/002 at 100"), pointerId: 2 });
  fireEvent.click(screen.getByRole("checkbox", { name: "Select cpu/sweep/002 at 200" }));     // the release's click, on the dot it ended on
  expect(picked()).toBe("100@cpu/sweep/002 200@cpu/sweep/000 200@cpu/sweep/001 200@cpu/sweep/002 300@cpu/sweep/000");
  await new Promise((resolve) => setTimeout(resolve, 0));
  fireEvent.pointerDown(dot, { button: 0, clientX: x("Select cpu/sweep/002 at 100"), clientY: row("Select cpu/sweep/002 at 100"), pointerId: 3 });
  fireEvent.pointerUp(dot, { clientX: x("Select cpu/sweep/002 at 100"), clientY: row("Select cpu/sweep/002 at 100"), pointerId: 3 });
  fireEvent.click(dot);                                                                         // pressed and let go: a click
  expect(picked()).toBe("200@cpu/sweep/000 200@cpu/sweep/001 200@cpu/sweep/002 300@cpu/sweep/000");
});

test("shown only: the checkpoints say where they are, analysed ones since removed among them, the opened analysis's lit", () => {
  const listed = sweep([0.1], 1, 3);
  show(<ExperimentTree runs={runsOfListing(listed)} lit={new Set(["200@cpu/sweep/000"])}
    analysed={new Map([["200@cpu/sweep/000", ["a.yaml"]], ["250@cpu/sweep/000", ["b.yaml"]]])} />);
  expect(screen.queryByRole("checkbox")).toBeNull();
  const dots = within(screen.getByRole("group", { name: "Checkpoints of cpu/sweep/000" }));
  expect(dots.getAllByRole("img").map((dot) => dot.getAttribute("aria-label"))).toEqual([
    "cpu/sweep/000 at 250, analysed, since removed", "cpu/sweep/000 at 100", "cpu/sweep/000 at 200", "cpu/sweep/000 at 300",
  ]);
  expect(dots.getByRole("img", { name: "cpu/sweep/000 at 200" }).getAttribute("data-lit")).toBe("true");
});

test("each level's heading has room before the next one's, also for a long name over short values", () => {
  const LAYERS = { component: "model", path: ["model", "kwargs", "num_layers"] };
  const listed = sweep([0.1, 0.01], 1, 2);
  listed.experiments = listed.experiments.flatMap((item, index) => [2, 3].map((layers) => withSettings({
    ...item, experiment: `cpu/sweep/${index}${layers}`, variant: [{ address: LAYERS, value: layers }, ...item.variant.slice(0, 1)],
  })));
  show(<ExperimentTree runs={runsOfListing(listed)} />);
  const heading = (name: string) => [...document.querySelectorAll("svg text")].find((text) => text.firstChild?.textContent === name)!;
  const [layers, lr] = [heading("num_layers"), heading("lr")];
  const at = (element: Element) => Number(element.getAttribute("x"));
  // A heading at 11 px takes at least 6 px a character; the next starts past it, with room between.
  expect(at(lr) - at(layers)).toBeGreaterThan("num_layers".length * 6 + 8);
});

test("a level's column is made narrower or wider by its heading's handle, its values cut to fit; double-click: as wide as they are", () => {
  show(<ExperimentTree runs={runsOfListing(sweep([0.000125, 0.0005], 1, 2))} />);
  const handle = screen.getByRole("separator", { name: "Width of the lr column" });
  const natural = Number(handle.getAttribute("aria-valuenow"));
  const labels = () => screen.getAllByRole("treeitem").map((node) => node.textContent).filter((text) => text?.includes("0.000"));
  expect(labels().some((text) => text?.includes("0.000125"))).toBe(true);
  for (let step = 0; step < 4; step++) fireEvent.keyDown(handle, { key: "ArrowLeft", shiftKey: true });
  expect(Number(handle.getAttribute("aria-valuenow"))).toBe(24);                                       // as narrow as it goes
  expect(labels().every((text) => text?.includes("…"))).toBe(true);
  fireEvent.keyDown(handle, { key: "ArrowRight" });
  expect(Number(handle.getAttribute("aria-valuenow"))).toBe(40);
  fireEvent.doubleClick(handle);
  expect(Number(handle.getAttribute("aria-valuenow"))).toBe(natural);
  expect(labels().some((text) => text?.includes("0.000125"))).toBe(true);
});

test("the tree is made narrower against the checkpoints by the handle between them, its columns alike; double-click: as wide as it is", () => {
  show(<ExperimentTree runs={runsOfListing(sweep([0.000125, 0.0005], 1, 2))} />);
  const handle = screen.getByRole("separator", { name: "Width of the tree against the checkpoints" });
  const column = screen.getByRole("separator", { name: "Width of the lr column" });
  const [span, width] = [Number(handle.getAttribute("aria-valuenow")), Number(column.getAttribute("aria-valuenow"))];
  const labels = () => screen.getAllByRole("treeitem").map((node) => node.textContent).filter((text) => text?.includes("0.000"));
  for (let step = 0; step < 3; step++) fireEvent.keyDown(handle, { key: "ArrowLeft" });
  expect(Number(handle.getAttribute("aria-valuenow"))).toBe(span - 48);
  expect(Number(column.getAttribute("aria-valuenow"))).toBeLessThan(width);
  expect(labels().every((text) => text?.includes("…"))).toBe(true);
  fireEvent.doubleClick(handle);
  expect([handle, column].map((each) => Number(each.getAttribute("aria-valuenow")))).toEqual([span, width]);
  expect(labels().some((text) => text?.includes("0.000125"))).toBe(true);                               // whole again
});

test("a level's heading moved (Alt and an arrow, or dragged) splits the runs by it earlier or later; Default order goes back", () => {
  show(<ExperimentTree runs={runsOfListing(sweep([0.1, 0.01], 2, 2))} />);
  const heading = (name: string) => screen.getByRole("button", { name: new RegExp(`^Level ${name}:`) });
  const firstLevel = () => screen.getAllByRole("treeitem").filter((node) => node.getAttribute("aria-level") === "2").map((node) => node.getAttribute("aria-label"));
  expect(firstLevel()).toEqual(["lr 0.01, 2 runs", "lr 0.1, 2 runs"]);
  expect(screen.queryByRole("button", { name: "Default order" })).toBeNull();
  fireEvent.keyDown(heading("seed"), { key: "ArrowLeft", altKey: true });
  expect(firstLevel()).toEqual(["seed 1, 2 runs", "seed 2, 2 runs"]);
  expect(item("lr 0.1 (cpu/sweep/000)")).toBeTruthy();                                            // still open whole
  fireEvent.click(screen.getByRole("button", { name: "Default order" }));
  expect(firstLevel()).toEqual(["lr 0.01, 2 runs", "lr 0.1, 2 runs"]);
  // Dragged: the seed's heading taken to the left of lr's column.
  const scale = screen.getByRole("group", { name: /The scale of training/ });
  const x = (name: string) => Number(heading(name).querySelector("text")!.getAttribute("x"));
  fireEvent.pointerDown(heading("seed"), { button: 0, clientX: x("seed") + 5, pointerId: 1 });
  fireEvent.pointerMove(scale, { clientX: x("lr") - 5, pointerId: 1 });
  fireEvent.pointerUp(scale, { clientX: x("lr") - 5, pointerId: 1 });
  expect(firstLevel()).toEqual(["seed 1, 2 runs", "seed 2, 2 runs"]);
  // A press let go in place moves nothing.
  fireEvent.pointerDown(heading("lr"), { button: 0, clientX: x("lr") + 2, pointerId: 2 });
  fireEvent.pointerUp(scale, { clientX: x("lr") + 2, pointerId: 2 });
  expect(firstLevel()).toEqual(["seed 1, 2 runs", "seed 2, 2 runs"]);
});

test("only the checkpoints a page allows are picked: by a click, a drag or a key; the others are drawn faint", () => {
  const only = new Set(["200@cpu/sweep/000", "300@cpu/sweep/000", "300@cpu/sweep/001"]);
  function Allowed() {
    const [picked, setPicked] = useState<Set<string>>(new Set());
    const runs = useMemo(() => runsOfListing(sweep([0.1], 2, 4)), []);
    return (
      <>
        <span aria-label="Picked">{[...picked].sort().join(" ")}</span>
        <ExperimentTree runs={runs} selecting={{ selected: picked, onSelected: setPicked, selectable: only }} />
      </>
    );
  }
  show(<Allowed />);
  fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
  expect(screen.getAllByRole("checkbox").map((dot) => dot.getAttribute("aria-label"))).toEqual(
    ["Select cpu/sweep/000 at 200", "Select cpu/sweep/000 at 300", "Select cpu/sweep/001 at 300"]);
  const faint = screen.getByRole("img", { name: "cpu/sweep/000 at 100" });
  expect(faint.getAttribute("opacity")).toBe("0.35");
  fireEvent.click(faint);                                                                          // not allowed: nothing
  expect(picked()).toBe("");
  fireEvent.click(screen.getByRole("checkbox", { name: "Select cpu/sweep/000 at 200" }));
  expect(picked()).toBe("200@cpu/sweep/000");
  const x = (name: string) => Number(screen.getByRole(name.startsWith("Pick") ? "checkbox" : "img", { name }).querySelector("circle:last-child")!.getAttribute("cx"));
  // Where the dot is on the screen: the rows are moved down to be centred in a drawing taller than they are.
  const y = (name: string) => {
    const dot = screen.getByRole("checkbox", { name });
    const rowsTop = Number(/translate\(0 ([\d.]+)\)/.exec(dot.closest("g[transform]")!.getAttribute("transform")!)![1]);
    return Number(dot.querySelector("circle:last-child")!.getAttribute("cy")) + rowsTop;
  };
  const surface = screen.getByRole("tree").closest("svg")!;
  fireEvent.pointerDown(surface, { button: 0, clientX: x("cpu/sweep/000 at 100") - 4, clientY: y("Select cpu/sweep/000 at 200"), pointerId: 1 });
  fireEvent.pointerMove(surface, { clientX: x("cpu/sweep/000 at 400") + 4, clientY: y("Select cpu/sweep/001 at 300"), pointerId: 1 });
  fireEvent.pointerUp(surface, { clientX: x("cpu/sweep/000 at 400") + 4, clientY: y("Select cpu/sweep/001 at 300"), pointerId: 1 });
  expect(picked()).toBe("200@cpu/sweep/000 300@cpu/sweep/000 300@cpu/sweep/001");           // the whole band: allowed ones only
});

test("a picked checkpoint glows, a ring around it; the wires and the row leading to it are lit, the others not", () => {
  show(<Picking listed={sweep([0.1, 0.01], 1, 2)} />);
  fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
  const surface = screen.getByRole("tree").closest("svg")!;
  expect(surface.querySelectorAll(".tree-ring, .tree-lit-line").length).toBe(0);
  fireEvent.click(screen.getByRole("checkbox", { name: "Select cpu/sweep/000 at 200" }));
  const dot = screen.getByRole("checkbox", { name: "Select cpu/sweep/000 at 200" });
  expect([dot.querySelectorAll(".tree-ring").length, dot.querySelectorAll(".tree-halo").length]).toEqual([1, 1]);
  expect(within(screen.getByRole("group", { name: "Checkpoints of cpu/sweep/000" })).queryAllByRole("checkbox")
    .filter((each) => each.querySelector(".tree-ring")).length).toBe(1);
  expect(screen.getByRole("group", { name: "Checkpoints of cpu/sweep/000" }).querySelector(".tree-lit-line")).toBeTruthy();
  expect(screen.getByRole("group", { name: "Checkpoints of cpu/sweep/001" }).querySelector(".tree-lit-line")).toBeNull();
  expect(surface.querySelectorAll(".tree-lit-wires").length).toBe(1);                            // root to lr 0.1
  // Collapsed, a branch still shows where its pick is, and only there.
  fireEvent.click(screen.getByRole("treeitem", { name: /^train-1, / }));
  expect(screen.getByRole("treeitem", { name: /^train-1, / }).getAttribute("aria-expanded")).toBe("false");
  expect(surface.querySelectorAll(".tree-lit-bin").length).toBe(1);
});

test("a launch of 230 runs and 19,000 checkpoints draws what is in view, fast", () => {
  const listed = sweep(Array.from({ length: 23 }, (_, index) => index / 100), 10, 83);
  const started = performance.now();
  show(<Picking listed={listed} />);
  fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
  expect(performance.now() - started).toBeLessThan(3000);
  expect(screen.getAllByRole("treeitem").length).toBeLessThan(120);
  expect(document.querySelectorAll("*").length).toBeLessThan(20_000);
  expect(screen.queryByRole("checkbox", { name: "Select cpu/sweep/229 at 8300" })).toBeNull();     // far below: not drawn
});

test("the checkpoints zoom in to a part of training dragged across on the scale, or with Ctrl and the wheel, and back", () => {
  show(<Picking listed={sweep([0.1], 1, 8)} />);                                              // at 100..800: on the iteration
  const scale = screen.getByRole("group", { name: "The scale of training: drag across it to zoom in" });
  const tick = (text: string) => Number(within(scale).getByText(text).getAttribute("x"));
  const shown = () => screen.getAllByRole("checkbox", { name: /^Select cpu\/sweep\/000 at / })
    .map((dot) => Number(dot.getAttribute("aria-label")!.split(" at ")[1]));
  expect(shown()).toEqual([100, 200, 300, 400, 500, 600, 700, 800]);
  fireEvent.pointerDown(scale, { button: 0, clientX: tick("200"), pointerId: 1 });
  fireEvent.pointerMove(scale, { clientX: tick("400"), pointerId: 1 });
  fireEvent.pointerUp(scale, { clientX: tick("400"), pointerId: 1 });
  expect(shown()).toEqual([200, 300, 400]);
  fireEvent.click(screen.getByRole("button", { name: "Show all of training" }));
  expect(shown()).toHaveLength(8);
  expect(screen.queryByRole("button", { name: "Show all of training" })).toBeNull();

  const box = scale.closest("div[style*='overflow']")!;
  const middle = (tick("0") + tick("800")) / 2;
  fireEvent.wheel(box, { ctrlKey: true, deltaY: -400, clientX: middle });                      // zoom in at the middle
  expect(shown().length).toBeLessThan(8);
  expect(shown()).toContain(400);
  fireEvent.wheel(box, { deltaX: -2000, clientX: middle });                                     // sideways: along training
  expect(shown()).toContain(100);
  fireEvent.doubleClick(scale);
  expect(shown()).toHaveLength(8);
});

test("while a launch runs, each run's row shows how far it is, and its status column how it stands", () => {
  const listed = sweep([0.1], 4, 2);
  const made = runsOfListing(listed);
  const at = (iteration: number | null, over: Partial<RunProgress> = {}): RunProgress => ({
    experiment: "", iteration, per_second: 1, max_iterations: 400, checkpoints: [], stopping: null, finished: null, ...over,
  });
  const progress = [treeProgressOf(at(250)), treeProgressOf(at(400, { finished: "ok" })), treeProgressOf(at(150, { finished: "failed" })),
    treeProgressOf(undefined, "pending")];
  const runs = { ...made, runs: made.runs.map((run, index) => ({ ...run, progress: progress[index] })) };
  const { container } = show(<ExperimentTree runs={runs} />);
  expect(screen.getByRole("img", { name: "cpu/sweep/000: running at iteration 250 of 400" })).toBeTruthy();
  expect(screen.getByRole("img", { name: "cpu/sweep/001: completed (400 iterations)" })).toBeTruthy();
  expect(screen.getByRole("img", { name: "cpu/sweep/002: failed at iteration 150 of 400" })).toBeTruthy();
  expect(screen.getByRole("img", { name: "cpu/sweep/003: queued" })).toBeTruthy();
  const marksOf = (state: string) => [...container.querySelectorAll(`.tree-progress[data-state="${state}"] [data-mark]`)]
    .map((mark) => mark.getAttribute("data-mark"));
  expect(marksOf("running")).toEqual(["last iteration"]);
  expect(marksOf("completed")).toEqual([]);                                          // its line reaches its end
  expect(marksOf("failed")).toEqual(["failed"]);                                     // where it stopped
  expect(marksOf("queued")).toEqual([]);                                             // not started: its total not said yet
  expect(container.querySelectorAll(".tree-progress-line")).toHaveLength(3);         // not the queued one
  // Every run's status, in its own column (the icons the names above are of).
  expect([...container.querySelectorAll(".tree-status")].map((icon) => icon.getAttribute("data-state")))
    .toEqual(["running", "completed", "failed", "queued"]);
  expect(screen.getByText("status")).toBeTruthy();
});

test("on a launch's page every checkpoint saved is a lit ring, an analysed one (as the page says) with a centre, one not listed yet dim", () => {
  const runs = runsOfListing(sweep([0.1], 2, 2));
  const listed = new Set(["100@cpu/sweep/000", "200@cpu/sweep/000", "100@cpu/sweep/001"]);       // 200 of 001: saved, not listed yet
  const analysed = new Map([["100@cpu/sweep/000", ["probe.yaml"]]]);
  show(<ExperimentTree runs={runs} selecting={{ selected: new Set(), onSelected: () => undefined, selectable: listed }} analysed={analysed} checkpointsLit />);
  const mark = (dot: Element) => [...dot.querySelectorAll("circle[class]")].map((circle) => circle.getAttribute("class"));
  expect(mark(screen.getByRole("checkbox", { name: "Select cpu/sweep/000 at 100" }))).toEqual(["dot tree-dot-analysed", "tree-dot-centre"]);
  expect(mark(screen.getByRole("checkbox", { name: "Select cpu/sweep/000 at 200" }))).toEqual(["dot tree-dot-saved"]);   // listed, not analysed
  const unlisted = screen.getByRole("img", { name: "cpu/sweep/001 at 200" });
  expect([mark(unlisted), unlisted.getAttribute("opacity")]).toEqual([["dot tree-dot-saved"], "0.35"]);
  expect(within(screen.getByRole("list", { name: "What the dots are" })).getAllByRole("listitem").map((entry) => entry.textContent))
    .toEqual(["checkpoint", "analysed", "selected", "not listed yet"]);
});

test("on a launch's results only analysed checkpoints are lit: the others are plain dots", () => {
  const runs = runsOfListing(sweep([0.1], 1, 2));
  show(<ExperimentTree runs={runs} selecting={{ selected: new Set(), onSelected: () => undefined, selectable: new Set(["100@cpu/sweep/000"]) }} />);
  const mark = (dot: Element) => [...dot.querySelectorAll("circle[class]")].map((circle) => circle.getAttribute("class"));
  expect(mark(screen.getByRole("checkbox", { name: "Select cpu/sweep/000 at 100" }))).toEqual(["dot tree-dot-analysed"]);
  expect(mark(screen.getByRole("img", { name: "cpu/sweep/000 at 200" }))).toEqual(["dot"]);
  expect(within(screen.getByRole("list", { name: "What the dots are" })).getAllByRole("listitem").map((entry) => entry.textContent))
    .toEqual(["checkpoint", "analysed", "selected"]);
});

test("without progress (a launch's results) a row shows its checkpoints only", () => {
  const { container } = show(<ExperimentTree runs={runsOfListing(sweep([0.1], 2, 2))} />);
  expect(container.querySelector(".tree-progress")).toBeNull();
  expect(container.querySelector(".tree-status")).toBeNull();
  expect(screen.queryByText("status")).toBeNull();
});

test("each run's links are on its own row, also in a tree smaller than its drawing (its rows moved to the middle)", () => {
  const runs = runsOfListing(sweep([0.1, 0.01, 0.001], 1, 2));
  show(<ExperimentTree runs={runs} checkpointsLit
    runActions={{ width: 40, render: (run) => <button type="button" aria-label={`Open ${run}`} /> }} />);

  // Where a run's label is drawn, in the drawing's own coordinates: its row's middle.
  const middleOf = (element: Element, y: number) => {
    let at = y;
    for (let up = element.parentElement; up && up.tagName !== "svg"; up = up.parentElement) {
      const moved = /translate\(\s*[-\d.]+[ ,]+([-\d.]+)\s*\)/.exec(up.getAttribute("transform") ?? "");
      if (moved) at += Number(moved[1]);
    }
    return at;
  };
  for (const run of ["cpu/sweep/000", "cpu/sweep/001", "cpu/sweep/002"]) {
    const holder = screen.getByRole("button", { name: `Open ${run}` }).closest("foreignObject")!;
    // Nothing above it moves it: Safari would draw its content without that move, a row off.
    for (let up = holder.parentElement; up && up.tagName !== "svg"; up = up.parentElement) expect(up.getAttribute("transform")).toBeNull();
    const label = screen.getByRole("treeitem", { name: new RegExp(`\\(${run}\\)$`) }).querySelector("text")!;
    const row = middleOf(label, Number(label.getAttribute("y")) - 4);
    expect(Number(holder.getAttribute("y")) + Number(holder.getAttribute("height")) / 2).toBe(row);
  }
  // The rows are moved: the tree is smaller than its drawing.
  expect(screen.getByRole("tree").closest("[transform]")?.getAttribute("transform")).not.toBe("translate(0 0)");
});
