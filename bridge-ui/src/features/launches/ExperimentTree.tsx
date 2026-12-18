/** Runs drawn as a tree, left to right: what they are runs of at the
 * left, a column per level (a setting the sweep varies), the runs
 * at the right ends, and to the right of each its checkpoints as dots on
 * one axis of training. A collapsed branch is one row: a strip of where its
 * runs have checkpoints. Only the rows in view are drawn (tens of
 * thousands of checkpoints draw as fast as a few hundred). With `selecting`:
 * a dot picks a checkpoint, dragging across the axis picks every
 * checkpoint of the rows dragged over in that part of training (Alt:
 * deselects them), and a branch can be focused for the page's selecting to act on
 * buttons to act on. */

import { Box, Button, Group, RangeSlider, SegmentedControl, Stack, Text } from "@mantine/core";
import { type KeyboardEvent, type ReactNode, type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from "react";

import { useKept } from "../../ui/kept";
import "./ExperimentTree.css";

import { LONG_LIST_HEIGHT } from "../../ui/DataTable";
import { ago } from "../../ui/format";
import { useScrolled } from "../../ui/windowed";
import { plural } from "../missions/describe";
import { type Fold, foldedAxis, foldText, isFolded, spacedMarks } from "./axisFolds";
import { checkpointKey } from "./checkpointSelection";
import { RunProgressLine, RunStatusIcon } from "./RunProgressLine";
import { niceTicks } from "../../ui/axis";
import { SvgResizeHandle } from "../../ui/SvgResizeHandle";
import {
  allExpanded, type Axis, type AxisKind, axisText, checkpointAxis, collapsed, defaultAxis, experimentTree, firstExpanded, labelRow, movedLevel,
  nodeName, parents, type Placed, reopened, strip, type TreeCheckpoint, type TreeNode, type TreeRun, type TreeRuns, treeLayout,
} from "./experimentTree";

/** Selecting checkpoints: those selected (by checkpoint key) and how to change them; `selectable`: the only ones that can
 * be selected (the others drawn faint; none given: every one). */
export interface Selecting {
  selected: ReadonlySet<string>;
  onSelected: (next: Set<string>) => void;
  selectable?: ReadonlySet<string>;
}

/** Whether `key` can be selected as `selecting` allows. */
const canSelect = (selecting: Selecting | undefined, key: string) => selecting !== undefined && (!selecting.selectable || selecting.selectable.has(key));
/** Whether a checkpoint is analysed: one the page says was analysed (`analysed`), or, the page saying none, one of
 * those that alone can be selected (a launch's results, where only analysed ones can be). */
const isAnalysed = (selecting: Selecting | undefined, analysed: ReadonlyMap<string, string[]> | undefined, key: string) =>
  analysed ? analysed.has(key) : selecting?.selectable?.has(key) ?? false;

/** What a checkpoint's dot is: selected, analysed, or neither. */
type DotKind = "checkpoint" | "analysed" | "selected";

/** How a dot of `kind` is drawn (on the rows and in the legend alike). `lit`: every checkpoint in the tree's light
 * (a launch's page: a ring each, an analysed one with a centre); otherwise one not analysed is a plain grey dot.
 * `dense`: dots too close for rings, drawn as small filled dots. */
function dotLook(kind: DotKind, lit: boolean, dense: boolean): {
  className: string; fill: string; fillOpacity?: number; stroke: string; strokeWidth: number; centre: boolean;
} {
  if (kind === "selected") return { className: "dot tree-dot-selected", fill: "var(--ui-highlight)", stroke: "var(--tree-lit)", strokeWidth: 1.25, centre: false };
  if (kind === "analysed") {
    return dense && lit
      ? { className: "dot tree-dot-analysed", fill: "var(--tree-lit)", stroke: "none", strokeWidth: 0, centre: false }
      : { className: "dot tree-dot-analysed", fill: "var(--mantine-color-body)", stroke: "var(--tree-lit)", strokeWidth: 1.6, centre: lit };
  }
  if (lit) {
    return dense
      ? { className: "dot tree-dot-saved", fill: "var(--tree-lit)", fillOpacity: 0.45, stroke: "none", strokeWidth: 0, centre: false }
      : { className: "dot tree-dot-saved", fill: "var(--mantine-color-body)", stroke: "var(--tree-lit)", strokeWidth: 1.25, centre: false };
  }
  return dense
    ? { className: "dot", fill: "var(--mantine-color-gray-5)", stroke: "none", strokeWidth: 0, centre: false }
    : { className: "dot", fill: "var(--mantine-color-body)", stroke: "var(--mantine-color-gray-6)", strokeWidth: 1.25, centre: false };
}

/** A dot drawn as `dotLook` says, centred at (`x`, `y`). */
function Dot({ kind, lit, dense, x, y, radius }: { kind: DotKind; lit: boolean; dense: boolean; x: number; y: number; radius: number }) {
  const look = dotLook(kind, lit, dense);
  return (
    <>
      <circle className={look.className} cx={x} cy={y} r={radius} fill={look.fill} fillOpacity={look.fillOpacity}
        stroke={look.stroke} strokeWidth={look.strokeWidth} />
      {look.centre && <circle className="tree-dot-centre" cx={x} cy={y} r={Math.max(1.2, radius - 2.4)} />}
    </>
  );
}

const ROW = 24;
/** The least height of the rows' drawing: a tree of few runs is not a strip; its rows are centred in it. */
const ROWS_LEAST_HEIGHT = 120;
const HEADER = 34;
/** Rows drawn past each edge of the view. */
const OVERSCAN = 8;
/** What is drawn before the view's size is known. */
const FIRST_ROWS = 40;
const LEVEL_GAP = 18;
/** About a character's width at the labels' size (px). */
const CHAR = 6.6;
/** The launch's label at most (px): clipped, whole on hover. */
const ROOT_MAX = 150;
/** The smallest part of training shown (zoomed in fully). */
const MIN_SHOWN = 0.01;
/** How much one step of the wheel (or of a pinch) zooms. */
const WHEEL_ZOOM = 0.005;
const LABEL_MAX = 220;
/** About a character's width in a column's heading (bold, a little larger than the labels; px). */
const HEADING_CHAR = 7.4;
const AXIS_MIN = 360;
/** The narrowest a level's column is made (px). */
const COLUMN_MIN = 24;
const SELECTED_COLUMN = 84;
/** The status column's width, between the checkpoints and "selected": where a run's status icon is (only while
 * the runs have progress: a launch's page). */
const STATUS_COLUMN = 48;
const DOT = 4;
const BINS = 64;
/** Dots further apart than this (px) are drawn as rings; closer, as smaller filled dots. */
const RING_SPACING = 14;
/** Two dots closer than this (px) on one row: one is drawn (the selected or lit one first). */
const DOT_SPACING = 2;

type Checkpoint = TreeCheckpoint;

/** The part `[from, from + width]` of the axis (fractions), kept inside it. */
function fitShown(from: number, width: number): [number, number] {
  const kept = Math.max(MIN_SHOWN, Math.min(1, width));
  const start = Math.max(0, Math.min(1 - kept, from));
  return [start, start + kept];
}

function useAxis(runs: TreeRuns, along?: { kind: AxisKind; onKind: (kind: AxisKind) => void }, fold?: Folding) {
  const [keptKind, setKeptKind] = useKept<AxisKind>(`tree-axis:${runs.keptAs}`, () => defaultAxis(runs));
  const [kind, setKind] = along ? [along.kind, along.onKind] as const : [keptKind, setKeptKind] as const;
  const axis: Axis = useMemo(() => (fold ? foldedAxis(checkpointAxis(runs, kind), runs, fold.kept) : checkpointAxis(runs, kind)),
    [runs, kind, fold]);
  /** The part of the axis shown, as fractions of it (a folded axis's its own: its fractions are not the other's). */
  const [shown, setShown] = useKept<[number, number]>(`tree-zoom:${runs.keptAs}${fold ? ":folded" : ""}`, [0, 1]);
  const range: [number, number] = [axis.low + shown[0] * (axis.high - axis.low), axis.low + shown[1] * (axis.high - axis.low)];
  return { kind, setKind: (next: AxisKind) => { setKind(next); setShown([0, 1]); }, axis, shown, setShown, range };
}

/** `lit`: checkpoints that stand out (the opened analysis's); `analysed`: the analyses of each checkpoint,
 * by checkpoint key (one no longer listed is drawn as analysed, since removed); `branch` and `onBranch`: the
 * branch the page's picking acts on. */
/** The checkpoints that matter (`kept`): the stretches of training with only others between them are folded. */
export interface Folding {
  kept: (run: string, iteration: number) => boolean;
}

export function ExperimentTree({ runs, selecting, lit, analysed, checkpointsLit = false, runActions, branch = null, onBranch, along, locked, fold }: {
  runs: TreeRuns;
  /** Where the checkpoints are placed, as the page chooses (its charts placed alike), and why they cannot be placed
   * by share of training where they cannot (null: they can); left out, the tree keeps its own. */
  along?: { kind: AxisKind; onKind: (kind: AxisKind) => void; shareRefused?: string | null };
  selecting?: Selecting;
  lit?: ReadonlySet<string>;
  analysed?: ReadonlyMap<string, string[]>;
  /** Every checkpoint in the tree's light, a ring each (a launch's page: each one its training wrote; one that
   * cannot be selected yet, dim); left out, a checkpoint not analysed is a plain grey dot (a launch's results). */
  checkpointsLit?: boolean;
  /** What each run's row offers after its name, in a column of `width` px before the checkpoints (a launch's page:
   * its star and a link to its page); left out, nothing. */
  runActions?: { width: number; render: (run: string) => ReactNode };
  branch?: string | null;
  onBranch?: (node: TreeNode | null) => void;
  /** Why a branch stays closed, said on it (null: it opens); left out, every branch opens. */
  locked?: (node: TreeNode) => string | null;
  /** Fold the stretches of training between the checkpoints that matter (left out: all to scale). */
  fold?: Folding;
}) {
  // The order of the levels (headings dragged), what is open, zoomed and the axis are kept: the tree is as it
  // was left, on this page or the launch's.
  const [order, setOrder] = useKept<string[]>(`tree-order:${runs.keptAs}`, []);
  /** The widths given to levels' columns (by level; one not given is as wide as its labels). */
  const [columnWidths, setColumnWidths] = useKept<Record<string, number>>(`tree-widths:${runs.keptAs}`, {});
  /** How wide the tree's columns were made, all together, against the checkpoints (null: as wide as they are). */
  const [treeSpan, setTreeSpan] = useKept<number | null>(`tree-span:${runs.keptAs}`, null);
  const root = useMemo(() => experimentTree(runs, order), [runs, order]);
  const names = runs.names;
  const parentOf = useMemo(() => parents(root), [root]);
  // A locked branch is closed whatever is kept open (the kept state is the launch's, shared with its other pages).
  const lockedWhy = useMemo(() => lockedBranches(root, locked), [root, locked]);
  const [kept, setExpanded] = useKept<Set<string>>(`tree-open:${runs.keptAs}`, () => firstExpanded(root, (node) => lockedWhy.has(node.id)));
  const expanded = useMemo(() => new Set([...kept].filter((id) => !lockedWhy.has(id))), [kept, lockedWhy]);
  const layout = useMemo(() => treeLayout(root, expanded), [root, expanded]);
  const { kind, setKind, axis, shown, setShown, range } = useAxis(runs, along, fold);
  const byRun = useMemo(() => new Map(runs.runs.map((item) => [item.run, item])), [runs]);
  /** Whether a checkpoint cannot be selected (on a launch's page: saved, not listed yet). */
  const unselectable = useMemo(() => selecting?.selectable !== undefined && runs.runs.some((item) => item.checkpoints
    .some((checkpoint) => checkpoint.iteration !== null && !selecting.selectable!.has(checkpointKey(item.run, checkpoint.iteration)))),
  [runs, selecting?.selectable]); // eslint-disable-line react-hooks/exhaustive-deps

  // Columns: each depth as wide as its longest label shown.
  const levelOf = (node: TreeNode) => (node.level === null ? null : names.get(node.level) ?? node.level);
  const labelText = (node: TreeNode) => {
    if (node.depth === 0 || node.level === null) return node.label;
    return layout.levels[node.depth] === null ? `${levelOf(node)}=${node.label}` : node.label;
  };
  const countText = (node: TreeNode) => (node.children.length === 0 || expanded.has(node.id) ? ""
    : ` · ${plural(node.runs.length, "run")}${lockedWhy.has(node.id) ? `, ${lockedWhy.get(node.id)}` : ""}`);
  const maxOf = (node: TreeNode) => (node.depth === 0 ? ROOT_MAX : LABEL_MAX);
  /** A label's width (its value, and its branch's arrow). */
  const widthOf = (node: TreeNode) => Math.min(maxOf(node), labelText(node).length * CHAR + (node.children.length ? 14 : 0) + 8);
  const countWidth = (node: TreeNode) => countText(node).length * CHAR * 0.92;
  // A column is as wide as its labels; a closed branch's count runs on into the columns to its right, empty
  // on its row, but in the last column it would run into the checkpoints: there it counts.
  const widths = new Array<number>(layout.depth + 1).fill(24);
  for (const placed of layout.nodes) {
    const { node } = placed;
    widths[node.depth] = Math.max(widths[node.depth]!, widthOf(node) + (node.depth === layout.depth ? countWidth(node) : 0));
  }
  // A column is also as wide as its heading (short values under a long name): the gap between columns then
  // separates the headings too.
  const headingOf = (level: string) => names.get(level) ?? level;
  layout.levels.forEach((level, depth) => {
    if (level !== null) widths[depth] = Math.max(widths[depth]!, Math.min(LABEL_MAX, headingOf(level).length * HEADING_CHAR));
  });
  // A level's column as wide as it was made (its heading's handle), its labels cut to fit.
  layout.levels.forEach((level, depth) => {
    const chosen = level === null ? undefined : columnWidths[level];
    if (chosen !== undefined) widths[depth] = Math.max(COLUMN_MIN, chosen);
  });
  // The tree as wide as it was made (the handle between it and the checkpoints): narrower, its columns narrower alike;
  // wider, more room after its runs' names.
  const gaps = LEVEL_GAP * layout.depth;
  const fittedSpan = widths.reduce((sum, width) => sum + width, 0) + gaps;
  const spanMin = widths.length * COLUMN_MIN + gaps;
  const span = treeSpan === null ? fittedSpan : Math.max(spanMin, treeSpan);
  if (span < fittedSpan) {
    const share = (span - gaps) / (fittedSpan - gaps);
    widths.forEach((width, depth) => { widths[depth] = Math.max(COLUMN_MIN, width * share); });
  }
  const roomAfter = Math.max(0, span - fittedSpan);
  /** A label's width as drawn: as it fits its column. */
  const shownWidth = (node: TreeNode) => Math.min(widthOf(node), widths[node.depth]!);
  /** A label as it fits its column: cut with "…" (a closed branch's count runs on to the right, as it does). */
  const fitted = (node: TreeNode) => clip(labelText(node), (Math.min(maxOf(node), widths[node.depth]!) - (node.children.length ? 14 : 0) - 8) / CHAR);
  const xs = widths.reduce<number[]>((at, _, depth) => [...at, depth === 0 ? 8 : at[depth - 1]! + widths[depth - 1]! + LEVEL_GAP], []);
  /** Where the runs' actions start (`runActions`), and the checkpoints after them. */
  const actionsX = xs[layout.depth]! + widths[layout.depth]! + 12 + roomAfter;
  const axisStart = actionsX + (runActions ? runActions.width + 8 : 0);

  // Reordering the levels: a heading dragged to another column's place, or moved with Alt and an arrow.
  const headings = layout.levels.flatMap((level, depth) => (level === null ? [] : [{ level, depth }]));
  const reorder = (next: string[]) => {
    setExpanded(reopened(root, expanded, experimentTree(runs, next)));
    setOrder(next);
  };
  const moveHeading = (level: string, to: number) => {
    const shownOrder = headings.map((heading) => heading.level);
    const next = movedLevel(shownOrder, level, to);
    if (next.join("\u0000") !== shownOrder.join("\u0000")) reorder(next);
  };
  const [headingDrag, setHeadingDrag] = useState<{ level: string; x0: number; x: number } | null>(null);
  /** Where a heading dropped at `x` goes: among the others, before the first whose column's middle is past it. */
  const dropPlace = (level: string, x: number) => headings.filter((heading) => heading.level !== level)
    .filter((heading) => xs[heading.depth]! + widths[heading.depth]! / 2 < x).length;

  const box = useRef<HTMLDivElement>(null);
  const at = useScrolled(box);
  const statusColumn = runs.runs.some((item) => item.progress) ? STATUS_COLUMN : 0;
  const axisWidth = Math.max(AXIS_MIN, at.width - axisStart - statusColumn - SELECTED_COLUMN - 12);
  /** The widest the tree is made: the checkpoints keep at least AXIS_MIN. */
  const spanMax = span + Math.max(0, axisWidth - AXIS_MIN);
  /** Where the status column's icons are, and where the selected column starts. */
  const statusX = axisStart + axisWidth + 4 + statusColumn / 2;
  const selectedX = axisStart + axisWidth + statusColumn + 16;
  const zoomed = shown[0] > 0 || shown[1] < 1;
  /** The fraction of the axis at `x` (px, in the drawing). */
  const fractionAt = (x: number) => shown[0] + ((x - axisStart) / axisWidth) * (shown[1] - shown[0]);
  const wheeling = useRef({ shown, axisStart, axisWidth });
  wheeling.current = { shown, axisStart, axisWidth };
  useEffect(() => {
    const element = box.current;
    if (!element) return undefined;
    const onWheel = (event: WheelEvent) => {
      const now = wheeling.current;
      const x = event.clientX - element.getBoundingClientRect().left + element.scrollLeft;
      const span = now.shown[1] - now.shown[0];
      if (event.ctrlKey || event.metaKey) {
        if (x < now.axisStart || x > now.axisStart + now.axisWidth) return;
        event.preventDefault();
        const along = (x - now.axisStart) / now.axisWidth;
        const width = span * Math.exp(event.deltaY * WHEEL_ZOOM);
        setShown(fitShown(now.shown[0] + along * span - along * Math.max(MIN_SHOWN, Math.min(1, width)), width));
      } else if (span < 1 && (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY))) {
        event.preventDefault();
        const sideways = event.deltaX !== 0 ? event.deltaX : event.deltaY;
        setShown(fitShown(now.shown[0] + (sideways / now.axisWidth) * span, span));
      }
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [setShown]);
  const [zoomBand, setZoomBand] = useState<{ x0: number; x1: number } | null>(null);
  const onScaleDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
    if (event.button !== 0 || x < axisStart || x > axisStart + axisWidth) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setZoomBand({ x0: x, x1: x });
  };
  const onScaleMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (headingDrag) {
      setHeadingDrag({ ...headingDrag, x: event.clientX - event.currentTarget.getBoundingClientRect().left });
      return;
    }
    if (!zoomBand) return;
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
    setZoomBand({ ...zoomBand, x1: Math.min(axisStart + axisWidth, Math.max(axisStart, x)) });
  };
  const onScaleUp = () => {
    if (headingDrag) {
      setHeadingDrag(null);
      if (Math.abs(headingDrag.x - headingDrag.x0) >= 4) moveHeading(headingDrag.level, dropPlace(headingDrag.level, headingDrag.x));
      return;
    }
    if (!zoomBand) return;
    setZoomBand(null);
    const [from, to] = [Math.min(zoomBand.x0, zoomBand.x1), Math.max(zoomBand.x0, zoomBand.x1)];
    if (to - from >= 4) setShown(fitShown(fractionAt(from), fractionAt(to) - fractionAt(from)));
  };
  const width = axisStart + axisWidth + statusColumn + SELECTED_COLUMN;
  const xOf = (value: number) => axisStart + ((value - range[0]) / (range[1] - range[0] || 1)) * axisWidth;
  const valueOf = (x: number) => range[0] + ((x - axisStart) / axisWidth) * (range[1] - range[0]);

  // The rows in view, and those drawn.
  const rows = layout.rows.length;
  const height = rows * ROW;
  const drawingHeight = Math.max(height, ROWS_LEAST_HEIGHT);
  /** How far the rows are moved down to be centred in the drawing (none once they fill it). */
  const rowsTop = (drawingHeight - height) / 2;
  const known = at.height > 0;
  const topRow = known ? Math.floor(at.top / ROW) : 0;
  const bottomRow = known ? Math.min(rows - 1, Math.ceil((at.top + at.height - HEADER) / ROW) - 1) : Math.min(rows, FIRST_ROWS) - 1;
  const firstDrawn = Math.max(0, topRow - OVERSCAN);
  const lastDrawn = Math.min(rows - 1, bottomRow + OVERSCAN);
  const labelY = (placed: Placed) => labelRow(placed, topRow, bottomRow) * ROW + ROW / 2;

  // How many are selected in each run.
  const selectedIn = useMemo(() => {
    const counts = new Map<string, number>();
    for (const key of selecting?.selected ?? []) {
      const run = key.slice(key.indexOf("@") + 1);
      counts.set(run, (counts.get(run) ?? 0) + 1);
    }
    return counts;
  }, [selecting?.selected]);
  const selectedUnder = (node: TreeNode) => node.runs.reduce((count, run) => count + (selectedIn.get(run) ?? 0), 0);

  const placedOf = useMemo(() => new Map(layout.nodes.map((placed, index) => [placed.node.id, { placed, index }])), [layout]);
  const toggle = (node: TreeNode) => {
    if (node.children.length === 0 || lockedWhy.has(node.id)) return;
    setExpanded((now) => {
      const next = new Set(now);
      if (next.has(node.id)) next.delete(node.id);
      else next.add(node.id);
      return next;
    });
  };

  // Keyboard: the focused node (a roving tab stop), or a dot of a leaf.
  const [focus, setFocus] = useState<{ node: string; dot: number | null }>({ node: root.id, dot: null });
  const focusing = useRef(false);
  useEffect(() => {
    if (!focusing.current) return;
    const entry = placedOf.get(focus.node);
    if (!entry || !box.current) return;
    const selector = focus.dot === null ? `[data-node="${entry.index}"]` : `[data-row-of="${entry.index}"] [data-dot="${focus.dot}"]`;
    const element = box.current.querySelector<SVGElement>(selector);
    if (element) {
      element.focus();
      focusing.current = false;
    } else {
      // Not drawn: scroll it into view; it is focused once drawn.
      box.current.scrollTop = Math.max(0, entry.placed.y * ROW - (at.height - HEADER) / 2);
    }
  });
  const move = (node: string, dot: number | null = null) => {
    focusing.current = true;
    setFocus({ node, dot });
  };
  const dotsOf = (node: TreeNode) => (node.run === null ? [] : visibleDots(node.run));
  // Folded, only the checkpoints kept are drawn: the others are said by the breaks.
  const visibleDots = (run: string): Checkpoint[] => (byRun.get(run)?.checkpoints ?? [])
    .filter((checkpoint) => !fold || (checkpoint.iteration !== null && fold.kept(run, checkpoint.iteration)))
    .filter((checkpoint) => {
      const x = axis.x(run, checkpoint.iteration);
      return x !== null && x >= range[0] && x <= range[1];
    })
    .sort((a, b) => (a.iteration ?? 0) - (b.iteration ?? 0));
  const onTreeKey = (event: KeyboardEvent, placed: Placed, index: number) => {
    const node = placed.node;
    const open = expanded.has(node.id);
    const handled = () => event.preventDefault();
    if (event.key === "ArrowDown" && index + 1 < layout.nodes.length) { handled(); move(layout.nodes[index + 1]!.node.id); }
    else if (event.key === "ArrowUp" && index > 0) { handled(); move(layout.nodes[index - 1]!.node.id); }
    else if (event.key === "Home") { handled(); move(root.id); }
    else if (event.key === "End") { handled(); move(layout.nodes.at(-1)!.node.id); }
    else if (event.key === "ArrowRight") {
      handled();
      if (node.children.length && !open) toggle(node);
      else if (node.children.length && open) move(node.children[0]!.id);
      else if (selecting && dotsOf(node).length) move(node.id, 0);
    } else if (event.key === "ArrowLeft") {
      handled();
      if (node.children.length && open && node.depth > 0) toggle(node);
      else if (parentOf.has(node.id)) move(parentOf.get(node.id)!.id);
    } else if (event.key === "Enter") { handled(); toggle(node); }
    else if (event.key === " " && onBranch) { handled(); onBranch(branch === node.id ? null : node); }
  };
  const onDotKey = (event: KeyboardEvent, node: TreeNode, at: number, key: string) => {
    const count = dotsOf(node).length;
    if (event.key === "ArrowRight" && at + 1 < count) { event.preventDefault(); move(node.id, at + 1); }
    else if (event.key === "ArrowLeft") { event.preventDefault(); move(node.id, at > 0 ? at - 1 : null); }
    else if (event.key === "Escape") { event.preventDefault(); move(node.id); }
    else if (event.key === " " || event.key === "Enter") { event.preventDefault(); flip(key); }
  };
  const flip = (key: string) => {
    if (!selecting || dragged.current || !canSelect(selecting, key)) return;
    const next = new Set(selecting.selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    selecting.onSelected(next);
  };

  // Dragging across the axis: a band over rows and a part of training.
  const [band, setBand] = useState<{ x0: number; y0: number; x1: number; y1: number; remove: boolean } | null>(null);
  /** Whether the press just ended selected by dragging (the click that follows it then picks nothing more). */
  const dragged = useRef(false);
  const local = (event: ReactPointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top - rowsTop };
  };
  const onPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!selecting || event.button !== 0) return;
    const { x, y } = local(event);
    dragged.current = false;
    if (x < axisStart - DOT * 2 || x > axisStart + axisWidth + DOT * 2) return;
    // Not captured yet: a press let go in place is a click on the dot under it (captured, the click would go to
    // the drawing instead); captured once it moves far enough to be a drag.
    setBand({ x0: x, y0: y, x1: x, y1: y, remove: event.altKey });
  };
  const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!band) return;
    const { x, y } = local(event);
    if (Math.abs(x - band.x0) >= 3 && !event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    setBand({ ...band, x1: Math.min(axisStart + axisWidth, Math.max(axisStart, x)), y1: Math.max(0, Math.min(rows * ROW, y)) });
  };
  const onPointerUp = () => {
    if (!band || !selecting) return;
    setBand(null);
    if (Math.abs(band.x1 - band.x0) < 3) return;
    // The click the release makes (on a dot, if it ends on one) comes before this clears.
    dragged.current = true;
    window.setTimeout(() => { dragged.current = false; }, 0);
    // Half a pixel more each side: a drag from or to a dot takes it in.
    const [low, high] = [valueOf(Math.min(band.x0, band.x1) - 0.5), valueOf(Math.max(band.x0, band.x1) + 0.5)];
    const from = Math.max(0, Math.floor(Math.min(band.y0, band.y1) / ROW));
    const to = Math.min(rows - 1, Math.floor(Math.max(band.y0, band.y1) / ROW));
    const keys: string[] = [];
    for (const node of layout.rows.slice(from, to + 1)) {
      for (const run of node.runs) {
        for (const checkpoint of byRun.get(run)?.checkpoints ?? []) {
          const x = axis.x(run, checkpoint.iteration);
          if (x !== null && x >= low && x <= high) keys.push(checkpointKey(run, checkpoint.iteration!));
        }
      }
    }
    const next = new Set(selecting.selected);
    for (const key of keys.filter((each) => canSelect(selecting, each))) {
      if (band.remove) next.delete(key);
      else next.add(key);
    }
    selecting.onSelected(next);
  };

  // Strips of the collapsed rows (all of them: few), in the part of training shown.
  const strips = useMemo(() => new Map(layout.rows.filter((node) => node.run === null)
    .map((node) => [node.id, strip(runs, node.runs, axis, BINS, range, fold ? (run, iteration) => iteration !== null && fold.kept(run, iteration) : undefined)])),
  [layout, runs, axis, range[0], range[1], fold]); // eslint-disable-line react-hooks/exhaustive-deps
  // Where in them the picks are: lit.
  const selectedStrips = useMemo(() => new Map(selecting === undefined || selecting.selected.size === 0 ? [] : layout.rows
    .filter((node) => node.run === null && selectedUnder(node) > 0)
    .map((node) => [node.id, strip(runs, node.runs, axis, BINS, range, (run, iteration) => iteration !== null && selecting.selected.has(checkpointKey(run, iteration)))])),
  [layout, runs, axis, range[0], range[1], selecting?.selected]); // eslint-disable-line react-hooks/exhaustive-deps

  const withoutIteration = runs.runs.reduce((count, item) => count + item.checkpoints.filter((checkpoint) => checkpoint.iteration === null).length, 0);
  // On a folded axis, ticks at the places kept (as many as fit), and its breaks marked; else round values.
  const folded = isFolded(axis) ? axis : null;
  const inRange = (each: Fold) => each.at >= range[0] && each.at <= range[1];
  const folds = folded ? folded.folds.filter(inRange) : [];
  const ticks = folded
    ? spacedMarks(folded.marks.filter((mark) => mark >= range[0] && mark <= range[1]), ((range[1] - range[0]) * 60) / Math.max(1, axisWidth))
    : niceTicks(range[0], range[1], Math.max(2, Math.floor(axisWidth / 90)));
  /** What a place on the axis is, said: on a folded axis, the place along training it stands for. */
  const placeText = (at: number) => axisText(kind, folded ? folded.unfold(at) : at);
  const drawn = layout.nodes.filter((placed) => placed.span[1] >= firstDrawn && placed.span[0] <= lastDrawn);

  return (
    <Stack gap="xs" className="experiment-tree">
      <Group gap="sm" wrap="wrap">
        {axis.unknownLength.length < runs.runs.length && (
          <SegmentedControl size="xs" value={kind} onChange={(value) => setKind(value as AxisKind)}
            aria-label="Place the checkpoints by"
            data={[{ value: "share", label: "fraction of training", disabled: Boolean(along?.shareRefused) }, { value: "iteration", label: "iteration" }]} />
        )}
        {along?.shareRefused && axis.unknownLength.length < runs.runs.length && (
          <Text size="xs" c="dimmed">not by fraction of training: {along.shareRefused}</Text>
        )}
        <Box w={240}>
          <RangeSlider size="xs" min={0} max={1} step={0.005} minRange={MIN_SHOWN} value={shown} onChange={setShown}
            label={(value) => placeText(axis.low + value * (axis.high - axis.low))}
            thumbFromLabel="Show from" thumbToLabel="Show to" aria-label="Part of training shown" />
        </Box>
        {zoomed && <Button size="compact-xs" variant="light" onClick={() => setShown([0, 1])}>Show all of training</Button>}
        <Button size="compact-xs" variant="subtle" onClick={() => setExpanded(allExpanded(root))}>Expand all</Button>
        <Button size="compact-xs" variant="subtle" onClick={() => setExpanded(collapsed(root))}>Collapse all</Button>
        {order.length > 0 && <Button size="compact-xs" variant="subtle" onClick={() => reorder([])}>Default order</Button>}
        {selecting && <DotLegend analysed={Boolean(selecting.selectable || analysed)} lit={checkpointsLit} unlisted={checkpointsLit && unselectable}
          others={!fold} />}
      </Group>
      <Text size="xs" c="dimmed">
        {plural(runs.runs.length, "run")}, split by the hyperparameters they differ in (drag a column's heading to reorder the split).
        {selecting ? ` Click a checkpoint to select it, drag to select a range (Alt: deselect)${selecting.selectable ? "; only analysed ones can be selected" : ""}.` : ""}
        {" Ctrl/⌘ + scroll zooms, or drag across the scale; scroll sideways to pan."}
        {kind === "share" && axis.unknownLength.length > 0 && ` ${plural(axis.unknownLength.length, "run")} without a recorded length end at their last checkpoint.`}
        {withoutIteration > 0 && ` ${plural(withoutIteration, "checkpoint")} without an iteration cannot be placed.`}
      </Text>
      <Box ref={box} mah={LONG_LIST_HEIGHT} h={`min(${LONG_LIST_HEIGHT}, ${HEADER + drawingHeight + 12}px)`}
        style={{ overflow: "auto", position: "relative", userSelect: "none", WebkitUserSelect: "none" }}>
        <Box style={{ position: "sticky", top: 0, zIndex: 1, background: "var(--mantine-color-body)", width }}>
          <svg width={width} height={HEADER} role="group" aria-label="The scale of training: drag across it to zoom in"
            style={{ display: "block", touchAction: "none" }} onPointerDown={onScaleDown} onPointerMove={onScaleMove}
            onPointerUp={onScaleUp} onPointerCancel={() => { setZoomBand(null); setHeadingDrag(null); }} onDoubleClick={() => setShown([0, 1])}>
            <rect x={axisStart} y={0} width={axisWidth} height={HEADER} fill="transparent" style={{ cursor: "zoom-in" }}>
              <title>Drag across to show that part of training; double-click to show all of it</title>
            </rect>
            {zoomBand && Math.abs(zoomBand.x1 - zoomBand.x0) >= 4 && (
              <rect x={Math.min(zoomBand.x0, zoomBand.x1)} y={2} width={Math.abs(zoomBand.x1 - zoomBand.x0)} height={HEADER - 4}
                fill="var(--mantine-primary-color-light)" stroke="var(--mantine-primary-color-filled)" pointerEvents="none" />
            )}
            {headings.map(({ level, depth }, place) => {
              const dragging = headingDrag?.level === level && Math.abs(headingDrag.x - headingDrag.x0) >= 4;
              const name = headingOf(level);
              return (
                <g key={level} className="tree-heading" role="button" tabIndex={0} data-level={level}
                  aria-label={`Level ${name}: drag it to another column, or Alt and an arrow key, to split by it earlier or later`}
                  transform={dragging ? `translate(${headingDrag.x - headingDrag.x0}, 0)` : undefined}
                  style={{ cursor: dragging ? "grabbing" : "grab", outline: "none" }}
                  onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    event.stopPropagation();
                    event.currentTarget.ownerSVGElement?.setPointerCapture?.(event.pointerId);
                    const x = event.clientX - event.currentTarget.ownerSVGElement!.getBoundingClientRect().left;
                    setHeadingDrag({ level, x0: x, x });
                  }}
                  onKeyDown={(event) => {
                    if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
                    event.preventDefault();
                    moveHeading(level, place + (event.key === "ArrowLeft" ? -1 : 1));
                  }}>
                  <title>{`${name}: drag to split by it earlier or later`}</title>
                  <rect className="heading-box" x={xs[depth]! - 4} y={4} width={Math.min(LABEL_MAX, name.length * HEADING_CHAR, widths[depth]!) + 8}
                    height={HEADER - 8} rx={4} fill={dragging ? "var(--mantine-primary-color-light)" : "transparent"} />
                  <text x={xs[depth]} y={HEADER - 10} fontSize={11} fontWeight={600}
                    fill={dragging ? "var(--mantine-primary-color-filled)" : "var(--mantine-color-dimmed)"}>
                    {clip(name, Math.min(LABEL_MAX, widths[depth]!) / HEADING_CHAR)}
                  </text>
                </g>
              );
            })}
            {!headingDrag && headings.map(({ level, depth }) => (
              <SvgResizeHandle key={`width ${level}`} className="tree-column-handle" x={xs[depth]! + widths[depth]! + LEVEL_GAP / 2} y={4}
                height={HEADER - 8} value={widths[depth]!} min={COLUMN_MIN} max={LABEL_MAX * 2}
                onChange={(width) => setColumnWidths({ ...columnWidths, [level]: Math.round(width) })}
                onReset={() => setColumnWidths(Object.fromEntries(Object.entries(columnWidths).filter(([key]) => key !== level)))}
                label={`Width of the ${headingOf(level)} column`} />
            ))}
            {headingDrag && Math.abs(headingDrag.x - headingDrag.x0) >= 4 && (() => {
              // Where it would go: a line at the start of the column it would take.
              const others = headings.filter((heading) => heading.level !== headingDrag.level);
              const place = dropPlace(headingDrag.level, headingDrag.x);
              const x = place < others.length ? xs[others[place]!.depth]! - LEVEL_GAP / 2 - 2
                : xs[others.at(-1)?.depth ?? 0]! + widths[others.at(-1)?.depth ?? 0]! + LEVEL_GAP / 2 - 2;
              return <line x1={x} x2={x} y1={4} y2={HEADER - 4} stroke="var(--mantine-primary-color-filled)" strokeWidth={2} aria-hidden="true" />;
            })()}
            {ticks.map((tick) => (
              <g key={tick}>
                <line x1={xOf(tick)} x2={xOf(tick)} y1={HEADER - 6} y2={HEADER} stroke="var(--mantine-color-gray-5)" />
                <text x={xOf(tick)} y={HEADER - 10} fontSize={10} fill="var(--mantine-color-dimmed)"
                  textAnchor={xOf(tick) > axisStart + axisWidth - 20 ? "end" : xOf(tick) < axisStart + 20 ? "start" : "middle"}>
                  {placeText(tick)}
                </text>
              </g>
            ))}
            {/* the breaks of every run: what they hide said on hover */}
            {folds.map((each) => <FoldBreak key={each.at} x={xOf(each.at)} y={HEADER - 14} said={foldText(each, kind)} />)}
            {statusColumn > 0 && <text x={statusX} y={HEADER - 10} textAnchor="middle" fontSize={11} fontWeight={600} fill="var(--mantine-color-dimmed)">status</text>}
            {selecting && <text x={selectedX} y={HEADER - 10} fontSize={11} fontWeight={600} fill="var(--mantine-color-dimmed)">selected</text>}
          </svg>
        </Box>
        <svg width={width} height={drawingHeight} style={{ display: "block", touchAction: "none", userSelect: "none" }}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => setBand(null)}>
          <g transform={`translate(0 ${rowsTop})`}>
          {/* tick lines down the axis */}
          {ticks.map((tick) => (
            <line key={tick} x1={xOf(tick)} x2={xOf(tick)} y1={firstDrawn * ROW} y2={(lastDrawn + 1) * ROW}
              stroke="var(--mantine-color-default-border)" strokeDasharray="2 4" />
          ))}
          <g role="tree" aria-label={`The runs of ${runs.name}`}>
            {drawn.map((placed) => {
              const { node } = placed;
              const entry = placedOf.get(node.id)!;
              const y = labelY(placed);
              const x = xs[node.depth]!;
              const open = expanded.has(node.id);
              const selected = selecting ? selectedUnder(node) : 0;
              const isRow = node.children.length === 0 || !open;
              const level = levelOf(node);
              const name = nodeName(node, names);
              const label = [
                node.run !== null && level !== null ? `${name} (${node.run})` : name,
                node.children.length > 0 ? plural(node.runs.length, "run") : null,
                lockedWhy.get(node.id) ?? null,
                selected > 0 ? `${selected} selected` : null,
              ].filter(Boolean).join(", ");
              const inFocus = branch === node.id;
              return (
                <g key={node.id}>
                  {/* wires to the children shown */}
                  {open && node.children.length > 0 && (() => {
                    const children = node.children.map((child) => placedOf.get(child.id)!.placed)
                      .filter((child) => child.span[1] >= firstDrawn && child.span[0] <= lastDrawn);
                    const all = node.children.map((child) => labelY(placedOf.get(child.id)!.placed));
                    const middle = x + widths[node.depth]! + LEVEL_GAP / 2;
                    // The wires to children with picks under them are lit, back to this node.
                    const litYs = node.children.filter((child) => selectedUnder(child) > 0).map((child) => labelY(placedOf.get(child.id)!.placed));
                    const wires = (className?: string) => (
                      <>
                        <line className={className} x1={x + Math.min(widths[node.depth]!, widthOf(node)) - 4} x2={middle} y1={y} y2={y} />
                        <line className={className} x1={middle} x2={middle} y1={Math.min(y, ...(className ? litYs : all))} y2={Math.max(y, ...(className ? litYs : all))} />
                        {children.filter((child) => !className || selectedUnder(child.node) > 0).map((child) => (
                          <line key={child.node.id} className={className} x1={middle} x2={xs[node.depth + 1]! - 4} y1={labelY(child)} y2={labelY(child)} />
                        ))}
                      </>
                    );
                    return (
                      <g stroke="var(--mantine-color-gray-5)" fill="none" aria-hidden="true">
                        {wires()}
                        {litYs.length > 0 && <g className="tree-lit-wires">{wires("tree-glow-line")}{wires("tree-lit-line")}</g>}
                      </g>
                    );
                  })()}
                  {isRow && (
                    <line className={selected > 0 ? "tree-lit-line" : undefined} x1={x + shownWidth(node) + countWidth(node) - 2}
                      x2={runActions && node.run !== null ? actionsX - 4 : axisStart - 6} y1={y} y2={y}
                      stroke="var(--mantine-color-gray-4)" strokeDasharray="1 3" aria-hidden="true" />
                  )}
                  <g className="tree-node" role="treeitem" aria-level={node.depth + 1} aria-label={label} aria-selected={onBranch ? inFocus : undefined}
                    aria-expanded={node.children.length > 0 && !lockedWhy.has(node.id) ? open : undefined} data-node={entry.index}
                    data-locked={lockedWhy.has(node.id) || undefined}
                    tabIndex={focus.node === node.id && focus.dot === null ? 0 : -1}
                    onKeyDown={(event) => onTreeKey(event, placed, entry.index)}
                    onFocus={() => { if (focus.node !== node.id || focus.dot !== null) setFocus({ node: node.id, dot: null }); }}
                    onClick={() => { toggle(node); onBranch?.(node.children.length === 0 && inFocus ? null : node); setFocus({ node: node.id, dot: null }); }}
                    style={{ cursor: "pointer", outline: "none", opacity: lockedWhy.has(node.id) ? 0.55 : undefined }}>
                    <title>{node.run ?? `${name}: ${plural(node.runs.length, "run")}`}</title>
                    <rect className="node-box" data-focused={inFocus || undefined} x={x - 4} y={y - ROW / 2 + 2}
                      width={shownWidth(node) + countWidth(node)} height={ROW - 4} rx={4}
                      fill={inFocus ? "var(--mantine-primary-color-light)" : "transparent"} />
                    <text x={x} y={y + 4} fontSize={12} fill="var(--mantine-color-text)"
                      fontFamily={node.run !== null && node.level === null ? "var(--mantine-font-family-monospace)" : undefined}>
                      {node.children.length > 0 && <tspan fill="var(--mantine-color-dimmed)">{lockedWhy.has(node.id) ? "· " : open ? "▾ " : "▸ "}</tspan>}
                      {fitted(node)}
                      {countText(node) && <tspan fill="var(--mantine-color-dimmed)" fontSize={11}>{countText(node)}</tspan>}
                    </text>
                  </g>
                  {isRow && selecting && selected > 0 && (
                    <text x={selectedX} y={y + 4} fontSize={11} fill="var(--mantine-primary-color-filled)" aria-hidden="true">
                      {selected}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
          {layout.rows.slice(firstDrawn, lastDrawn + 1).map((node, offset) => {
            const row = firstDrawn + offset;
            const y = row * ROW + ROW / 2;
            const index = placedOf.get(node.id)!.index;
            if (node.run === null) {
              const counts = strips.get(node.id) ?? [];
              const most = Math.max(1, node.runs.length);
              return (
                <g key={node.id} aria-hidden="true">
                  {counts.map((count, bin) => count > 0 && (
                    <rect key={bin} x={axisStart + (bin / BINS) * axisWidth} y={y - 6} width={axisWidth / BINS + 0.5} height={12}
                      fill="var(--mantine-color-gray-6)" fillOpacity={0.15 + 0.75 * (count / most)} />
                  ))}
                  {(selectedStrips.get(node.id) ?? []).map((count, bin) => count > 0 && (
                    <rect key={`selected-${bin}`} className="tree-lit-bin" x={axisStart + (bin / BINS) * axisWidth} y={y - 6}
                      width={axisWidth / BINS + 0.5} height={12} />
                  ))}
                </g>
              );
            }
            const progress = byRun.get(node.run)?.progress;
            // Folded: the run's own breaks, on a thin line through them and its checkpoints kept.
            const own = folded ? folded.foldsOf(node.run).filter(inRange) : [];
            const along = [...own.map((each) => xOf(each.at)), ...visibleDots(node.run).map((checkpoint) => xOf(axis.x(node.run!, checkpoint.iteration)!))];
            return (
              <g key={node.id}>
              {own.length > 0 && <line x1={Math.min(...along)} x2={Math.max(...along)} y1={y} y2={y} stroke="var(--mantine-color-gray-6)" aria-hidden="true" />}
              {progress && (
                <RunProgressLine y={y} progress={progress}
                  xOf={(iteration) => xOf(axis.x(node.run!, iteration) ?? 0)} extent={[axisStart, axisStart + axisWidth]} />
              )}
              {progress && <RunStatusIcon run={node.run} x={statusX} y={y} progress={progress} />}
              <LeafDots run={node.run} index={index} y={y} dots={visibleDots(node.run)}
                removed={removedOf(node.run, analysed, byRun, axis, range)}
                xOf={(checkpoint) => xOf(axis.x(node.run!, checkpoint)!)} selecting={selecting} lit={lit} analysed={analysed} checkpointsLit={checkpointsLit}
                focused={focus.node === node.id ? focus.dot : null}
                onFocusDot={(dot) => setFocus({ node: node.id, dot })} onDotKey={(event, dot, key) => onDotKey(event, node, dot, key)}
                onFlip={flip} />
              {/* its breaks over its line (between its checkpoints, never on one) */}
              {own.map((each) => <FoldBreak key={each.at} x={xOf(each.at)} y={y} said={`${node.run}: ${foldText(each, kind)}`} cut />)}
              </g>
            );
          })}
          {band && Math.abs(band.x1 - band.x0) >= 3 && (
            <rect x={Math.min(band.x0, band.x1)} y={Math.floor(Math.min(band.y0, band.y1) / ROW) * ROW}
              width={Math.abs(band.x1 - band.x0)}
              height={(Math.floor(Math.max(band.y0, band.y1) / ROW) - Math.floor(Math.min(band.y0, band.y1) / ROW) + 1) * ROW}
              fill={band.remove ? "var(--mantine-color-red-light)" : "var(--mantine-primary-color-light)"}
              stroke={band.remove ? "var(--mantine-color-red-filled)" : "var(--mantine-primary-color-filled)"} aria-hidden="true" />
          )}
          </g>
          {/* Each run's links (HTML), placed in the drawing's own coordinates, the rows' move added: Safari places a
              foreignObject's content without its ancestors' transforms, so under the moved rows it would sit a row off. */}
          {runActions && drawn.filter((placed) => placed.node.run !== null).map((placed) => (
            <foreignObject key={placed.node.id} x={actionsX} y={rowsTop + labelY(placed) - ROW / 2} width={runActions.width} height={ROW}>
              <div style={{ display: "flex", alignItems: "center", height: ROW }}>{runActions.render(placed.node.run!)}</div>
            </foreignObject>
          ))}
          {/* between the tree and the checkpoints: their share of the width (the whole drawing's height) */}
          <SvgResizeHandle className="tree-span-handle" x={axisStart - 5} y={0} height={drawingHeight} value={span}
            min={spanMin} max={Math.max(span, spanMax)} onChange={(next) => setTreeSpan(Math.round(next))} onReset={() => setTreeSpan(null)}
            label="Width of the tree against the checkpoints" />
        </svg>
      </Box>
    </Stack>
  );
}

/** A break of a folded axis at (`x`, `y`): two slanted strokes, what it hides said on hover and aloud; `cut`: on a line,
 * which it cuts (the drawing's background behind it). As wide at any zoom. */
function FoldBreak({ x, y, said, cut = false }: { x: number; y: number; said: string; cut?: boolean }) {
  return (
    <g className="tree-fold" role="img" aria-label={said}>
      <title>{said}</title>
      <rect x={x - 6} y={y - 9} width={12} height={18} fill={cut ? "var(--mantine-color-body)" : "transparent"} />
      <path d={`M ${x - 4.5} ${y + 5} L ${x - 1.5} ${y - 5} M ${x + 1.5} ${y + 5} L ${x + 4.5} ${y - 5}`}
        fill="none" strokeWidth={1.5} strokeLinecap="round" />
    </g>
  );
}

/** `text` in at most `characters` (whole ones: a width divided by a character's is counted as the characters it holds,
 * not one fewer for the float's error), cut with "…". */
function clip(text: string, characters: number): string {
  const room = Math.floor(characters + 1e-6);
  return text.length > room ? `${text.slice(0, Math.max(1, room - 1))}…` : text;
}

/** A run's analysed checkpoints no longer listed, in the part of training shown: iterations. */
function removedOf(run: string, analysed: ReadonlyMap<string, string[]> | undefined,
  byRun: Map<string, TreeRun>, axis: ReturnType<typeof checkpointAxis>, range: [number, number]): number[] {
  if (!analysed) return [];
  const listedAt = new Set((byRun.get(run)?.checkpoints ?? []).map((checkpoint) => checkpoint.iteration));
  const found: number[] = [];
  for (const key of analysed.keys()) {
    const at = key.indexOf("@");
    if (key.slice(at + 1) !== run) continue;
    const iteration = Number(key.slice(0, at));
    const x = axis.x(run, iteration);
    if (!listedAt.has(iteration) && x !== null && x >= range[0] && x <= range[1]) found.push(iteration);
  }
  return found;
}

function dotTitle(run: string, checkpoint: Checkpoint, analyses: string[] | undefined): string {
  const total = checkpoint.total_iterations !== null ? ` of ${checkpoint.total_iterations}` : "";
  const written = checkpoint.created_at ? `, written ${ago(checkpoint.created_at)}` : "";
  const by = analyses?.length ? `\nanalysed by ${analyses.join(", ")}` : "";
  return `${run} at ${checkpoint.iteration}${total}${written}${by}${checkpoint.path ? `\n${checkpoint.path}` : ""}`;
}

/** What the dots are: a checkpoint (`others`: unless only the kept ones are drawn, folded), analysed (when the tree
 * knows), selected, and (`unlisted`) one saved that cannot be selected until listed; drawn as on the rows (`lit`: as
 * `checkpointsLit` draws them). */
function DotLegend({ analysed, lit, unlisted, others }: { analysed: boolean; lit: boolean; unlisted: boolean; others: boolean }) {
  const entries: [DotKind, string, number | undefined][] = [
    ...(others ? [["checkpoint", "checkpoint", undefined] as [DotKind, string, undefined]] : []),
    ...(analysed ? [["analysed", "analysed", undefined] as [DotKind, string, undefined]] : []),
    ["selected", "selected", undefined],
    ...(unlisted ? [["checkpoint", "not listed yet", 0.35] as [DotKind, string, number]] : []),
  ];
  return (
    <Group gap={10} ml="auto" role="list" aria-label="What the dots are" wrap="nowrap">
      {entries.map(([kind, name, opacity]) => (
        <Group key={name} gap={4} wrap="nowrap" role="listitem">
          <svg width={12} height={12} aria-hidden="true" opacity={opacity}>
            <Dot kind={kind} lit={lit} dense={false} x={6} y={6} radius={kind === "selected" ? 4.5 : DOT} />
          </svg>
          <Text size="xs" c="dimmed">{name}</Text>
        </Group>
      ))}
    </Group>
  );
}

/** A run's checkpoints on its row: a line through them and a dot each. */
function LeafDots({ run, index, y, dots, removed, xOf, selecting, lit, analysed, checkpointsLit, focused, onFocusDot, onDotKey, onFlip }: {
  run: string;
  index: number;
  y: number;
  dots: Checkpoint[];
  removed: number[];
  xOf: (iteration: number) => number;
  selecting?: Selecting;
  lit?: ReadonlySet<string>;
  analysed?: ReadonlyMap<string, string[]>;
  checkpointsLit: boolean;
  focused: number | null;
  onFocusDot: (dot: number) => void;
  onDotKey: (event: KeyboardEvent, dot: number, key: string) => void;
  onFlip: (key: string) => void;
}) {
  // One dot per few pixels: the selected and lit ones win where they crowd.
  const placed = dots.map((checkpoint, dot) => {
    const key = checkpointKey(run, checkpoint.iteration!);
    return { checkpoint, dot, key, x: xOf(checkpoint.iteration!), selected: selecting?.selected.has(key) ?? false, lit: lit?.has(key) ?? false,
      selectable: canSelect(selecting, key), analysed: isAnalysed(selecting, analysed, key) };
  });
  const kept = new Map<number, (typeof placed)[number]>();
  for (const item of placed) {
    const slot = Math.round(item.x / DOT_SPACING);
    const there = kept.get(slot);
    const rank = (candidate: typeof item) => Number(candidate.selected) * 2 + Number(candidate.lit || candidate.selectable) + (candidate.dot === focused ? 4 : 0);
    if (!there || rank(item) > rank(there)) kept.set(slot, item);
  }
  const first = placed[0];
  const last = placed.at(-1);
  // Dots as far apart as they are here: rings when there is room, smaller filled dots when crowded.
  const spacing = placed.length > 1 ? (last!.x - first!.x) / (placed.length - 1) : RING_SPACING;
  const dense = spacing < RING_SPACING;
  const radius = dense ? Math.max(1.6, Math.min(DOT, spacing / 2.6)) : DOT;
  return (
    <g role="group" aria-label={`Checkpoints of ${run}`} data-row-of={index}>
      {first && last && (placed.some((item) => item.selected)
        ? (
          <g aria-hidden="true">
            <line className="tree-glow-line" x1={first.x} x2={last.x} y1={y} y2={y} />
            <line className="tree-lit-line" x1={first.x} x2={last.x} y1={y} y2={y} />
          </g>
        )
        : <line x1={first.x} x2={last.x} y1={y} y2={y} stroke="var(--mantine-color-gray-5)" aria-hidden="true" />)}
      {removed.map((iteration) => (
        <circle key={`removed ${iteration}`} cx={xOf(iteration)} cy={y} r={DOT} fill="none" stroke="var(--mantine-color-gray-6)"
          strokeDasharray="2 2" role="img" aria-label={`${run} at ${iteration}, analysed, since removed`}>
          <title>{`${run} at ${iteration}: analysed by ${(analysed?.get(checkpointKey(run, iteration)) ?? []).join(", ")}; no longer listed`}</title>
        </circle>
      ))}
      {[...kept.values()].map((item) => (
        <g key={item.key} className="tree-dot" data-dot={item.dot} data-lit={item.lit || undefined}
          role={item.selectable ? "checkbox" : "img"} aria-checked={item.selectable ? item.selected : undefined}
          aria-label={item.selectable ? `Select ${run} at ${item.checkpoint.iteration}` : `${run} at ${item.checkpoint.iteration}`}
          tabIndex={selecting ? (focused === item.dot ? 0 : -1) : undefined}
          onClick={item.selectable ? (event) => { event.stopPropagation(); onFlip(item.key); onFocusDot(item.dot); } : undefined}
          onKeyDown={selecting ? (event) => onDotKey(event, item.dot, item.key) : undefined}
          opacity={selecting?.selectable && !item.selectable ? 0.35 : undefined}
          style={{ cursor: item.selectable ? "pointer" : undefined, outline: "none" }}>
          <title>{dotTitle(run, item.checkpoint, analysed?.get(item.key))}</title>
          {/* a wider target than the dot */}
          <circle cx={item.x} cy={y} r={Math.max(radius + 3, Math.min(8, spacing / 2))} fill="transparent" />
          {item.lit && <circle cx={item.x} cy={y} r={radius + 3} fill="var(--mantine-color-yellow-filled)" fillOpacity={0.55} />}
          {item.selected && (
            <>
              <circle className="tree-halo" cx={item.x} cy={y} r={radius + 5} />
              <circle className="tree-ring" cx={item.x} cy={y} r={radius + 3} />
            </>
          )}
          <Dot kind={item.selected ? "selected" : item.analysed ? "analysed" : "checkpoint"} lit={checkpointsLit} dense={dense}
            x={item.x} y={y} radius={item.selected ? radius + 1.5 : radius} />
        </g>
      ))}
    </g>
  );
}

/** The branches `locked` keeps closed (below the root), each with why. */
function lockedBranches(root: TreeNode, locked: ((node: TreeNode) => string | null) | undefined): Map<string, string> {
  const shut = new Map<string, string>();
  if (!locked) return shut;
  const walk = (node: TreeNode) => {
    if (node.children.length === 0) return;
    const why = node.depth > 0 ? locked(node) : null;
    if (why !== null) shut.set(node.id, why);
    else node.children.forEach(walk);
  };
  walk(root);
  return shut;
}
