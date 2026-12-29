/** Mission files against mission files, first on the page: what the files say, as a tree (the app's tree: `ui/tree`,
 * with its zoom, its headings' row held at the top and its own scroll box), a column per kind (the jobs, their
 * recipes, the settings), and on each setting's row what every side says of it, a column per side in its colour.
 * What the sides say alike is folded (`planTree`); a branch clicked opens or folds. Under it, folded: the two
 * texts' difference. */

import { useCallback, useMemo, useState } from "react";

import { useDomainPost } from "../../../api/hooks";
import { useSettledWidth } from "../../../ui/settledWidth";
import { useSvgZoom, ZoomButtons } from "../../../ui/svgZoom";
import { BAND_PAD, fits, HEADER, HEADING_BASELINE, HEADING_SIZE, MONO, ROW, SANS_CHAR, type TreeColumns } from "../../../ui/tree/frame";
import { type TreeNode, treeLayout } from "../../../ui/tree/layout";
import { HeldGround } from "../../../ui/tree/LevelHeadings";
import { TreeBody } from "../../../ui/tree/TreeBody";
import "../../../ui/tree/tree.css";
import { useScreenHeight } from "../../../ui/useFillHeight";
import { plural } from "../../missions/describe";
import { shortText, valueText } from "../overview/overview";
import type { LayoutProps } from "../overview/sidesLayouts";
import { sidesQuery } from "../sides";
import type { PlanLine, PlansCompared } from "./plans";
import { TextFold } from "./PlansLinedUp";
import { lineDiffers, planTree, type PlanTree } from "./planTree";
import "./plans.css";

const DIM = "#7f8bb0";
const LEFT = 120;
/** Where the zoom's buttons over the headings' row end. */
const BUTTONS_END = 96;
const COLUMN = [84, 150] as const;
/** The settings' column at its widest: a setting is called by its whole path ("base.engine_options.seed"). */
const SETTINGS_MOST = 280;
/** A side's column of values: never narrower. */
const CELL_LEAST = 130;
/** Between the last column's label and the sides' values. */
const BEFORE_CELLS = 14;

/** The tree's columns in `room` px: the jobs' and recipes' of one width, the last (the settings') as wide as is left. */
function filesColumns(depth: number, room: number, lastIsSettings: boolean): TreeColumns {
  const column = Math.max(COLUMN[0], Math.min(COLUMN[1], (room - BEFORE_CELLS) / (depth + 0.5)));
  // Used: a column each to the last line, then half the last's own band after it.
  const left = depth === 1 ? (room - BEFORE_CELLS) / 1.5 : room - BEFORE_CELLS - (depth - 0.5) * column;
  const last = lastIsSettings ? Math.max(column, Math.min(SETTINGS_MOST, left)) : column;
  const widths = Array.from({ length: depth + 1 }, (_, at) => (at === depth ? last : column));
  const x = [LEFT];
  for (let at = 1; at <= depth; at += 1) x.push(x[at - 1]! + (at === 1 ? widths[1]! : (widths[at - 1]! + widths[at]!) / 2));
  return { x, room: widths.map((width, at) => (at === 0 ? LEFT - 21 : width - BAND_PAD)) };
}
/** Of the page's height, how much the files' tree takes at most: the runs' tree under it stays in sight. */
const OF_SCREEN = 0.45;

export function MissionFilesTree({ read, asked }: LayoutProps) {
  const { answer, labels, colours, focus, picked } = read;
  // Asked of the same sides and baseline; not by the outcome (what the files say is the same whatever the runs
  // are scored by: another outcome chosen reads them no more).
  const plans = useDomainPost("/api/v1/comparisons/plans", sidesQuery(picked, asked.baseline, null));
  // The answer for the sides read now (not one kept while the next is read).
  const found = plans.data && plans.data.baseline === answer.baseline && plans.data.sides.length === answer.sides.length
    && plans.data.sides.every((name, index) => name === answer.sides[index]!.name) ? plans.data : null;
  // The sides with a plan, the baseline first.
  const order = useMemo(() => (found ? [answer.baseline, ...found.sides.map((_, side) => side).filter((side) => side !== answer.baseline)]
    .filter((side) => Boolean(found.read_from[side])) : []), [found, answer.baseline]);
  const without = found ? found.sides.map((_, side) => side).filter((side) => !found.read_from[side]) : [];
  const [opened, setOpened] = useState<ReadonlyMap<string, boolean>>(new Map());
  const tree = useMemo(() => (found && order.length > 1 ? planTree(found.lines, order, "mission files", opened) : null), [found, order, opened]);
  const toggle = useCallback((id: string, open: boolean) => setOpened((before) => new Map(before).set(id, open)), []);
  // The two whose texts are compared: the baseline and the side in focus (else the first other with a plan).
  const other = order.includes(focus) && focus !== answer.baseline ? focus : order[1];

  return (
    <section className="mo-panel pl-plans" aria-label="The mission files">
      <div className="mo-panel-head">
        <span className="mo-title">Mission files</span>
        <span className="mo-note" style={{ flex: 1 }} aria-label="How much differs">
          {tree ? (tree.differing ? `${tree.differing} of ${plural(tree.lines, "line")} said differently · the rest folded` : `${plural(tree.lines, "line")}, all said alike`) : ""}
        </span>
      </div>
      {!found && !plans.error && <div className="mo-dim pl-quiet">reading the mission files…</div>}
      {!found && plans.error && <div className="mo-dim pl-quiet" role="alert">The mission files cannot be read: {plans.error.message}</div>}
      {found && !tree && <div className="mo-dim pl-quiet" aria-label="No two mission files to compare">There are not two mission files to compare.</div>}
      {found && tree && <FilesDrawing plans={found} tree={tree} order={order} labels={labels} colours={colours} baseline={answer.baseline} onToggle={toggle} />}
      {found && without.length > 0 && (
        <div className="mo-dim pl-quiet" aria-label="Sides without a mission file">
          {without.map((side, at) => <span key={side}>{at ? "; " : ""}{labels[side]}: {found.no_plan[side] ?? "no plan to compare"}</span>)}
        </div>
      )}
      {found && tree && other !== undefined && (
        <TextFold left={found.read_from[answer.baseline]!} right={found.read_from[other]!} names={[labels[answer.baseline]!, labels[other]!]} />
      )}
    </section>
  );
}

function FilesDrawing({ plans, tree, order, labels, colours, baseline, onToggle }: {
  plans: PlansCompared; tree: PlanTree; order: readonly number[]; labels: readonly string[]; colours: readonly string[]; baseline: number;
  onToggle: (id: string, open: boolean) => void;
}) {
  const { ref: boxWidth, width: measured } = useSettledWidth();
  const [holder, setHolder] = useState<HTMLElement | null>(null);
  const screen = useScreenHeight(holder);
  const width = Math.max(480, measured || 900);
  const layout = useMemo(() => treeLayout(tree.root, tree.expanded), [tree]);
  const depth = Math.max(1, layout.depth);
  // The tree's columns as wide as leaves each side a column of values; the sides share what is after them.
  const forTree = width - LEFT - order.length * CELL_LEAST - 12;
  const lastIsSettings = tree.columns[depth] === "setting";
  const columns = useMemo(() => filesColumns(depth, forTree, lastIsSettings), [depth, forTree, lastIsSettings]);
  const cellsX = columns.x[depth]! + (columns.room[depth]! + BAND_PAD) / 2 + BEFORE_CELLS;
  const cell = Math.max(CELL_LEAST, (width - cellsX - 12) / order.length);
  const height = HEADER + layout.rows.length * ROW + 10;
  const shown = screen === null ? height : Math.min(height, Math.max(200, Math.round(screen * OF_SCREEN)));
  const zoomed = useSvgZoom(width, height, undefined, { height: shown });
  const { scroller } = zoomed;
  const boxed = useCallback((element: HTMLElement | null) => { boxWidth(element); scroller(element); }, [boxWidth, scroller]);
  const room = fits(cell - 14, 11, 0.62);
  // What stands in each column, over it: one kind each (the jobs, the recipes, the settings).
  const headings = tree.columns.slice(0, depth + 1);
  const lineOf = new Map<string, PlanLine>(plans.lines.map((line) => [JSON.stringify(line.path), line]));

  // What a row says after its branch: a line's value on every side; a folded branch's count.
  const row = (node: TreeNode, { y }: { y: number }) => {
    const of = tree.of.get(node.id);
    const from = columns.x[Math.min(node.depth, depth)]! + 12;
    const leader = <line x1={from} x2={cellsX - 10} y1={y} y2={y} stroke="var(--tree-column)" strokeWidth={1} strokeDasharray="1 4" />;
    if (!of) return null;
    const line = "row" in of ? of.row.line ?? lineOf.get(of.row.key) ?? null : null;
    if ("alike" in of || node.children.length > 0 || !line) {
      const says = "alike" in of ? (of.open ? "" : `${plural(of.alike, "line")}, said alike in every file`) : of.differing ? `${of.differing} of ${plural(of.lines, "line")} said differently` : `${plural(of.lines, "line")}, said alike in every file`;
      return <g>{leader}<text x={cellsX} y={y + 4} fontSize={11} fill={DIM} fontFamily={MONO}>{says}</text></g>;
    }
    const differs = lineDiffers(line, order);
    const agrees = (side: number) => line.groups.some((group) => group.includes(side) && group.includes(baseline));
    const said = (side: number) => (line.values[side]?.present ? valueText(line.values[side]!.value) : "—");
    return (
      <g aria-label={`${node.label}: ${order.map((side) => `${labels[side]} ${said(side)}`).join(" · ")}`} data-differs={differs || undefined}>
        {leader}
        {order.map((side, place) => {
          const present = line.values[side]?.present ?? false;
          const whole = said(side);
          return (
            <text key={side} x={cellsX + place * cell} y={y + 4} fontSize={11} fontFamily={MONO} fontWeight={differs && present ? 700 : 400}
              fill={!differs || !present ? DIM : side === baseline || agrees(side) ? "#dfe6ff" : colours[side]}>
              <title>{`${labels[side]}: ${present ? whole : "says nothing of it"}`}</title>
              {shortText(whole, room)}
            </text>
          );
        })}
      </g>
    );
  };

  return (
    <div ref={setHolder} className="tree-diagram" data-dark style={{ position: "relative", width: "100%" }}>
      <div ref={boxed} className="tree-scroller" style={{ height: shown, overflowX: "hidden", overflowY: "auto", scrollbarGutter: "stable" }}>
        <div>
          <svg ref={zoomed.ref} width={width} height={shown} role="img" aria-label="Mission files as a tree"
            style={{ display: "block", position: "sticky", top: 0, cursor: zoomed.zoomed ? "grab" : undefined }}>
            <g transform={zoomed.transform} ref={zoomed.group}>
              <TreeBody layout={layout} columns={columns} top={HEADER} lines={[HEADER - 4, height - 6]} colour="#8fa3e0"
                label={(node) => node.label} fit={shortText} row={row}
                node={(node) => {
                  if (node.depth === 0) return { title: "What the mission files say" };
                  const of = tree.of.get(node.id);
                  const alike = of !== undefined && ("alike" in of || of.differing === 0);
                  const group = of !== undefined && "alike" in of ? of : null;
                  if (node.children.length === 0 && !group) return { title: node.label, opacity: alike ? 0.6 : undefined };
                  // A branch, or what is alike of one kind under one: open, or folded.
                  const open = group ? group.open : tree.expanded.has(node.id);
                  return {
                    title: `${node.label} · ${open ? "click to fold" : "click to open"}`, mark: open ? "ring" : "closed", opacity: alike ? 0.75 : undefined,
                    props: {
                      role: "button", tabIndex: 0, "aria-expanded": open, "aria-label": `${node.label}${open ? "" : ", folded"}`, "data-no-pan": "",
                      style: { cursor: "pointer", outline: "none" }, onClick: () => onToggle(node.id, !open),
                      onKeyDown: (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onToggle(node.id, !open); } },
                    },
                  };
                }} />
            </g>
            {/* Held at the top: each side over its column of values, in its colour. */}
            <g ref={zoomed.pinned} data-pinned>
              <rect x={0} y={0} width={width} height={HEADER - 4} fill="var(--tree-ground)" />
              {headings.map((name, at) => (at === 0 || !name ? null : (
                <g key={`column-${at}`} {...zoomed.pin(columns.x[at]!)} aria-label={`Column ${name}`}>
                  <text x={columns.x[at]} y={HEADING_BASELINE} textAnchor="middle" fontSize={HEADING_SIZE} fontWeight={700} fill="var(--tree-heading)">
                    <title>{`What stands in this column: ${name}`}</title>
                    {shortText(name, fits(columns.room[at]!, HEADING_SIZE, SANS_CHAR))}
                  </text>
                </g>
              )))}
              {order.map((side, place) => (
                <g key={side} {...zoomed.pin(cellsX + place * cell)} aria-label={`Side ${labels[side]}${side === baseline ? " (baseline)" : ""}`}>
                  <rect x={cellsX + place * cell} y={11} width={9} height={9} rx={2} fill={colours[side]} />
                  <text x={cellsX + place * cell + 14} y={20} fontSize={11.5} fontWeight={700} fill="var(--tree-heading)">
                    <title>{`${labels[side]}${side === baseline ? " (baseline)" : ""}`}</title>
                    {shortText(`${labels[side]}${side === baseline ? " (baseline)" : ""}`, fits(cell - 26, 11.5, SANS_CHAR))}
                  </text>
                </g>
              ))}
              {/* The names pass under the zoom's buttons, which stay at the left. */}
              <HeldGround x={0} width={BUTTONS_END} />
            </g>
          </svg>
        </div>
      </div>
      <ZoomButtons zoom={zoomed} label="the mission files" style={{ top: 4, left: 8 }} />
    </div>
  );
}
