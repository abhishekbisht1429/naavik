/** A tree drawn from its layout, in the one look every tree of the app has (the mission overview's): a faint line
 * down each level's column, a curved branch from each node to each of its children (one that matters thicker, over
 * a glow), the root a ring with its name left of it, every other node a dot with its value above it, and a straight
 * line on from a row that ends before the last column, a small dot at each column it crosses. What differs between
 * its users is passed in: a node's label, how its branch looks, its own attributes (what it is called, what a click
 * or a key does), its mark, and what its row draws after the last column (a run's checkpoints; a configuration's
 * score). Its rows may go on past the last column, each a branch on to where they end (`end`: a mark beside the tree,
 * held where it is as the tree scrolls, `folding`). Only the rows asked for are drawn (`drawn`: a long tree draws what is in view). */

import { type ReactNode, type SVGProps, useId } from "react";

import { glowStrokes, Halo } from "../glow";
import { branchPath, foldsAlong, foldsAt } from "./folding";
import { clip, fits, LABEL_SIZE, MONO, NODE_RADIUS, ROOT_RADIUS, ROOT_SIZE, rootNameEnd, rowMiddle, textWidth, type TreeColumns } from "./frame";
import { labelRow, type Placed, type TreeLayout, type TreeNode } from "./layout";

/** How the branch to a node is drawn. */
export interface BranchLook {
  /** Its colour (left out: the look's own). */
  colour?: string;
  /** Thicker, over a glow: on the path that matters (to the best; to what is selected). */
  strong?: boolean;
  /** How much of it shows (left out: the look's own; less for one faded). */
  opacity?: number;
  /** A class for a strong one's group (what finds or styles it). */
  className?: string;
}

/** A node's mark: a dot; a closed branch's ring with a plus; a ring left shut; a leaf's ring; or none (its row draws
 * its own, larger: its label sits higher). */
export type NodeMark = "dot" | "closed" | "locked" | "ring" | "none";

/** What its user says of a node. */
export interface NodeLook {
  /** Its group's own attributes: its role, its name, what a click or a key does. One with `onClick` has a box
   * behind it (what is clicked; where the keyboard is). */
  props?: SVGProps<SVGGElement> & { [data: `data-${string}`]: unknown };
  /** Said on hover. */
  title?: string;
  mark?: NodeMark;
  /** Its mark's colour (left out: the look's ink). */
  colour?: string;
  /** Said after it on its row (a closed branch's count). */
  after?: string;
  /** Its box lit: the one chosen. */
  chosen?: boolean;
  /** How much of it shows (left out: all). */
  opacity?: number;
}

/** Where a node is drawn: its place in the layout's order, its mark's centre, and whether it is a row. */
export interface NodePlace { index: number; x: number; y: number; row: boolean }

export interface TreeBodyProps {
  layout: TreeLayout;
  columns: TreeColumns;
  /** The first row's top down the drawing (left out: 0). */
  top?: number;
  /** Where every row ends past the last column, across the drawing: its branch runs on to there (left out: at the
   * last column). What is drawn is then marked for its columns to fold before it (`foldTree`). */
  end?: number;
  /** The rows drawn, [first, last] (left out: all). */
  drawn?: readonly [number, number];
  /** The rows in view, [top, bottom]: a parent's label stays among them while its children are (left out: where it is). */
  view?: readonly [number, number];
  /** Where the column lines start and end down the drawing. */
  lines: readonly [number, number];
  /** The root's colour. */
  colour: string;
  /** A node's label, whole (null: none). */
  label: (node: TreeNode) => string | null;
  /** A label made to fit so many characters (left out: cut at the end). */
  fit?: (text: string, characters: number) => string;
  branch?: (node: TreeNode) => BranchLook;
  node?: (node: TreeNode, at: NodePlace) => NodeLook;
  /** What a row draws, from the last column's line on, at its middle. */
  row?: (node: TreeNode, at: { row: number; x: number; y: number }) => ReactNode;
  /** The attributes of the group its nodes are in (a tree's role and name). */
  nodes?: SVGProps<SVGGElement>;
}

/** How far above its mark's centre a node's label is written. */
const LIFT: Record<NodeMark, number> = { dot: 8, ring: 10, closed: 11, locked: 11, none: 14 };
/** How far a mark reaches from its centre: what is said after it starts past it. */
const REACH: Record<NodeMark, number> = { dot: NODE_RADIUS, ring: 4.5, closed: 6, locked: 6, none: 10 };
/** Between a mark and what is said after it. */
const AFTER_GAP = 6;
/** How far a node reaches right of its column's line: its mark (the root's ring: `root`), and what is said after it. */
export function nodeReach(look: Pick<NodeLook, "mark" | "after">, root = false): number {
  return (root ? ROOT_RADIUS : REACH[look.mark ?? "dot"]) + (look.after ? AFTER_GAP + textWidth(look.after, LABEL_SIZE) + 4 : 0);
}

const PLAIN: BranchLook = {};
const DOT: NodeLook = {};

export function TreeBody({ layout, columns, top = 0, end, drawn, view, lines, colour, label, fit = clip, branch, node: lookOf, row, nodes }: TreeBodyProps) {
  const halo = useId();
  const last = columns.x.length - 1;
  const [first, final] = drawn ?? [0, layout.rows.length - 1];
  const x = (depth: number) => columns.x[Math.min(depth, last)]!;
  const folds = end !== undefined;
  const at = (depth: number) => (folds ? foldsAt(Math.min(depth, last)) : {});
  const y = (placed: Placed) => rowMiddle(view ? labelRow(placed, view[0], view[1]) : placed.y, top);
  const shown = layout.nodes.map((placed, index) => ({ placed, index }))
    .filter(({ placed }) => placed.span[1] >= first && placed.span[0] <= final);
  const byId = new Map(layout.nodes.map((placed) => [placed.node.id, placed]));
  const parentOf = new Map(layout.nodes.flatMap(({ node }) => node.children.map((child) => [child.id, node.id] as const)));
  const isRow = ({ node, span }: Placed) => span[0] === span[1] && layout.rows[span[0]] === node;
  const looks = new Map(shown.map(({ placed, index }) => [placed.node.id,
    lookOf?.(placed.node, { index, x: x(placed.node.depth), y: y(placed), row: isRow(placed) }) ?? DOT]));
  /** Where a node ends: its mark's edge, or that of what is said after it. */
  const afterEnd = (placed: Placed) => x(placed.node.depth) + nodeReach(looks.get(placed.node.id)!, placed.node.depth === 0);
  const branches = shown.flatMap(({ placed }) => {
    const parentId = parentOf.get(placed.node.id);
    if (parentId === undefined) return [];
    const parent = byId.get(parentId)!;
    const [from, to] = [Math.min(parent.node.depth, last), Math.min(placed.node.depth, last)];
    const [y0, y1] = [y(parent), y(placed)];
    const look = branch?.(placed.node) ?? PLAIN;
    return [
      { id: placed.node.id, look, d: branchPath(x(from), y0, x(to), y1), along: folds ? foldsAlong(from, to, y0, y1) : {} },
      // And on from a row's node at the last column to where the rows end.
      ...(folds && to === last && isRow(placed)
        ? [{ id: `${placed.node.id}-end`, look, d: branchPath(x(last), y1, end, y1), along: foldsAlong(last, last + 1, y1, y1) }] : []),
    ];
  });

  return (
    <>
      {/* Each level's column: a faint line down it. */}
      {layout.levels.map((level, depth) => level !== null && depth <= last && (
        <line key={`column-${depth}`} {...at(depth)} className="tree-column" x1={x(depth)} x2={x(depth)} y1={lines[0]} y2={lines[1]} stroke="var(--tree-column)" strokeWidth={1} />
      ))}
      <g fill="none" aria-hidden="true">
        {/* The branches: from each node to each of its children; those that matter over the others. */}
        {branches.filter(({ look }) => !look.strong).map(({ id, look, d, along }) => (
          <path key={id} d={d} {...along} stroke={look.colour ?? "var(--tree-branch)"} strokeWidth={1.4} strokeOpacity={look.opacity ?? 0.6} />
        ))}
        {branches.filter(({ look }) => look.strong).map(({ id, look, d, along }) => (
          <g key={id} className={look.className}>
            {glowStrokes(2.8, look.opacity ?? 0.95).map((glow) => <path key={glow.strokeWidth} d={d} {...along} stroke={look.colour ?? "var(--tree-branch)"} {...glow} />)}
            <path d={d} {...along} stroke={look.colour ?? "var(--tree-branch)"} strokeWidth={2.8} strokeOpacity={look.opacity ?? 0.95} />
          </g>
        ))}
        {/* A row that ends before the last column: a straight line on to it, a small dot at each column crossed. */}
        {shown.filter(({ placed }) => isRow(placed) && placed.node.depth < last).map(({ placed }) => {
          const look = branch?.(placed.node) ?? PLAIN;
          const middle = y(placed);
          const starts = afterEnd(placed);
          return (
            <g key={`on-${placed.node.id}`} opacity={look.opacity ?? 0.55}>
              <line x1={starts} x2={end ?? x(last)} y1={middle} y2={middle}
                {...(folds ? foldsAlong(placed.node.depth, last + 1, middle, middle, starts - x(placed.node.depth)) : {})} stroke={look.colour ?? "var(--tree-branch)"} strokeWidth={look.strong ? 2.4 : 1.2} />
              {Array.from({ length: last - placed.node.depth - (folds ? 0 : 1) }, (_, step) => placed.node.depth + step + 1)
                .filter((crossed) => x(crossed) > starts)
                .map((crossed) => <circle key={crossed} {...at(crossed)} cx={x(crossed)} cy={middle} r={1.6} fill="var(--tree-crossing)" />)}
            </g>
          );
        })}
      </g>
      {row && layout.rows.slice(first, final + 1).map((node, offset) => (
        <g key={`row-${node.id}`}>{row(node, { row: first + offset, x: x(last), y: rowMiddle(first + offset, top) })}</g>
      ))}
      <g {...nodes}>
        {shown.map(({ placed }) => {
          const { node } = placed;
          const look = looks.get(node.id)!;
          const [cx, cy] = [x(node.depth), y(placed)];
          const whole = label(node);
          const isRoot = node.depth === 0;
          const mark = look.mark ?? "dot";
          const ink = look.colour ?? "var(--tree-ink)";
          const text = whole === null ? null
            : fit(whole, fits(columns.room[Math.min(node.depth, last)]!, isRoot ? ROOT_SIZE : LABEL_SIZE));
          const wide = text === null ? 0 : textWidth(text, isRoot ? ROOT_SIZE : LABEL_SIZE);
          const reach = isRoot ? ROOT_RADIUS : REACH[mark];
          // The box behind one that is clicked: round its mark, its label and what is said after it.
          const half = Math.max(wide / 2, reach);
          const above = text === null ? reach + 3 : LIFT[mark] + LABEL_SIZE;
          const box = isRoot
            ? { x: rootNameEnd(columns) - wide - 4, y: cy - 13, width: afterEnd(placed) - rootNameEnd(columns) + wide + 8, height: 26 }
            : { x: cx - half - 4, y: cy - above, width: Math.max(cx + half, afterEnd(placed)) - (cx - half) + 8, height: above + reach + 3 };
          return (
            <g key={node.id} {...at(node.depth)} {...look.props} className={["tree-node", look.props?.className].filter(Boolean).join(" ")} opacity={look.opacity}>
              {look.title !== undefined && <title>{look.title}</title>}
              {look.props?.onClick && <rect className="node-box" data-chosen={look.chosen || undefined} {...box} rx={5} fill="transparent" />}
              {isRoot ? (
                <>
                  <Halo id={`${halo}-root`} cx={cx} cy={cy} r={ROOT_RADIUS + 1} spread={7} colour={colour} opacity={0.35} />
                  <circle cx={cx} cy={cy} r={ROOT_RADIUS} fill="var(--tree-ground)" stroke={colour} strokeWidth={2.2} />
                  {mark === "closed" && <Plus cx={cx} cy={cy} size={4} stroke={colour} />}
                  {text !== null && (
                    <text x={rootNameEnd(columns)} y={cy + 4} fontSize={ROOT_SIZE} fill={colour} fontFamily={MONO} fontWeight={700} textAnchor="end">{text}</text>
                  )}
                </>
              ) : (
                <>
                  {mark === "dot" && <circle cx={cx} cy={cy} r={NODE_RADIUS} fill={ink} />}
                  {mark === "ring" && <circle cx={cx} cy={cy} r={4.5} fill="var(--tree-ground)" stroke={ink} strokeWidth={1.6} />}
                  {mark === "closed" && (
                    <>
                      <circle cx={cx} cy={cy} r={6} fill="var(--tree-ground)" stroke={ink} strokeWidth={1.4} />
                      <Plus cx={cx} cy={cy} size={3} stroke={ink} />
                    </>
                  )}
                  {mark === "locked" && <circle cx={cx} cy={cy} r={6} fill="var(--tree-ground)" stroke="var(--tree-dim)" strokeWidth={1.4} strokeDasharray="2.5 2" />}
                  {text !== null && (
                    <text x={cx} y={cy - LIFT[mark]} fontSize={LABEL_SIZE} fill="var(--tree-ink)" textAnchor="middle" fontFamily={MONO}>{text}</text>
                  )}
                </>
              )}
              {look.after && (
                <text x={cx + reach + AFTER_GAP} y={cy + 3.5} fontSize={LABEL_SIZE} fill="var(--tree-dim)" fontFamily={MONO}>{look.after}</text>
              )}
            </g>
          );
        })}
      </g>
    </>
  );
}

/** A plus in a closed branch's mark: it opens. */
function Plus({ cx, cy, size, stroke }: { cx: number; cy: number; size: number; stroke: string }) {
  return <path d={`M${cx - size},${cy} H${cx + size} M${cx},${cy - size} V${cy + size}`} stroke={stroke} strokeWidth={1.4} strokeLinecap="round" fill="none" />;
}
