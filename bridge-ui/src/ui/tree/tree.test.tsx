/** The one tree every tree of the app is drawn with: its frame, its body and its level headings. */

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { bandColumns, clip, evenColumns, fits, ROW, rowMiddle } from "./frame";
import { allExpanded, type TreeNode, treeLayout } from "./layout";
import { type Heading, LevelHeadings, useLevelDrag } from "./LevelHeadings";
import { TreeBody, type TreeBodyProps } from "./TreeBody";

/** A tree of `lrs` × `seeds`: a level per setting, a run per leaf. */
function sweep(lrs: string[], seeds: string[]): TreeNode {
  const leaf = (lr: string, seed: string): TreeNode => (
    { id: `lr=${lr}/seed=${seed}`, level: "seed", label: seed, depth: 2, children: [], runs: [`${lr}-${seed}`], run: `${lr}-${seed}` });
  const branch = (lr: string): TreeNode => {
    const children = seeds.map((seed) => leaf(lr, seed));
    return { id: `lr=${lr}`, level: "lr", label: lr, depth: 1, children, runs: children.flatMap((child) => child.runs), run: null };
  };
  const children = lrs.map(branch);
  return { id: "", level: null, label: "the sweep", depth: 0, children, runs: children.flatMap((child) => child.runs), run: null };
}

afterEach(cleanup);

const COLUMNS = evenColumns(2, 120, 100);

function Drawn({ root, open = allExpanded(root), ...rest }: { root: TreeNode; open?: Set<string> } & Partial<TreeBodyProps>) {
  const layout = treeLayout(root, open);
  return (
    <svg>
      <TreeBody layout={layout} columns={COLUMNS} lines={[0, layout.rows.length * ROW]} colour="blue" label={(node) => node.label}
        nodes={{ role: "tree", "aria-label": "The runs" }} {...rest} />
    </svg>
  );
}

const itemLook: NonNullable<TreeBodyProps["node"]> = (node) => ({ props: { role: "treeitem", "aria-label": node.id || "root" } });
const names = () => screen.getAllByRole("treeitem").map((item) => item.getAttribute("aria-label"));

test("columns: bands as wide as asked, each one's line at its middle, none over the next; or all of one width", () => {
  const widths = [90, 40, 120, 30];
  const bands = bandColumns(widths, 18);
  // After the root's, each band starts where the one before it ends and the gap: its line is at its middle.
  for (let depth = 2; depth < widths.length; depth += 1) {
    expect(bands.x[depth]! - bands.x[depth - 1]!).toBeCloseTo(widths[depth - 1]! / 2 + 18 + widths[depth]! / 2);
  }
  // The first band after the root's clears its ring.
  expect(bands.x[1]! - widths[1]! / 2).toBeGreaterThan(bands.x[0]!);
  // A label has less room than its band: bands' labels never touch.
  bands.room.forEach((room, depth) => expect(room).toBeLessThan(widths[depth]!));
  const even = evenColumns(3, 100, 80);
  expect(even.x).toEqual([100, 180, 260, 340]);
});

test("a label is cut to the characters that fit, never to fewer than four", () => {
  expect(clip("learning_rate", 8)).toBe("learnin…");
  expect(clip("lr", 8)).toBe("lr");
  expect(fits(1, 10)).toBe(4);
  expect(fits(200, 10)).toBeGreaterThan(fits(100, 10));
});

test("every node shown is drawn with its label, the rows in their order down the drawing", () => {
  const root = sweep(["0.1", "0.01"], ["1", "2"]);
  const rows = vi.fn((node: TreeNode, at: { row: number; x: number; y: number }) => <text data-testid="row" x={at.x} y={at.y}>{node.run}</text>);
  render(<Drawn root={root} node={itemLook} row={rows} />);
  const tree = screen.getByRole("tree", { name: "The runs" });
  expect(names()).toEqual(["root", "lr=0.1", "lr=0.1/seed=1", "lr=0.1/seed=2", "lr=0.01", "lr=0.01/seed=1", "lr=0.01/seed=2"]);
  expect(within(tree).getByText("the sweep")).toBeTruthy();
  expect(within(tree).getAllByText("0.1")).toHaveLength(1);
  // A row each leaf, drawn from the last column's line on, at its own middle.
  const drawn = screen.getAllByTestId("row");
  expect(drawn.map((row) => row.textContent)).toEqual(["0.1-1", "0.1-2", "0.01-1", "0.01-2"]);
  drawn.forEach((row, at) => {
    expect(Number(row.getAttribute("y"))).toBe(rowMiddle(at));
    expect(Number(row.getAttribute("x"))).toBe(COLUMNS.x[2]);
  });
  // A parent is level with the middle of its children.
  const middleOf = (name: string) => Number(screen.getByRole("treeitem", { name }).querySelector("circle")!.getAttribute("cy"));
  expect(middleOf("lr=0.1")).toBe((middleOf("lr=0.1/seed=1") + middleOf("lr=0.1/seed=2")) / 2);
});

test("a closed branch is one row: what is under it is not drawn, and what is said after it is", () => {
  const root = sweep(["0.1", "0.01"], ["1", "2"]);
  const rows = vi.fn((_node: TreeNode) => null);
  render(<Drawn root={root} open={new Set(["", "lr=0.1"])} row={rows}
    node={(node) => ({ ...itemLook(node, { index: 0, x: 0, y: 0, row: false }), mark: node.id === "lr=0.01" ? "closed" : "dot", after: node.id === "lr=0.01" ? "2 runs" : undefined })} />);
  expect(names()).toEqual(["root", "lr=0.1", "lr=0.1/seed=1", "lr=0.1/seed=2", "lr=0.01"]);
  expect(within(screen.getByRole("treeitem", { name: "lr=0.01" })).getByText("2 runs")).toBeTruthy();
  expect(rows.mock.calls.map(([node]) => node.id)).toEqual(["lr=0.1/seed=1", "lr=0.1/seed=2", "lr=0.01"]);
});

test("a node is what its user says it is: named, said on hover, and it answers a click and a key", () => {
  const root = sweep(["0.1"], ["1", "2"]);
  const clicked = vi.fn();
  const keyed = vi.fn();
  render(<Drawn root={root} node={(node) => ({
    title: `whole ${node.label}`,
    props: { role: "treeitem", "aria-label": node.id || "root", tabIndex: 0, onClick: () => clicked(node.id), onKeyDown: (event) => keyed(node.id, event.key) },
  })} />);
  const item = screen.getByRole("treeitem", { name: "lr=0.1/seed=2" });
  expect(item.querySelector("title")!.textContent).toBe("whole 2");
  fireEvent.click(item);
  fireEvent.keyDown(item, { key: "ArrowLeft" });
  expect(clicked).toHaveBeenCalledWith("lr=0.1/seed=2");
  expect(keyed).toHaveBeenCalledWith("lr=0.1/seed=2", "ArrowLeft");
});

test("a label longer than its column is shortened, as its user shortens it when it says how", () => {
  const root = sweep(["a-very-long-value-of-a-setting"], ["1"]);
  render(<Drawn root={root} node={itemLook} />);
  const cut = screen.getByRole("treeitem", { name: "lr=a-very-long-value-of-a-setting" }).textContent!;
  expect(cut.endsWith("…")).toBe(true);
  expect(cut.length).toBeLessThan("a-very-long-value-of-a-setting".length);
  cleanup();
  render(<Drawn root={root} node={itemLook} fit={(text, characters) => `…${text.slice(-(characters - 1))}`} />);
  expect(screen.getByRole("treeitem", { name: "lr=a-very-long-value-of-a-setting" }).textContent!.startsWith("…")).toBe(true);
});

test("of a long tree only the rows asked for are drawn, and a parent's label stays among the rows in view", () => {
  const root = sweep(["0.1", "0.01", "0.001"], Array.from({ length: 40 }, (_, seed) => String(seed + 1)));
  const rows = vi.fn(() => null);
  render(<Drawn root={root} node={itemLook} row={rows} drawn={[50, 59]} view={[50, 59]} />);
  // Rows 50 to 59 are of the second branch (its rows 40 to 79): those ten, it, and the root.
  expect(rows).toHaveBeenCalledTimes(10);
  expect(names()).toHaveLength(12);
  expect(names()).not.toContain("lr=0.1");
  expect(names()).not.toContain("lr=0.001");
  const middle = Number(screen.getByRole("treeitem", { name: "lr=0.01" }).querySelector("circle")!.getAttribute("cy"));
  expect(middle).toBeGreaterThanOrEqual(rowMiddle(50));
  expect(middle).toBeLessThanOrEqual(rowMiddle(59));
});

test("the branches that matter stand out: a strong one is found by its class, the others are not", () => {
  const root = sweep(["0.1", "0.01"], ["1"]);
  const { container } = render(<Drawn root={root} branch={(node) => (node.id.startsWith("lr=0.1") && !node.id.startsWith("lr=0.01") ? { strong: true, className: "lit" } : {})} />);
  // The branch to lr=0.1 and the one on to its run.
  expect(container.querySelectorAll(".lit")).toHaveLength(2);
});

const HEADINGS: Heading[] = [
  { level: "lr", name: "lr", x: 100, room: 80 },
  { level: "seed", name: "seed", x: 200, room: 80 },
  { level: "depth", name: "depth", x: 300, room: 80, removable: true },
];

function Strip({ onDrop, onMove, onRemove }: {
  onDrop: (level: string, to: number | null, adding: boolean) => void; onMove: (level: string, to: number) => void; onRemove?: (level: string) => void;
}) {
  const drag = useLevelDrag(HEADINGS, onDrop);
  return (
    <svg role="group" aria-label="strip" onPointerMove={(event) => drag.move(event.clientX)} onPointerUp={() => drag.end()}>
      <LevelHeadings headings={HEADINGS} drag={drag} pointerX={(event) => event.clientX} onMove={onMove} onRemove={onRemove} />
      <text role="button" aria-label="Offer width" onPointerDown={(event) => drag.start("width", event.clientX, true)}>width</text>
    </svg>
  );
}

const heading = (name: string) => screen.getByRole("button", { name: new RegExp(`^Level ${name}:`) });

test("a heading dragged past another's column and let go is dropped at that place; let go where it was, at none", () => {
  const onDrop = vi.fn();
  render(<Strip onDrop={onDrop} onMove={vi.fn()} />);
  const strip = screen.getByRole("group", { name: "strip" });
  fireEvent.pointerDown(heading("depth"), { button: 0, clientX: 300, pointerId: 1 });
  fireEvent.pointerMove(strip, { clientX: 150, pointerId: 1 });
  fireEvent.pointerUp(strip, { clientX: 150, pointerId: 1 });
  expect(onDrop).toHaveBeenLastCalledWith("depth", 1, false);
  fireEvent.pointerDown(heading("seed"), { button: 0, clientX: 200, pointerId: 2 });
  fireEvent.pointerMove(strip, { clientX: 20, pointerId: 2 });
  fireEvent.pointerUp(strip, { clientX: 20, pointerId: 2 });
  expect(onDrop).toHaveBeenLastCalledWith("seed", 0, false);
  // A press let go in place is no move.
  fireEvent.pointerDown(heading("lr"), { button: 0, clientX: 100, pointerId: 3 });
  fireEvent.pointerUp(strip, { clientX: 100, pointerId: 3 });
  expect(onDrop).toHaveBeenLastCalledWith("lr", null, false);
  expect(onDrop).toHaveBeenCalledTimes(3);
});

test("something else dragged in as a level is dropped among the headings, and said to be new", () => {
  const onDrop = vi.fn();
  render(<Strip onDrop={onDrop} onMove={vi.fn()} />);
  const strip = screen.getByRole("group", { name: "strip" });
  fireEvent.pointerDown(screen.getByRole("button", { name: "Offer width" }), { button: 0, clientX: 400, pointerId: 1 });
  fireEvent.pointerMove(strip, { clientX: 250, pointerId: 1 });
  fireEvent.pointerUp(strip, { clientX: 250, pointerId: 1 });
  expect(onDrop).toHaveBeenLastCalledWith("width", 2, true);
});

test("Alt and an arrow key moves a heading's level a place; only one that can be removed has a ×, which removes it", () => {
  const onMove = vi.fn();
  const onRemove = vi.fn();
  render(<Strip onDrop={vi.fn()} onMove={onMove} onRemove={onRemove} />);
  fireEvent.keyDown(heading("seed"), { key: "ArrowLeft", altKey: true });
  expect(onMove).toHaveBeenLastCalledWith("seed", 0);
  fireEvent.keyDown(heading("seed"), { key: "ArrowRight", altKey: true });
  expect(onMove).toHaveBeenLastCalledWith("seed", 2);
  // Without Alt the arrows are the page's.
  fireEvent.keyDown(heading("seed"), { key: "ArrowRight" });
  expect(onMove).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("button", { name: "Split no more by lr" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Split no more by depth" }));
  expect(onRemove).toHaveBeenCalledWith("depth");
});
