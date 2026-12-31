/** Runs drawn as a tree, left to right, in the look every tree of the app has (`ui/tree`: what they are runs of at
 * the left, a column per level, a setting the sweep varies, the branches curved between them), the runs at the
 * right ends, and to the right of each its checkpoints as dots on one axis of training. A closed branch is one row:
 * a strip of where its runs have checkpoints. Only the rows in view are drawn (tens of thousands of checkpoints draw
 * as fast as a few hundred). More columns than fit scroll sideways, the rows' ends held at the right. With `selecting`: a dot picks a checkpoint, dragging across the axis picks every
 * checkpoint of the rows dragged over in that part of training (Alt: deselects them), and a branch can be focused
 * for the page's selecting buttons to act on. */

import { Box, Button, Group, RangeSlider, SegmentedControl, Stack, Text } from "@mantine/core";
import { type KeyboardEvent, type ReactNode, type PointerEvent as ReactPointerEvent, useEffect, useId, useMemo, useRef, useState } from "react";

import { useKept } from "../../ui/kept";
import { AddColumn } from "../../ui/AddColumn";
import { ColumnMenu, type ColumnSide, useColumnMenu } from "./ColumnMenu";
import { type OtherLevel, useComparedLevels, useTreeColumns } from "./treeColumns";
import "../../ui/tree/tree.css";
import "./ExperimentTree.css";

import { LONG_LIST_HEIGHT } from "../../ui/DataTable";
import { ago } from "../../ui/format";
import { shortText } from "../comparisons/overview/overview";
import { useScrolled } from "../../ui/windowed";
import { plural } from "../missions/describe";
import { type Fold, foldedAxis, foldText, isFolded, spacedMarks } from "./axisFolds";
import { checkpointKey } from "./checkpointSelection";
import { RunProgressLine, RunStatusIcon } from "./RunProgressLine";
import { niceTicks } from "../../ui/axis";
import { SvgResizeHandle } from "../../ui/SvgResizeHandle";
import { BAND_PAD, bandColumns, clip, fits, HEADER, HEADING_BASELINE, HEADING_SIZE, LABEL_SIZE, ROOT_SIZE, ROW, rowMiddle, SANS_CHAR, textWidth } from "../../ui/tree/frame";
import { Dot, DOT, DOT_SPACING, type DotKind, dotSize, RING_SPACING } from "../../ui/tree/Dot";
import { type Heading, LevelHeadings, REMOVE_ROOM, useLevelDrag } from "../../ui/tree/LevelHeadings";
import { type NodeLook, nodeReach, TreeBody } from "../../ui/tree/TreeBody";
import {
  allExpanded, type Axis, type AxisKind, axisText, checkpointAxis, type CheckpointMark, collapsed, defaultAxis, experimentTree, firstExpanded, labelRow,
  MARK_NAMES, type MarkState, movedLevel, nodeName, parents, type Placed, reopened, strip, type TreeCheckpoint, type TreeNode, type TreeRun, type TreeRuns, treeLayout,
} from "./experimentTree";
import type { RunScores } from "./runScores";
import type { RunStrip } from "./runStages";
import { SCORE_COLUMN, ScoreMark, scoreSaid } from "./ScoreMark";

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

/** The colour a mark is drawn in. */
const MARK_COLOUR: Record<MarkState, string> = {
  queued: "var(--mantine-color-gray-6)", running: "var(--mantine-color-blue-filled)",
  failed: "var(--mantine-color-red-filled)", stopped: "var(--mantine-color-orange-filled)",
};

/** A mark of where a checkpoint's analysis stands, drawn in the dot's place at (`x`, `y`): a hollow ring (queued), a
 * dashed ring (running), a cross (failed), a bar (stopped). */
function MarkGlyph({ state, x, y, radius }: { state: MarkState; x: number; y: number; radius: number }) {
  const colour = MARK_COLOUR[state];
  const arm = radius * 0.9;
  return (
    <g className="tree-mark" data-mark={state}>
      <circle cx={x} cy={y} r={radius} fill="var(--mantine-color-body)" stroke={colour} strokeWidth={1.4}
        strokeDasharray={state === "running" ? "2.2 1.8" : undefined} strokeOpacity={state === "failed" || state === "stopped" ? 0 : 1} />
      {state === "failed" && (
        <path d={`M ${x - arm} ${y - arm} L ${x + arm} ${y + arm} M ${x - arm} ${y + arm} L ${x + arm} ${y - arm}`}
          fill="none" stroke={colour} strokeWidth={1.8} strokeLinecap="round" />
      )}
      {state === "stopped" && <path d={`M ${x - arm} ${y} L ${x + arm} ${y}`} fill="none" stroke={colour} strokeWidth={2} strokeLinecap="round" />}
    </g>
  );
}

/** The least height of the rows' drawing: a tree of few runs is not a strip; its rows are centred in it. */
const ROWS_LEAST_HEIGHT = 120;
/** Room kept above the first row and under the last: the first row's label is above its mark. */
const ROWS_PAD = 6;
/** Rows drawn past each edge of the view. */
const OVERSCAN = 8;
/** What is drawn before the view's size is known. */
const FIRST_ROWS = 40;
const LEVEL_GAP = 18;
/** The launch's name at most (px): cut, whole on hover. */
const ROOT_MAX = 150;
/** The smallest part of training shown (zoomed in fully). */
const MIN_SHOWN = 0.01;
/** How much one step of the wheel (or of a pinch) zooms. */
const WHEEL_ZOOM = 0.005;
const LABEL_MAX = 220;
/** The widest a checkpoint's name is written (px): its launch's mission, and the run that tells it apart. */
const NAME_MAX = 290;
const AXIS_MIN = 360;
/** Where the columns need the room, the checkpoints give up theirs to this (px), and the columns then scroll sideways
 * up to them; not in a box that leaves the columns less than `COLUMNS_LEAST` (all of it scrolls). */
const AXIS_LEAST = 220;
const COLUMNS_LEAST = 200;
/** What is free between the columns and the row's end held beside them (px). */
const HELD_GAP = 14;
/** The narrowest a wide column, and the launch's name, are made for the others to fit (px). */
const COLUMN_LEAST = 150;
const ROOT_LEAST = 90;
/** A node reached by the keys this near the edge of what is seen of the columns (px) is scrolled into it. */
const SEEN_PAD = 30;
/** The narrowest a level's column is made (px). */
const COLUMN_MIN = 24;
/** What is left free after the last column's line at least: its marks. */
const TAIL = 14;
const SELECTED_COLUMN = 84;
/** The last column's width in a tree drawn by stage: what each run runs now, in words. */
const SAID_COLUMN = 250;
/** The size of a milestone's name on the scale, and of what a run's row says. */
const STAGE_SIZE = 10;
const SAID_SIZE = 11;
/** The status column's width, between the checkpoints and "selected": where a run's status icon is (only while
 * the runs have progress: a launch's page). */
const STATUS_COLUMN = 48;
const BINS = 64;
/** The light of what is selected: the branches to it, its row, its run's ring. */
const LIT = "var(--tree-lit)";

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

/** A label cut to so many characters: a checkpoint's name (one of `names`) in its mission's part, the run that tells
 * it apart whole; a path by its end; any other by its start. */
function fitLabel(names: ReadonlySet<string>) {
  return (text: string, characters: number) => {
    const run = names.has(text) && text.length > characters ? text.slice(text.indexOf(" ")) : "";
    const room = characters - run.length;
    return run !== "" && room > 3 ? clip(text.slice(0, text.length - run.length), room) + run : shortText(text, characters);
  };
}

/** `lit`: checkpoints that stand out (the opened analysis's); `analysed`: the analyses of each checkpoint,
 * by checkpoint key (one no longer listed is drawn as analysed, since removed); `branch` and `onBranch`: the
 * branch the page's picking acts on. */
/** The checkpoints that matter (`kept`): the stretches of training with only others between them are folded. */
export interface Folding {
  kept: (run: string, iteration: number) => boolean;
}

const NO_LEVELS: readonly OtherLevel[] = [];

export function ExperimentTree({ runs: every, offered = NO_LEVELS, scores, comparing = false, selecting, lit, analysed, marks, checkpointsLit = false, runActions, branch = null, onBranch, along, locked, fold, stages }: {
  runs: TreeRuns;
  /** Settings it may be split by beside its runs' own (those of the runs they started from: `useRunsTold`). */
  offered?: readonly OtherLevel[];
  /** Each run's score, in a column at its row's end, beside its status (a closed branch: its best run's). */
  scores?: RunScores;
  /** A column's heading offers its values compared, on the Comparisons page (left out: not, as in a dialog, which
   * going to another page would lose). */
  comparing?: boolean;
  /** The runs drawn by stage and not along training (an analysis launch's: each runs one pass): the scale is a
   * run's strip (`strip`: the one they all have, its milestones named; null: only its start and end), each row
   * its run's line to where it stands (its progress's `stage`) and what it runs, in words. Nothing to zoom or
   * to place otherwise. */
  stages?: { strip: RunStrip | null };
  /** Where the checkpoints are placed, as the page chooses (its charts placed alike), and why they cannot be placed
   * by share of training where they cannot (null: they can); left out, the tree keeps its own. */
  along?: { kind: AxisKind; onKind: (kind: AxisKind) => void; shareRefused?: string | null };
  selecting?: Selecting;
  lit?: ReadonlySet<string>;
  analysed?: ReadonlyMap<string, string[]>;
  /** Where the analysis of a checkpoint stands while it has no results (by checkpoint key): drawn in its dot's
   * place, and never dimmed as one that cannot be selected is. */
  marks?: ReadonlyMap<string, CheckpointMark>;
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
  // The columns the reader hid (a setting, in every tree) are split by no more, and any other setting of the runs may
  // be split by too (read when asked for).
  const others = useComparedLevels(every);
  const mayAdd = useMemo(() => [...offered, ...others.levels], [offered, others.levels]);
  const chosen = useTreeColumns(every, mayAdd);
  const runs = chosen.runs;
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
  // A column hidden, shown again (here, or in another tree), added, or known only now: what was open stays open, whatever its value of it.
  const apart = [...chosen.hidden.map((level) => `hidden ${level}`), ...chosen.added.map((level) => `added ${level}`),
    ...(every.arrived ?? []).filter((level) => !chosen.hidden.includes(level)).map((level) => `arrived ${level}`)];
  const apartNow = apart.join("\u0000");
  const split = useRef({ root, apart });
  useEffect(() => {
    const was = split.current;
    split.current = { root, apart };
    const changed = [...was.apart.filter((each) => !apart.includes(each)), ...apart.filter((each) => !was.apart.includes(each))]
      .map((each) => each.slice(each.indexOf(" ") + 1));
    if (changed.length > 0) setExpanded(reopened(was.root, kept, root, changed));
    // Only when the columns change: the tree before it is the one kept open.
  }, [apartNow]); // eslint-disable-line react-hooks/exhaustive-deps
  if (apartNow === split.current.apart.join("\u0000")) split.current = { root, apart };
  const layout = useMemo(() => treeLayout(root, expanded), [root, expanded]);
  const placed = useAxis(runs, along, fold);
  const { kind, setKind, axis, setShown } = placed;
  // By stage: the scale is the whole strip, from 0 to 1.
  const byStage = stages !== undefined;
  const shown: [number, number] = byStage ? [0, 1] : placed.shown;
  const range: [number, number] = byStage ? [0, 1] : placed.range;
  const byRun = useMemo(() => new Map(runs.runs.map((item) => [item.run, item])), [runs]);
  /** Whether a checkpoint cannot be selected (on a launch's page: saved, not listed yet). */
  const unselectable = useMemo(() => selecting?.selectable !== undefined && runs.runs.some((item) => item.checkpoints
    .some((checkpoint) => checkpoint.iteration !== null && !selecting.selectable!.has(checkpointKey(item.run, checkpoint.iteration)))),
  [runs, selecting?.selectable]); // eslint-disable-line react-hooks/exhaustive-deps

  // What each node is called in the drawing, and what is said after a closed branch.
  const levelOf = (node: TreeNode) => (node.level === null ? null : names.get(node.level) ?? node.level);
  const labelText = (node: TreeNode) => {
    if (node.depth === 0 || node.level === null) return node.label;
    return layout.levels[node.depth] === null ? `${levelOf(node)}=${node.label}` : node.label;
  };
  const checkpointNames = useMemo(() => new Set(every.saidAs?.values() ?? []), [every.saidAs]);
  const countText = (node: TreeNode) => (node.children.length === 0 || expanded.has(node.id) ? ""
    : `${plural(node.runs.length, "run")}${lockedWhy.has(node.id) ? `, ${lockedWhy.get(node.id)}` : ""}`);
  const markOf = (node: TreeNode): NonNullable<NodeLook["mark"]> => (node.children.length === 0 ? "ring"
    : lockedWhy.has(node.id) ? "locked" : expanded.has(node.id) ? "dot" : "closed");
  /** How far a node reaches right of its column's line: its mark, and what is said after it. */
  const reachOf = (node: TreeNode) => nodeReach({ mark: markOf(node), after: countText(node) }, node.depth === 0);

  const box = useRef<HTMLDivElement>(null);
  const at = useScrolled(box);
  // What each row's end takes after the columns, beside its checkpoints.
  const actionsRoom = runActions ? runActions.width + 8 : 0;
  const statusColumn = runs.runs.some((item) => item.progress) ? STATUS_COLUMN : 0;
  const scoreColumn = scores ? SCORE_COLUMN : 0;
  const lastColumn = byStage ? SAID_COLUMN : SELECTED_COLUMN;
  /** What the box leaves the columns and the checkpoints. */
  const between = at.width - actionsRoom - statusColumn - scoreColumn - lastColumn - 12;

  // Columns: a band per depth, as wide as its longest label shown (the launch's name: left of its ring).
  const widths = new Array<number>(layout.depth + 1).fill(COLUMN_MIN);
  for (const { node } of layout.nodes) {
    const wide = node.depth === 0 ? Math.min(ROOT_MAX, textWidth(labelText(node), ROOT_SIZE)) : Math.min(node.whole === undefined ? LABEL_MAX : NAME_MAX, textWidth(labelText(node), LABEL_SIZE));
    widths[node.depth] = Math.max(widths[node.depth]!, wide + BAND_PAD);
  }
  // A band is also as wide as its heading (short values under a long name): each heading has room before the next.
  const headingOf = (level: string) => names.get(level) ?? level;
  const headingRoom = (level: string) => Math.min(LABEL_MAX, textWidth(headingOf(level), HEADING_SIZE, SANS_CHAR)) + REMOVE_ROOM + BAND_PAD;
  layout.levels.forEach((level, depth) => {
    if (level !== null) widths[depth] = Math.max(widths[depth]!, headingRoom(level));
  });
  // A level's column as wide as it was made (its heading's handle), its labels cut to fit.
  layout.levels.forEach((level, depth) => {
    const chosen = level === null ? undefined : columnWidths[level];
    if (chosen !== undefined) widths[depth] = Math.max(COLUMN_MIN, chosen);
  });
  // The tree as wide as it was made (the handle between it and the checkpoints): narrower, its columns narrower alike;
  // wider, more room after its runs.
  const gaps = LEVEL_GAP * layout.depth;
  const fittedSpan = widths.reduce((sum, width) => sum + width, 0) + gaps;
  const spanMin = widths.length * COLUMN_MIN + gaps;
  const span = treeSpan === null ? fittedSpan : Math.max(spanMin, treeSpan);
  if (span < fittedSpan) {
    const share = (span - gaps) / (fittedSpan - gaps);
    widths.forEach((width, depth) => { widths[depth] = Math.max(COLUMN_MIN, width * share); });
  }
  const roomAfter = Math.max(0, span - fittedSpan);
  /** Where the columns end. After the last one's line: half its band (its labels and its heading are centred on the
   * line, its × after the heading), and whatever reaches further there (a closed branch's count would run into the checkpoints: there it counts). */
  const reaches = layout.rows.filter((node) => node.depth === layout.depth).map((node) => reachOf(node) + 8);
  const endOf = (bands: readonly number[]) => Math.ceil(bandColumns(bands, LEVEL_GAP).x[layout.depth]!
    + Math.max(TAIL, layout.depth > 0 ? bands[layout.depth]! / 2 + (layout.levels[layout.depth] ? REMOVE_ROOM / 2 : 0) : 0, ...reaches) + roomAfter);
  // More than fits beside the checkpoints at their least: the wide columns give way first (their labels cut to fit), but
  // those made as wide as they are.
  const tooWide = between - AXIS_LEAST >= COLUMNS_LEAST ? endOf(widths) - (between - AXIS_LEAST - HELD_GAP) : 0;
  if (tooWide > 0 && treeSpan === null) {
    const spare = widths.map((width, depth) => {
      const level = layout.levels[depth] ?? null;
      if (level !== null && columnWidths[level] !== undefined) return 0;
      return Math.max(0, width - (depth === 0 ? ROOT_LEAST : Math.max(COLUMN_LEAST, level === null ? 0 : headingRoom(level))));
    });
    const share = Math.min(1, tooWide / Math.max(1, spare.reduce((sum, each) => sum + each, 0)));
    widths.forEach((width, depth) => { widths[depth] = width - spare[depth]! * share; });
  }
  const columns = bandColumns(widths, LEVEL_GAP);
  const lastX = columns.x[layout.depth]!;
  /** Where the runs' actions start (`runActions`), and the checkpoints after them (on whole pixels: the axis's places
   * are then exact, a part of training dragged from one tick to another takes in both). */
  const columnsEnd = endOf(widths);
  const axisRoom = between - columnsEnd;
  /** More columns than fit beside the checkpoints: the row's end (its links, its checkpoints, its status) is held at the
   * right, and the columns scroll sideways under it (`pan`: how far they are). */
  const held = axisRoom < AXIS_MIN && between - AXIS_LEAST >= COLUMNS_LEAST;
  const axisWidth = held ? Math.max(AXIS_LEAST, axisRoom - HELD_GAP) : Math.max(AXIS_MIN, axisRoom);
  const actionsX = held ? between - axisWidth : columnsEnd;
  /** Where the columns are seen up to, and how far they go on past it. */
  const seenTo = held ? actionsX - HELD_GAP : columnsEnd;
  const beyond = columnsEnd - seenTo;
  const pan = held ? Math.min(at.left, beyond) : 0;
  const axisStart = actionsX + actionsRoom;

  // Reordering the levels: a heading dragged to another column's place, or moved with Alt and an arrow.
  const headings: Heading[] = layout.levels.flatMap((level, depth) => (level === null ? []
    : [{ level, name: headingOf(level), x: columns.x[depth]!, room: columns.room[depth]!, removable: true }]));
  const reorder = (next: string[]) => {
    setExpanded(reopened(root, expanded, experimentTree(runs, next)));
    setOrder(next);
  };
  const moveHeading = (level: string, to: number) => {
    const shownOrder = headings.map((heading) => heading.level);
    const next = movedLevel(shownOrder, level, to);
    if (next.join("\u0000") !== shownOrder.join("\u0000")) reorder(next);
  };
  // What a column offers: under its heading, clicked (a heading let go elsewhere moves its level).
  const holder = useRef<HTMLDivElement>(null);
  const menu = useColumnMenu(() => holder.current);
  const shownLevels = headings.map((heading) => heading.level);
  const menuOf = menu.open && shownLevels.includes(menu.open.level) ? menu.open : null;
  const levelDrag = useLevelDrag(headings, (level, to) => { if (to !== null) moveHeading(level, to); else menu.show(level); });
  const drawing = useRef<SVGSVGElement>(null);
  const clipped = useId();
  /** The widest the tree is made: the checkpoints keep at least AXIS_MIN. */
  const spanMax = span + Math.max(0, axisWidth - AXIS_MIN);
  /** Where the status column's icons are, and where the score and the selected columns start. */
  const statusX = axisStart + axisWidth + 4 + statusColumn / 2;
  const scoreX = axisStart + axisWidth + statusColumn + 16;
  const selectedX = scoreX + scoreColumn;
  const zoomed = shown[0] > 0 || shown[1] < 1;
  /** The fraction of the axis at `x` (px, in the drawing). */
  const fractionAt = (x: number) => shown[0] + ((x - axisStart) / axisWidth) * (shown[1] - shown[0]);
  const wheeling = useRef({ shown, axisStart, axisWidth });
  wheeling.current = { shown, axisStart, axisWidth };
  useEffect(() => {
    const element = box.current;
    if (!element || byStage) return undefined;
    const onWheel = (event: WheelEvent) => {
      const now = wheeling.current;
      const x = event.clientX - (drawing.current ?? element).getBoundingClientRect().left;
      const span = now.shown[1] - now.shown[0];
      if (event.ctrlKey || event.metaKey) {
        if (x < now.axisStart || x > now.axisStart + now.axisWidth) return;
        event.preventDefault();
        const along = (x - now.axisStart) / now.axisWidth;
        const width = span * Math.exp(event.deltaY * WHEEL_ZOOM);
        setShown(fitShown(now.shown[0] + along * span - along * Math.max(MIN_SHOWN, Math.min(1, width)), width));
      } else if (span < 1 && x >= now.axisStart && (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY))) {
        event.preventDefault();
        const sideways = event.deltaX !== 0 ? event.deltaX : event.deltaY;
        setShown(fitShown(now.shown[0] + (sideways / now.axisWidth) * span, span));
      }
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [setShown, byStage]);
  const [zoomBand, setZoomBand] = useState<{ x0: number; x1: number } | null>(null);
  const onScaleDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
    if (byStage || event.button !== 0 || x < axisStart || x > axisStart + axisWidth) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setZoomBand({ x0: x, x1: x });
  };
  const onScaleMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
    // A heading dragged takes the pointer: no part of training is dragged across meanwhile.
    if (levelDrag.move(x + pan) || !zoomBand) return;
    setZoomBand({ ...zoomBand, x1: Math.min(axisStart + axisWidth, Math.max(axisStart, x)) });
  };
  const onScaleUp = () => {
    if (levelDrag.end() || !zoomBand) return;
    setZoomBand(null);
    const [from, to] = [Math.min(zoomBand.x0, zoomBand.x1), Math.max(zoomBand.x0, zoomBand.x1)];
    if (to - from >= 4) setShown(fitShown(fractionAt(from), fractionAt(to) - fractionAt(from)));
  };
  const width = axisStart + axisWidth + statusColumn + scoreColumn + lastColumn;
  const xOf = (value: number) => axisStart + ((value - range[0]) / (range[1] - range[0] || 1)) * axisWidth;
  const valueOf = (x: number) => range[0] + ((x - axisStart) / axisWidth) * (range[1] - range[0]);

  // The rows in view, and those drawn.
  const rows = layout.rows.length;
  const height = rows * ROW;
  const drawingHeight = Math.max(height + 2 * ROWS_PAD, ROWS_LEAST_HEIGHT);
  /** How far the rows are moved down to be centred in the drawing (the room kept above them, once they fill it). */
  const rowsTop = (drawingHeight - height) / 2;
  const known = at.height > 0;
  const topRow = known ? Math.floor(at.top / ROW) : 0;
  const bottomRow = known ? Math.min(rows - 1, Math.ceil((at.top + at.height - HEADER) / ROW) - 1) : Math.min(rows, FIRST_ROWS) - 1;
  const firstDrawn = Math.max(0, topRow - OVERSCAN);
  const lastDrawn = Math.min(rows - 1, bottomRow + OVERSCAN);
  const labelY = (placed: Placed) => rowMiddle(labelRow(placed, topRow, bottomRow));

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
      const x = columns.x[Math.min(entry.placed.node.depth, layout.depth)]!;
      if (held && focus.dot === null && (x - pan < SEEN_PAD || x - pan > seenTo - SEEN_PAD)) box.current.scrollLeft = x - seenTo / 2;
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
  const onTreeKey = (event: KeyboardEvent, node: TreeNode, index: number) => {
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
  /** By stage: the strip's milestones, each from its start (none said: the strip as one part). */
  const milestones = !byStage ? [] : stages.strip?.milestones ?? [{ kind: "pass" as const, label: "start", from: 0, to: 1, members: [] }];
  const ticks = byStage ? [...milestones.map((milestone) => milestone.from), 1] : folded
    ? spacedMarks(folded.marks.filter((mark) => mark >= range[0] && mark <= range[1]), ((range[1] - range[0]) * 60) / Math.max(1, axisWidth))
    : niceTicks(range[0], range[1], Math.max(2, Math.floor(axisWidth / 90)));
  /** What a place on the axis is, said: on a folded axis, the place along training it stands for. */
  const placeText = (at: number) => axisText(kind, folded ? folded.unfold(at) : at);
  const drawn = layout.nodes.filter((placed) => placed.span[1] >= firstDrawn && placed.span[0] <= lastDrawn);

  // What each node is to the tree: an item of it, named, opened and closed by a click or a key, its branch focused.
  const nodeLook = (node: TreeNode, { index }: { index: number }): NodeLook => {
    const open = expanded.has(node.id);
    const selected = selecting ? selectedUnder(node) : 0;
    const name = nodeName(node, names);
    const label = [
      node.run !== null && levelOf(node) !== null ? `${name} (${node.run})` : name,
      node.children.length > 0 ? plural(node.runs.length, "run") : null,
      lockedWhy.get(node.id) ?? null,
      selected > 0 ? `${selected} selected` : null,
      scores ? scoreSaid(scores, node.runs) || null : null,
    ].filter(Boolean).join(", ");
    const inFocus = branch === node.id;
    const shut = lockedWhy.has(node.id);
    return {
      title: [node.run ?? `${name}: ${plural(node.runs.length, "run")}`, node.whole].filter(Boolean).join("\n"),
      mark: markOf(node), colour: selected > 0 ? LIT : undefined, after: countText(node) || undefined,
      chosen: inFocus, opacity: shut ? 0.55 : undefined,
      props: {
        role: "treeitem", "aria-level": node.depth + 1, "aria-label": label, "aria-selected": onBranch ? inFocus : undefined,
        "aria-expanded": node.children.length > 0 && !shut ? open : undefined, "data-node": index, "data-locked": shut || undefined,
        tabIndex: focus.node === node.id && focus.dot === null ? 0 : -1,
        onKeyDown: (event) => onTreeKey(event, node, index),
        onFocus: () => { if (focus.node !== node.id || focus.dot !== null) setFocus({ node: node.id, dot: null }); },
        onClick: () => { toggle(node); onBranch?.(node.children.length === 0 && inFocus ? null : node); setFocus({ node: node.id, dot: null }); },
        style: { cursor: "pointer", outline: "none" },
      },
    };
  };
  // What a row draws after the tree: a run's checkpoints on the axis of training, or a closed branch's strip.
  const rowOf = (node: TreeNode, { y }: { y: number }) => {
    const index = placedOf.get(node.id)!.index;
    const selected = selecting ? selectedUnder(node) : 0;
    // From where the tree ends on this row to where its actions or its checkpoints start.
    const leader = [lastX - pan + (node.depth === layout.depth ? reachOf(node) + 4 : 0), runActions && node.run !== null ? actionsX - 4 : axisStart - 6];
    const ends = (
      <>
        {leader[1]! - leader[0]! > 4 && (
          <line className={selected > 0 ? "tree-lit-line" : undefined} x1={leader[0]} x2={leader[1]} y1={y} y2={y}
            stroke="var(--tree-dim)" strokeDasharray="1 3" aria-hidden="true" />
        )}
        {selecting && selected > 0 && (
          <text x={selectedX} y={y + 4} fontSize={11} fill={LIT} aria-hidden="true">{selected}</text>
        )}
        {scores && <ScoreMark scores={scores} runs={node.runs} x={scoreX} y={y} />}
      </>
    );
    if (byStage && node.run === null) {
      // A closed branch: how many of its runs are done.
      const done = node.runs.filter((run) => byRun.get(run)?.progress?.state === "completed").length;
      return (
        <>
          {ends}
          <text className="tree-stage-said" x={selectedX} y={y + 4} fontSize={SAID_SIZE}>{done} of {plural(node.runs.length, "run")} done</text>
        </>
      );
    }
    if (byStage) {
      const progress = byRun.get(node.run!)?.progress;
      const said = progress?.stage?.said;
      return (
        <>
          {ends}
          <line className="tree-stage-track" x1={axisStart} x2={axisStart + axisWidth} y1={y} y2={y} aria-hidden="true" />
          {progress && (
            // Its line along the strip: its place as the iteration of a run of one.
            <RunProgressLine y={y} progress={{ ...progress, iteration: progress.stage?.position ?? null, total: 1 }}
              xOf={xOf} extent={[axisStart, axisStart + axisWidth]} />
          )}
          {progress && <RunStatusIcon run={node.run!} x={statusX} y={y} progress={progress} />}
          {said && (
            <text className="tree-stage-said" data-state={progress.state} x={selectedX} y={y + 4} fontSize={SAID_SIZE} aria-hidden="true">
              <title>{said}</title>
              {clip(said, fits(SAID_COLUMN - 20, SAID_SIZE, SANS_CHAR))}
            </text>
          )}
        </>
      );
    }
    if (node.run === null) {
      const counts = strips.get(node.id) ?? [];
      const most = Math.max(1, node.runs.length);
      return (
        <>
          {ends}
          <g aria-hidden="true">
            {counts.map((count, bin) => count > 0 && (
              <rect key={bin} x={axisStart + (bin / BINS) * axisWidth} y={y - 6} width={axisWidth / BINS + 0.5} height={12}
                fill="var(--mantine-color-gray-6)" fillOpacity={0.15 + 0.75 * (count / most)} />
            ))}
            {(selectedStrips.get(node.id) ?? []).map((count, bin) => count > 0 && (
              <rect key={`selected-${bin}`} className="tree-lit-bin" x={axisStart + (bin / BINS) * axisWidth} y={y - 6}
                width={axisWidth / BINS + 0.5} height={12} />
            ))}
          </g>
        </>
      );
    }
    const run = node.run;
    const progress = byRun.get(run)?.progress;
    // Folded: the run's own breaks, on a thin line through them and its checkpoints kept.
    const own = folded ? folded.foldsOf(run).filter(inRange) : [];
    const along = [...own.map((each) => xOf(each.at)), ...visibleDots(run).map((checkpoint) => xOf(axis.x(run, checkpoint.iteration)!))];
    return (
      <>
        {ends}
        {own.length > 0 && <line x1={Math.min(...along)} x2={Math.max(...along)} y1={y} y2={y} stroke="var(--mantine-color-gray-6)" aria-hidden="true" />}
        {progress && (
          <RunProgressLine y={y} progress={progress}
            xOf={(iteration) => xOf(axis.x(run, iteration) ?? 0)} extent={[axisStart, axisStart + axisWidth]} />
        )}
        {progress && <RunStatusIcon run={run} x={statusX} y={y} progress={progress} />}
        <LeafDots run={run} index={index} y={y} dots={visibleDots(run)}
          removed={removedOf(run, analysed, byRun, axis, range)}
          xOf={(checkpoint) => xOf(axis.x(run, checkpoint)!)} selecting={selecting} lit={lit} analysed={analysed} marks={marks} checkpointsLit={checkpointsLit}
          focused={focus.node === node.id ? focus.dot : null}
          onFocusDot={(dot) => setFocus({ node: node.id, dot })} onDotKey={(event, dot, key) => onDotKey(event, node, dot, key)}
          onFlip={flip} />
        {/* its breaks over its line (between its checkpoints, never on one) */}
        {own.map((each) => <FoldBreak key={each.at} x={xOf(each.at)} y={y} said={`${run}: ${foldText(each, kind)}`} cut />)}
      </>
    );
  };

  return (
    <Stack gap="xs" className="experiment-tree tree-diagram">
      <Group gap="sm" wrap="wrap">
        {!byStage && axis.unknownLength.length < runs.runs.length && (
          <SegmentedControl size="xs" value={kind} onChange={(value) => setKind(value as AxisKind)}
            aria-label="Place the checkpoints by"
            data={[{ value: "share", label: "fraction of training", disabled: Boolean(along?.shareRefused) }, { value: "iteration", label: "iteration" }]} />
        )}
        {along?.shareRefused && axis.unknownLength.length < runs.runs.length && (
          <Text size="xs" c="dimmed">not by fraction of training: {along.shareRefused}</Text>
        )}
        {!byStage && (
          <Box w={240}>
            <RangeSlider size="xs" min={0} max={1} step={0.005} minRange={MIN_SHOWN} value={shown} onChange={setShown}
              label={(value) => placeText(axis.low + value * (axis.high - axis.low))}
              thumbFromLabel="Show from" thumbToLabel="Show to" aria-label="Part of training shown" />
          </Box>
        )}
        {zoomed && <Button size="compact-xs" variant="light" onClick={() => setShown([0, 1])}>Show all of training</Button>}
        <Button size="compact-xs" variant="subtle" onClick={() => setExpanded(allExpanded(root))}>Expand all</Button>
        <Button size="compact-xs" variant="subtle" onClick={() => setExpanded(collapsed(root))}>Collapse all</Button>
        {order.length > 0 && <Button size="compact-xs" variant="subtle" onClick={() => reorder([])}>Default order</Button>}
        {chosen.hidden.map((level) => (
          <Button key={level} size="compact-xs" variant="default" tt="none" aria-label={`Show the ${every.names.get(level) ?? level} column`}
            title={`${level}: hidden in every tree. Click to split by it again`} onClick={() => chosen.show(level)}>
            + {every.names.get(level) ?? level}
          </Button>
        ))}
        <AddColumn offers={chosen.first} others={chosen.others} onAdd={chosen.show} label="Add column" title="Add column" heading="Add column"
          none="Every column is shown" onOpen={others.ask} more={others.reading} worded />
        {others.reader}
        {(selecting || marks) && <DotLegend analysed={Boolean(selecting?.selectable || analysed)} lit={checkpointsLit} unlisted={checkpointsLit && unselectable}
          others={!fold} selecting={Boolean(selecting)} marks={marks} />}
      </Group>
      <Text size="xs" c="dimmed">
        {plural(runs.runs.length, "run")}, split by the hyperparameters they differ in (drag a column's heading to reorder the split, click it for more, × hides a column).
        {held && beyond > 0 ? " Scroll sideways over the columns to see them all." : ""}
        {selecting ? ` Click a checkpoint to select it, drag to select a range (Alt: deselect)${selecting.selectable ? "; only analysed ones can be selected" : ""}.` : ""}
        {byStage ? " Each run's line is how far it is through its stages: what it sets up, what it runs, its wrap-up."
          : " Ctrl/⌘ + scroll zooms, or drag across the scale; scroll sideways to pan."}
        {!byStage && kind === "share" && axis.unknownLength.length > 0 && ` ${plural(axis.unknownLength.length, "run")} without a recorded length end at their last checkpoint.`}
        {withoutIteration > 0 && ` ${plural(withoutIteration, "checkpoint")} without an iteration cannot be placed.`}
      </Text>
      <Box ref={holder} pos="relative">
      <Box ref={box} className="tree-scroller" data-columns-scroll={(held && beyond > 0) || undefined} mah={LONG_LIST_HEIGHT} h={`min(${LONG_LIST_HEIGHT}, ${HEADER + drawingHeight + 12}px)`}
        style={{ overflow: "auto", position: "relative", userSelect: "none", WebkitUserSelect: "none" }}>
        <div style={{ width: width + (held ? beyond : 0) }}>
        <Box style={{ position: "sticky", top: 0, left: held ? 0 : undefined, zIndex: 1, background: "var(--tree-ground)", width }}>
          <svg ref={drawing} width={width} height={HEADER} role="group"
            aria-label={byStage ? "The stages of a run" : "The scale of training: drag across it to zoom in"}
            style={{ display: "block", touchAction: "none" }} onPointerDown={onScaleDown} onPointerMove={onScaleMove}
            onPointerUp={onScaleUp} onPointerCancel={() => { setZoomBand(null); levelDrag.cancel(); }}
            onDoubleClick={byStage ? undefined : () => setShown([0, 1])}>
            {!byStage && (
              <rect x={axisStart} y={0} width={axisWidth} height={HEADER} fill="transparent" style={{ cursor: "zoom-in" }}>
                <title>Drag across to show that part of training; double-click to show all of it</title>
              </rect>
            )}
            {zoomBand && Math.abs(zoomBand.x1 - zoomBand.x0) >= 4 && (
              <rect x={Math.min(zoomBand.x0, zoomBand.x1)} y={2} width={Math.abs(zoomBand.x1 - zoomBand.x0)} height={HEADER - 4}
                fill="var(--mantine-primary-color-light)" stroke="var(--mantine-primary-color-filled)" pointerEvents="none" />
            )}
            <Scrolling held={held} clip={`${clipped}-headings`} width={seenTo} top={0} height={HEADER} pan={pan}>
            <LevelHeadings headings={headings} drag={levelDrag} onMove={moveHeading} onRemove={chosen.hide} onOpen={menu.show}
              pointerX={(event) => event.clientX - (event.currentTarget.ownerSVGElement ?? event.currentTarget).getBoundingClientRect().left + pan} />
            {/* each column's width: a handle after it (not while a heading is dragged over them) */}
            {!levelDrag.now && layout.levels.map((level, depth) => level !== null && (
              <SvgResizeHandle key={`width ${level}`} className="tree-column-handle" x={columns.x[depth]! + widths[depth]! / 2 + LEVEL_GAP / 2} y={4}
                height={HEADER - 8} value={widths[depth]!} min={COLUMN_MIN} max={LABEL_MAX * 2}
                onChange={(width) => setColumnWidths({ ...columnWidths, [level]: Math.round(width) })}
                onReset={() => setColumnWidths(Object.fromEntries(Object.entries(columnWidths).filter(([key]) => key !== level)))}
                label={`Width of the ${headingOf(level)} column`} />
            ))}
            </Scrolling>
            {/* by stage: each milestone named from its mark, cut to its part (whole, and what it is made of, on hover) */}
            {byStage && stages.strip && milestones.map((milestone, index) => (
              <g key={`${milestone.label} ${index}`} className="tree-stage-name" data-kind={milestone.kind}>
                <title>{milestone.members.length > 0 ? `${milestone.label}: ${milestone.members.join(" › ")}` : milestone.label}</title>
                <line x1={xOf(milestone.from)} x2={xOf(milestone.from)} y1={HEADER - 6} y2={HEADER} stroke="var(--mantine-color-gray-5)" />
                <text x={xOf(milestone.from) + 2} y={HEADER - 10} fontSize={STAGE_SIZE} fill="var(--mantine-color-dimmed)">
                  {clip(milestone.label, fits((milestone.to - milestone.from) * axisWidth - 6, STAGE_SIZE))}
                </text>
              </g>
            ))}
            {!byStage && ticks.map((tick) => (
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
            {/* the headings of what is after the checkpoints, written as the levels' are */}
            {statusColumn > 0 && <text x={statusX} y={HEADING_BASELINE} textAnchor="middle" fontSize={HEADING_SIZE} fontWeight={700} fill="var(--tree-heading)">status</text>}
            {scores && (
              <text x={scoreX} y={HEADING_BASELINE} fontSize={HEADING_SIZE} fontWeight={700} fill="var(--tree-heading)">
                <title>{scores.said}</title>score
              </text>
            )}
            {selecting && <text x={selectedX} y={HEADING_BASELINE} fontSize={HEADING_SIZE} fontWeight={700} fill="var(--tree-heading)">selected</text>}
            {byStage && <text x={selectedX} y={HEADING_BASELINE} fontSize={HEADING_SIZE} fontWeight={700} fill="var(--tree-heading)">now</text>}
          </svg>
        </Box>
        <svg width={width} height={drawingHeight} style={{ display: "block", position: held ? "sticky" : undefined, left: held ? 0 : undefined, touchAction: "none", userSelect: "none" }}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => setBand(null)}>
          <g transform={`translate(0 ${rowsTop})`}>
          {/* tick lines down the axis */}
          {ticks.map((tick) => (
            <line key={tick} x1={xOf(tick)} x2={xOf(tick)} y1={firstDrawn * ROW} y2={(lastDrawn + 1) * ROW}
              stroke="var(--mantine-color-default-border)" strokeDasharray="2 4" />
          ))}
          <Scrolling held={held} clip={`${clipped}-columns`} width={seenTo} top={-rowsTop} height={drawingHeight} pan={pan}>
          <TreeBody layout={layout} columns={columns} drawn={[firstDrawn, lastDrawn]} view={[topRow, bottomRow]}
            lines={[-rowsTop, drawingHeight - rowsTop]} colour={LIT} label={labelText} fit={fitLabel(checkpointNames)}
            // The branches to what is selected are lit, back to the launch.
            branch={(node) => (selecting && selectedUnder(node) > 0 ? { colour: LIT, strong: true, className: "tree-lit-wires" } : {})}
            node={nodeLook} nodes={{ role: "tree", "aria-label": `The runs of ${runs.name}` }} />
          </Scrolling>
          {held && beyond > 0 && <line x1={seenTo} x2={seenTo} y1={-rowsTop} y2={drawingHeight - rowsTop} stroke="var(--tree-column)" aria-hidden="true" />}
          {layout.rows.slice(firstDrawn, lastDrawn + 1).map((node, offset) => (
            <g key={node.id}>{rowOf(node, { y: rowMiddle(firstDrawn + offset) })}</g>
          ))}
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
        </div>
      </Box>
      <ColumnMenu open={menuOf} name={menuOf ? headingOf(menuOf.level) : ""} levels={shownLevels}
        sides={comparing && menuOf ? runsByValue(runs, menuOf.level) : null} onMove={moveHeading} onHide={chosen.hide} onClose={menu.close} />
      </Box>
    </Stack>
  );
}

/** The part of the drawing the tree's columns are in: where the row's end is `held`, no further than it (`width`), and
 * moved by as much as they are scrolled (`pan`). */
function Scrolling({ held, clip: id, width, top, height, pan, children }: {
  held: boolean; clip: string; width: number; top: number; height: number; pan: number; children: ReactNode;
}) {
  if (!held) return <>{children}</>;
  return (
    <>
      <clipPath id={id}><rect x={0} y={top} width={Math.max(0, width)} height={height} /></clipPath>
      <g clipPath={`url(#${id})`}><g transform={`translate(${-pan} 0)`}>{children}</g></g>
    </>
  );
}

/** A side per value of `level` among the tree's runs: the experiments of each, named by the column and the value. */
function runsByValue(made: TreeRuns, level: string): ColumnSide[] {
  const root = experimentTree(made, [level]);
  return root.children.filter((node) => node.level === level).flatMap((node) => {
    const targets = [...new Set(node.runs.flatMap((run) => made.experimentOf?.(run) ?? []))];
    return targets.length > 0 ? [{ name: nodeName(node, made.names), targets }] : [];
  });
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
function DotLegend({ analysed, lit, unlisted, others, selecting, marks }: {
  analysed: boolean; lit: boolean; unlisted: boolean; others: boolean; selecting: boolean; marks?: ReadonlyMap<string, CheckpointMark>;
}) {
  const entries: [DotKind, string, number | undefined][] = [
    ...(others ? [["checkpoint", "checkpoint", undefined] as [DotKind, string, undefined]] : []),
    // Only the checkpoints being analysed are drawn, none of them with results to select yet: a plain one's has ended.
    ...(!others && marks && !analysed ? [["checkpoint", "done", undefined] as [DotKind, string, undefined]] : []),
    ...(analysed ? [["analysed", "analysed", undefined] as [DotKind, string, undefined]] : []),
    ...(selecting ? [["selected", "selected", undefined] as [DotKind, string, undefined]] : []),
    ...(unlisted ? [["checkpoint", "not listed yet", 0.35] as [DotKind, string, number]] : []),
  ];
  // The marks the tree has, in the order an analysis goes through them.
  const marked = (Object.keys(MARK_NAMES) as MarkState[]).filter((state) => [...(marks?.values() ?? [])].some((mark) => mark.state === state));
  return (
    <Group gap={10} ml="auto" role="list" aria-label="What the dots are" wrap="nowrap">
      {marked.map((state) => (
        <Group key={state} gap={4} wrap="nowrap" role="listitem">
          <svg width={12} height={12} aria-hidden="true"><MarkGlyph state={state} x={6} y={6} radius={DOT} /></svg>
          <Text size="xs" c="dimmed">{MARK_NAMES[state]}</Text>
        </Group>
      ))}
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
function LeafDots({ run, index, y, dots, removed, xOf, selecting, lit, analysed, marks, checkpointsLit, focused, onFocusDot, onDotKey, onFlip }: {
  run: string;
  index: number;
  y: number;
  dots: Checkpoint[];
  removed: number[];
  xOf: (iteration: number) => number;
  selecting?: Selecting;
  lit?: ReadonlySet<string>;
  analysed?: ReadonlyMap<string, string[]>;
  marks?: ReadonlyMap<string, CheckpointMark>;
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
      selectable: canSelect(selecting, key), analysed: isAnalysed(selecting, analysed, key), mark: marks?.get(key) };
  });
  const kept = new Map<number, (typeof placed)[number]>();
  for (const item of placed) {
    const slot = Math.round(item.x / DOT_SPACING);
    const there = kept.get(slot);
    const rank = (candidate: typeof item) => Number(candidate.selected) * 2 + Number(candidate.lit || candidate.selectable || candidate.mark !== undefined)
      + (candidate.dot === focused ? 4 : 0);
    if (!there || rank(item) > rank(there)) kept.set(slot, item);
  }
  const first = placed[0];
  const last = placed.at(-1);
  // Dots as far apart as they are here: rings when there is room, smaller filled dots when crowded.
  const spacing = placed.length > 1 ? (last!.x - first!.x) / (placed.length - 1) : RING_SPACING;
  const { dense, radius } = dotSize(spacing);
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
          aria-label={item.selectable ? `Select ${run} at ${item.checkpoint.iteration}`
            : `${run} at ${item.checkpoint.iteration}${item.mark ? `, its analysis ${MARK_NAMES[item.mark.state]}` : ""}`}
          tabIndex={selecting ? (focused === item.dot ? 0 : -1) : undefined}
          onClick={item.selectable ? (event) => { event.stopPropagation(); onFlip(item.key); onFocusDot(item.dot); } : undefined}
          onKeyDown={selecting ? (event) => onDotKey(event, item.dot, item.key) : undefined}
          opacity={selecting?.selectable && !item.selectable && !item.mark ? 0.35 : undefined}
          style={{ cursor: item.selectable ? "pointer" : undefined, outline: "none" }}>
          <title>{dotTitle(run, item.checkpoint, analysed?.get(item.key))}{item.mark ? `\n${item.mark.said}` : ""}</title>
          {/* a wider target than the dot */}
          <circle cx={item.x} cy={y} r={Math.max(radius + 3, Math.min(8, spacing / 2))} fill="transparent" />
          {item.lit && <circle cx={item.x} cy={y} r={radius + 3} fill="var(--mantine-color-yellow-filled)" fillOpacity={0.55} />}
          {item.selected && (
            <>
              <circle className="tree-halo" cx={item.x} cy={y} r={radius + 5} />
              <circle className="tree-ring" cx={item.x} cy={y} r={radius + 3} />
            </>
          )}
          {item.mark && !item.selected
            ? <MarkGlyph state={item.mark.state} x={item.x} y={y} radius={Math.max(radius, 3)} />
            : <Dot kind={item.selected ? "selected" : item.analysed ? "analysed" : "checkpoint"} lit={checkpointsLit} dense={dense}
                x={item.x} y={y} radius={item.selected ? radius + 1.5 : radius} />}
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
