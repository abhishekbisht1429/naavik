/** A tree whose rows end at an edge that stays where it is (what is beside it held at the right: a mission's scores)
 * while its columns scroll and zoom: its branches always run on to that edge, and a column that would pass it folds
 * up just before it, the columns after it each a step further on. Every line is whole wherever the tree is scrolled
 * to; none is cut where what is held begins. `TreeBody` marks what it draws (`foldsAt`, `foldsAlong`) when its rows
 * end at one (`end`); `foldTree` puts it where it is shown now, directly, as the drawing moves. */

/** Where the rows end, across what is shown (px), and how near it the columns fold: the last one `room` before it,
 * each one before that `step` further. */
export interface FoldEdge { at: number; room: number; step: number }

/** The columns' lines (across the drawing, as it is shown by `view`), those past the edge folded before it, and
 * after them where the rows end; and which are folded. */
export function foldedColumns(x: readonly number[], view: { k: number; x: number }, edge: FoldEdge): { x: number[]; folded: boolean[] } {
  const across = (shown: number) => (shown - view.x) / view.k;
  const most = x.map((_, depth) => across(edge.at - edge.room - edge.step * (x.length - 1 - depth)));
  return { x: [...x.map((at, depth) => Math.min(at, most[depth]!)), across(edge.at)], folded: x.map((at, depth) => at > most[depth]! + 0.01) };
}

/** A branch from one node to the next. */
export function branchPath(x0: number, y0: number, x1: number, y1: number): string {
  const middle = (x0 + x1) / 2;
  return `M${x0},${y0} C${middle},${y0} ${middle},${y1} ${x1},${y1}`;
}

/** For what is drawn at the column of `depth`. */
export const foldsAt = (depth: number) => ({ "data-fold-at": depth });
/** For a line from the column of `from` to that of `to` (past the last: where the rows end), at `y0` and `y1` down;
 * `by`: how far past its column it starts. */
export const foldsAlong = (from: number, to: number, y0: number, y1: number, by = 0) => ({ "data-fold-along": [from, to, y0, y1, by].join(" ") });

/** Puts what `group` holds of a tree drawn with its columns at `x` where they are, folded, as `view` shows it. */
export function foldTree(group: Element, x: readonly number[], view: { k: number; x: number }, edge: FoldEdge): void {
  const now = foldedColumns(x, view, edge);
  for (const element of group.querySelectorAll("[data-fold-at]")) {
    const depth = Number(element.getAttribute("data-fold-at"));
    if (now.folded[depth]) {
      element.setAttribute("transform", `translate(${now.x[depth]! - x[depth]!},0)`);
      element.setAttribute("data-folded", "");
    } else if (element.hasAttribute("data-folded")) {
      element.removeAttribute("transform");
      element.removeAttribute("data-folded");
    }
  }
  for (const element of group.querySelectorAll("[data-fold-along]")) {
    const [from, to, y0, y1, by] = element.getAttribute("data-fold-along")!.split(" ").map(Number) as [number, number, number, number, number];
    const [x0, x1] = [now.x[from]! + by, now.x[to]!];
    if (element.tagName === "path") element.setAttribute("d", branchPath(x0, y0, x1, y1));
    else {
      element.setAttribute("x1", String(x0));
      element.setAttribute("x2", String(x1));
    }
  }
}
