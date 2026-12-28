/** The Tree view of the mission's configurations: the app's tree (`ui/tree`: a column per setting they differ in, a
 * heading dragged moves its level, the branches from the mission on the left) with, of its own, a list of what
 * else it may be split by (a job, a recipe, each column hidden) beside the zoom's buttons, a leaf per configuration
 * with its score as a bar, its name and the launches it ran in, the branch to the best in the best's gold and the
 * branch to the selected one thick (white, unless it is the best). Hovering a leaf lights its row; clicking selects
 * it; one selected elsewhere on the page is scrolled to. Taller than the page shows at once, or with more columns
 * than its panel has room for, it scrolls in its own box: under its headings, which stay at its top, and under the
 * scores (each row's bar, score and name), which stay at its right. A leaf's mark, a ring, is at the left edge of its
 * scores and stays there with them; every branch runs on to its ring wherever the tree is scrolled to, a column that
 * would pass the rings folding up before them (`folding`). Wider than its panel, it is shown from its leaves' end first. */

import { Menu } from "@mantine/core";
import { Link } from "@tanstack/react-router";
import { type KeyboardEvent as ReactKeyboardEvent, memo, type PointerEvent as ReactPointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useDomain } from "../../../api/hooks";

import type { TreeRuns } from "../../launches/experimentTree";
import { AddColumn } from "../../../ui/AddColumn";
import { Halo } from "../../../ui/glow";
import { useRemembered } from "../../../ui/kept";
import { useSettledWidth } from "../../../ui/settledWidth";
import { heldAt, heldFixed, useSvgZoom, ZoomButtons } from "../../../ui/svgZoom";
import { evenColumns, fits, HEADER, HEADING_SIZE, LABEL_SIZE, MONO, ROW, rowMiddle, SANS_CHAR, textWidth, type TreeColumns } from "../../../ui/tree/frame";
import { type FoldEdge, foldTree } from "../../../ui/tree/folding";
import { allExpanded, movedLevel, treeLayout, type TreeLayout, type TreeNode } from "../../../ui/tree/layout";
import { type Heading, HeldGround, LevelHeadings, useLevelDrag } from "../../../ui/tree/LevelHeadings";
import { HeadingMenu, under } from "../../../ui/tree/HeadingMenu";
import { TreeBody } from "../../../ui/tree/TreeBody";
import "../../../ui/tree/tree.css";
import { useScreenHeight } from "../../../ui/useFillHeight";
import { type ConfigurationPicking, pickSays } from "../picking/configurations";
import { PickMark } from "../picking/PickMark";
import { type RingSides, SHARED_CLICK, SHARED_SAYS, SideBand } from "./RingGraph";
import { useHiddenLevels } from "../../launches/hiddenLevels";
import { hiddenRunsText, type ShownRuns, shownRuns } from "./runStates";
import { StateArcs, Wave } from "./StateMarks";
import {
  ADDED_LEVELS, configurationOf, type ConfigurationRuns, configurationRuns, configurationTree, leafConfiguration, nodeValue, offeredLevels,
  offeredRunLevels, RECORD_LEVEL, recordColumns, type RunsTold, sidesByLevel,
} from "./configurationTree";
import { comparisonOf } from "../search";
import { BEST_COLOUR, fadedBy, type Overview, overviewKey, scoreColour, scoreFormat, scoreRange, scoring, shortText, valueNames } from "./overview";
import { plural } from "../../missions/describe";

const BACKGROUND = "#05060b";
const DIM = "#7f8bb0";
/** Room left of the root for the mission's name. */
const LEFT = 100;
/** What is drawn after the leaves' column, held at the right and kept narrow: the bar (at most, at least), then the
 * score and the configuration's short name (what it is, its launches: by the pointer, and in the selected panel). */
const BAR = 110;
const BAR_LEAST = 40;
/** How thick a score's bar is. */
const BAR_HEIGHT = 10;
const AFTER_BAR = 176;
const COLUMN_MAX = 150;
/** A column is never narrower: its name and values stay readable; more columns than fit scroll sideways. */
const COLUMN_LEAST = 96;
/** How far after the rings, at the left edge of the scores' block, the scores' tracks start; and how far a ring reaches
 * at most (the selected one's, round its sides' colours). */
const HELD_PAD = 24;
const RING = 16;
/** How far before the rings the last column's line is, at least; and, folded up before them, how far it and each
 * column before it is from the next. */
const LEAD = 34;
const FOLD_ROOM = 26;
const FOLD_STEP = 9;
/** What of the page a tree taller than it leaves for what is over it (the panel's head, the states' row), and how
 * high its box is at least. */
const OVER_TREE = 150;
const TREE_LEAST = 260;
/** What a scroll bar takes of its width. */
const SCROLL_BAR = 10;
/** Where the list of what to split by too is, after the zoom's buttons, before the first heading. */
const ADD_AT = 100;
/** Where the buttons over the headings' row end: the headings pass under them up to here. */
const BUTTONS_END = ADD_AT + 28;
/** The branch to the selected configuration: white, as the selected is page-wide (gold is the best's). */
const SELECTED = "#ffffff";
/** How far out of a leaf's mark the band of its sides' colours is: past its runs' states, inside the selected's ring. */
const SIDE_BAND = 12.8;

export interface ConfigurationTreeProps {
  overview: Overview;
  /** The mission's name (the tree's root) and its kind's colour. */
  mission: string;
  colour: string;
  names: readonly string[];
  launchNumbers: ReadonlyMap<string, number>;
  selected: number | null;
  onSelect: (index: number) => void;
  /** The configurations lit (a launch hovered): the rest fade; null: all shown. */
  lit: ReadonlySet<number> | null;
  /** What is shown of its runs while states are hidden (`shownRuns`; all of them when not given): a leaf's ring,
   * marks and words are of its shown runs alone; one with none shown is left faint where it is, not to be clicked. */
  shown?: ShownRuns<Overview["experiments"][number]>;
  /** Clicking the root (the mission: what every configuration shares): it is selected, in place of a configuration;
   * `rootSelected`: it is the one selected, its box lit. */
  onRoot?: () => void;
  rootSelected?: boolean;
  /** The sides compared (the Comparisons page): a leaf's mark wears the colours of the sides with runs of it, as its
   * dot on the ring does. The pairs' joins are the ring's alone. */
  sides?: RingSides;
  /** The configurations picked for comparison: each leaf picked wears the pick's mark; while picking is on, a leaf
   * says it is picked (not that it is selected), and what a click does. The click itself is `onSelect`. */
  picking?: ConfigurationPicking;
  /** The levels it is split by too until the reader chooses (a page that compares missions: the side, the launch,
   * the run, so a leaf is a run); none: a leaf is a configuration. */
  splitBy?: readonly string[];
}

const NOT_SPLIT: readonly string[] = [];

/** A value as a node says it (`text`: the overview's names of values). */
const valueSaid = (text: ReturnType<typeof valueNames>, value: unknown) => (value === undefined ? "not set" : text(value));


export function ConfigurationTree({ overview, mission, colour, names, launchNumbers, selected, onSelect, lit, shown: shownOf, sides, picking, onRoot, rootSelected, splitBy = NOT_SPLIT }: ConfigurationTreeProps) {
  // Its width is its scrolling box's inside (without the bar's room); the page's height is found from where it is.
  const { ref: boxWidth, width: measured } = useSettledWidth();
  const [holder, setHolder] = useState<HTMLElement | null>(null);
  const screen = useScreenHeight(holder);
  // The levels as the reader ordered them and those added (job, recipe, what is told of a run): kept per mission file.
  const [order, setOrder] = useRemembered<string[]>(`missionTree:order:${overviewKey(overview)}`, []);
  // Until the reader adds or takes one out: what the page asks for (which it may only know once its sides are read).
  const [addedChosen, setAddedChosen] = useRemembered<string[] | null>(`missionTree:added:${overviewKey(overview)}`, null);
  const added = addedChosen ?? splitBy;
  const setAdded = (next: (now: readonly string[]) => string[]) => setAddedChosen((now) => next(now ?? splitBy));
  // What the runs' records say of each (its environment, its devices): asked for once the list of columns is opened,
  // or one of them is a column already; of every launch here.
  const [listOpened, setListOpened] = useState(false);
  const wantsRecords = (listOpened || added.some((level) => level.startsWith(RECORD_LEVEL))) && overview.launches.length > 0;
  const recordsOf = useMemo(() => ({ params: { query: { target: overview.launches.map((launch) => `launch:${launch.launch}`) } } }), [overview.launches]);
  const records = useDomain("/api/v1/comparisons/records", recordsOf, { enabled: wantsRecords, refetchOnWindowFocus: false });
  const also = useMemo(() => (records.data ? recordColumns(records.data) : undefined), [records.data]);
  // What the page knows of the runs: each launch's number, the side each is on, what their records say.
  const told = useMemo((): RunsTold => ({ launchNumbers, sideOf: sides?.runs, also }), [launchNumbers, sides?.runs, also]);
  const offered = useMemo(() => [...offeredLevels(overview), ...offeredRunLevels(overview, told)], [overview, told]);
  const every = useMemo(() => configurationRuns(overview, mission, added.filter((level) => offered.includes(level)), told),
    [overview, mission, added, offered, told]);
  // The columns the reader hid (a setting, in every tree) are split by no more: each is offered again beside the
  // headings, as a job and a recipe are.
  const hiding = useHiddenLevels(every);
  const made = hiding.runs;
  const root = useMemo(() => configurationTree(made, order), [made, order]);
  const layout = useMemo(() => treeLayout(root, allExpanded(root)), [root]);
  const depth = Math.max(1, layout.depth);
  const height = HEADER + layout.rows.length * ROW + 10;
  // Taller than the page shows at once, it is shown as high as the page has room for and scrolls in its own box
  // (its bar takes some of its width); where nothing is laid out, whole.
  const shown = screen === null ? height : Math.min(height, Math.max(TREE_LEAST, screen - OVER_TREE));
  const width = Math.max(480, measured || 900);
  // The columns as wide as there is room for beside a whole bar; short of room, the bar gives way first.
  const room = width - LEFT - LEAD - HELD_PAD - AFTER_BAR - 2;
  const column = Math.max(COLUMN_LEAST, Math.min(COLUMN_MAX, (room - BAR) / depth));
  const columns = useMemo(() => evenColumns(depth, LEFT, column), [depth, column]);
  const leafX = columns.x[depth]!;
  // The last column has a heading too, centred on its line: the scores' block starts past its name (and the × after
  // it), so the two are never written over each other.
  const last = layout.levels[depth] ?? null;
  const lastName = last === null ? "" : shortText(made.names.get(last) ?? last, fits(columns.room[depth]! - 14, HEADING_SIZE, SANS_CHAR));
  const valueOf = useMemo(() => valueNames(overview), [overview]);
  // And the rings are past the widest of its values, written over its dots (as `TreeBody` cuts it).
  const widest = layout.rows.reduce((most, node) => (node.depth !== depth || node.level === null ? most
    : Math.max(most, textWidth(shortText(valueSaid(valueOf, nodeValue(made, node)), fits(columns.room[depth]!, LABEL_SIZE)), LABEL_SIZE))), 0);
  const lead = Math.max(LEAD, Math.ceil(textWidth(lastName, HEADING_SIZE, SANS_CHAR) / 2) + 18, Math.ceil(widest / 2) + RING + 2);
  // Where the tree ends across the drawing: the rings, at rest.
  const tree = leafX + lead;
  const bar = Math.max(BAR_LEAST, Math.min(BAR, width - tree - HELD_PAD - AFTER_BAR - 2));
  // The scores' block is held at the right, its tracks starting `heldX` across what is shown, the rings on its left
  // edge: just past the last column where the columns fit, else as far right as leaves it whole, the columns scrolling
  // sideways up to it.
  const heldX = Math.min(tree + HELD_PAD, width - bar - AFTER_BAR - 2);
  const edge = heldX - HELD_PAD;
  const wide = tree > edge;
  const fold: FoldEdge = { at: edge, room: FOLD_ROOM, step: FOLD_STEP };
  const zoomed = useSvgZoom(tree, height, undefined, { width: edge, height: shown, from: "right",
    follow: (group, view) => foldTree(group, columns.x, view, fold) });
  const { scroller, reveal } = zoomed;
  // The selected configuration, chosen here or anywhere on the page, is in sight: brought into it when another is
  // selected, or its leaf is laid out elsewhere; never as the page only reads its runs again. Not the best one the
  // page opens with, before anything is selected: the tree is then seen from its top.
  const selectedRows = layout.rows.flatMap((node, at) => (selected !== null && leafConfiguration(node) === selected ? [at] : []));
  const laidOut = [selected, selectedRows.join(","), height, tree, shown].join("|");
  const revealed = useRef<{ first: number | null; chosen: boolean; laidOut: string | null }>({ first: selected, chosen: selected !== (overview.best ?? null), laidOut: null });
  useEffect(() => {
    const last = revealed.current;
    if (last.laidOut === laidOut) return;
    last.laidOut = laidOut;
    last.chosen ||= selected !== last.first;
    if (last.chosen) reveal(selectedRows.map((at) => [rowMiddle(at, HEADER) - ROW / 2, rowMiddle(at, HEADER) + ROW / 2] as const), HEADER - 4);
  }, [laidOut, reveal]); // eslint-disable-line react-hooks/exhaustive-deps
  const boxed = useCallback((element: HTMLElement | null) => { boxWidth(element); scroller(element); }, [boxWidth, scroller]);

  const range = scoreRange(overview);
  const format = scoreFormat(overview.configurations.flatMap((configuration) => (configuration.score ? [configuration.score.mean] : [])));
  const [least, most] = range ? [Math.min(range.worst, range.best), Math.max(range.worst, range.best)] : [0, 1];
  const by = scoring(overview);

  // The headings: each shown depth's level; dragged to move it.
  const headings: Heading[] = layout.levels.flatMap((level, at) => (level === null ? [] : [{
    level, name: made.names.get(level) ?? level, x: columns.x[at]!, room: columns.room[at]!, removable: true,
  }]));
  const addable = (level: string) => ADDED_LEVELS.includes(level) || level.startsWith(RECORD_LEVEL);
  const shownLevels = headings.map((heading) => heading.level);
  const move = (level: string, to: number) => setOrder(movedLevel(shownLevels, level, to));
  const add = (level: string, to: number = shownLevels.length) => {
    if (addable(level)) setAdded((now) => [...now.filter((each) => each !== level), level]);
    else hiding.show(level);
    setOrder(movedLevel(shownLevels, level, to));
  };
  const remove = (level: string) => {
    if (addable(level)) setAdded((now) => now.filter((each) => each !== level));
    else hiding.hide(level);
    setOrder((now) => now.filter((each) => each !== level));
  };
  // What may be split by too: a job or a recipe not added, and each column hidden.
  const offers = [...offered.filter((level) => !shownLevels.includes(level)), ...hiding.hidden]
    .map((level) => {
      const name = every.names.get(level) ?? level;
      return { key: level, name, label: `Split by ${name} too`, note: addable(level) ? undefined : "hidden in every tree" };
    });
  // A heading clicked (or Enter on it) offers what may be done with its column, under it.
  const [menu, setMenu] = useState<{ level: string; left: number; top: number } | null>(null);
  const openMenu = (level: string) => {
    const heading = [...(holder?.querySelectorAll("[data-level]") ?? [])].find((each) => each.getAttribute("data-level") === level) ?? null;
    setMenu({ level, ...under(holder, heading) });
  };
  const menuOf = menu && shownLevels.includes(menu.level) ? menu : null;
  // Compared by a column: a side per value of it, the runs of every configuration with that value.
  const menuSides = useMemo(() => (menuOf ? sidesByLevel(overview, { ...made, parts: every.parts }, menuOf.level, valueOf) : []),
    [menuOf, overview, made, every.parts, valueOf]);
  // A heading let go elsewhere moves its level; let go in place, it was clicked.
  const drag = useLevelDrag(headings, (level, to) => { if (to !== null) move(level, to); else openMenu(level); });
  // Where the pointer is across the drawing, zoomed or not.
  const pointerX = (event: ReactPointerEvent) => zoomed.local(event.clientX, event.clientY).x;

  return (
    <div ref={setHolder} className="tree-diagram" data-dark style={{ position: "relative", width: "100%" }}>
      {/* The box that scrolls it, as high as is shown (and its sideways bar, when it has one): as large inside as
          the tree is at this zoom (the zoom sets it), the drawing staying at its corner. */}
      <div ref={boxed} className="tree-scroller" data-wide={wide || undefined}
        style={{ height: shown + (wide ? SCROLL_BAR : 0), overflowX: "auto", overflowY: "auto", scrollbarGutter: "stable" }}>
      <div>
      <svg ref={zoomed.ref} width={width} height={shown}
        role="img" aria-label="Configurations as a tree"
        style={{ display: "block", position: "sticky", top: 0, left: 0, background: "var(--tree-ground)", cursor: zoomed.zoomed ? "grab" : undefined }}
        onPointerMove={(event) => { drag.move(pointerX(event)); }} onPointerUp={() => { drag.end(); }}
        onPointerCancel={drag.cancel} onPointerLeave={drag.cancel}>
        <g transform={zoomed.transform} ref={zoomed.group}>
        <ConfigurationBody overview={overview} mission={mission} colour={colour} names={names} launchNumbers={launchNumbers} selected={selected}
          onSelect={onSelect} lit={lit} shown={shownOf} sides={sides} picking={picking} onRoot={onRoot} rootSelected={rootSelected} made={made} parts={every.parts} layout={layout} width={width} height={height} columns={columns} bar={bar} tree={tree} heldX={heldX} shownHeight={shown} />
        </g>
        {/* The headings' row, pinned over the rows that pass under it zoomed in: each heading over its column, as
            large as it is. */}
        <g ref={zoomed.pinned} data-pinned>
        <rect x={0} y={0} width={width} height={HEADER - 4} fill="var(--tree-ground)" data-pinned-ground />
        <LevelHeadings headings={headings} drag={drag} pointerX={pointerX} onMove={move} onRemove={remove} onOpen={openMenu} fit={shortText} pinned={zoomed} />
        {/* Over the scores' tracks, held at the right as they are (the columns' headings pass under it): what they
            are, which way is better, and their ends. */}
        <HeldGround x={edge} width={width - edge} />
        {/* And under the buttons at the left, which stay where they are too. */}
        <HeldGround x={0} width={BUTTONS_END} />
        {by && range && (
          <g aria-label={`Scores: ${by.tag}, ${format(least)} to ${format(most)}, ${by.higher_is_better ? "higher" : "lower"} is better`} pointerEvents="none">
            <text x={heldX} y={13} fontSize={10} fill={DIM} fontFamily={MONO}>
              {`${shortText(by.tag, 14)} · ${by.higher_is_better ? "higher is better →" : "← lower is better"}`}
            </text>
            <text x={heldX} y={27} fontSize={9.5} fill={DIM} fontFamily={MONO}>{format(least)}</text>
            <text x={heldX + bar} y={27} fontSize={9.5} fill={DIM} fontFamily={MONO} textAnchor="end">{format(most)}</text>
          </g>
        )}
        </g>
      </svg>
      </div>
      </div>
      <ZoomButtons zoom={zoomed} label="the tree" style={{ top: 4, left: 8 }} />
      {/* What else it may be split by: a job, a recipe, each column hidden. Chosen, it is the last column (its
          heading dragged moves it). */}
      {/* What a column's heading offers: the runs compared by it alone (a side per value of it), and its place. */}
      <HeadingMenu at={menuOf} label={menuOf ? made.names.get(menuOf.level) ?? menuOf.level : ""} onClose={() => setMenu(null)}>
        {menuOf && (() => {
          const { level } = menuOf;
          const name = made.names.get(level) ?? level;
          const place = shownLevels.indexOf(level);
          return (
            <>
              {menuSides.length > 1
                ? <Menu.Item renderRoot={(props) => <Link {...props} {...comparisonOf(menuSides)} />} title={`A side per value of ${name}: the runs with each, compared`}>{`Compare by ${name}`}</Menu.Item>
                : <Menu.Item disabled title={`Runs of one value of ${name} only: nothing to compare`}>{`Compare by ${name}`}</Menu.Item>}
              <Menu.Item disabled={place === 0} onClick={() => move(level, place - 1)}>Move left</Menu.Item>
              <Menu.Item disabled={place === shownLevels.length - 1} onClick={() => move(level, place + 1)}>Move right</Menu.Item>
              <Menu.Item onClick={() => remove(level)}>Hide column</Menu.Item>
            </>
          );
        })()}
      </HeadingMenu>
      <AddColumn offers={offers} onAdd={(level) => add(level)} label="Add a column" heading="Split by too"
        none="Every column is shown" style={{ top: 4, left: ADD_AT }} onOpen={() => setListOpened(true)}
        more={!listOpened ? "" : records.isLoading ? "reading the runs' code and environment…" : records.error ? "the runs' code and environment cannot be read"
          : offers.length ? undefined : "nothing else tells the runs apart"} />
    </div>
  );
}

/** The tree's branches, nodes and leaves: drawn again only when what they show changes (a leaf hovered or selected,
 * a launch lit, another layout), not as a heading is dragged or a zoom settles. */
const ConfigurationBody = memo(function ConfigurationBody({ overview, mission, colour, names, launchNumbers, selected, onSelect, lit, shown: given,
  sides, picking, onRoot, rootSelected, made, parts, layout, width, height, columns, bar, tree, heldX, shownHeight }: ConfigurationTreeProps & {
  made: TreeRuns; layout: TreeLayout; width: number; height: number;
  /** The runs each leaf of a configuration taken apart stands for (a run level is a column). */
  parts: ConfigurationRuns["parts"];
  /** Where the columns are, how long the scores' track is, and where the rows end across the drawing at rest (their
   * rings). */
  columns: TreeColumns; bar: number; tree: number;
  /** Where the scores' tracks start across what is shown, and how high that is. */
  heldX: number; shownHeight: number;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  const depth = columns.x.length - 1;
  const leafX = columns.x[depth]!;
  const shownOf = useMemo(() => given ?? shownRuns(overview.configurations.length, overview.experiments, []),
    [given, overview.configurations.length, overview.experiments]);
  const hidden = shownOf.hidden;
  const text = useMemo(() => valueNames(overview), [overview]);
  const range = scoreRange(overview);
  const format = scoreFormat(overview.configurations.flatMap((configuration) => (configuration.score ? [configuration.score.mean] : [])));
  const higher = scoring(overview)?.higher_is_better !== false;
  // How far a score's bar reaches along its track: the least score at its start, the most at its end (a larger score a
  // longer bar, as every axis of the page grows; which way is better is said over the tracks).
  const [least, most] = range ? [Math.min(range.worst, range.best), Math.max(range.worst, range.best)] : [0, 1];
  const along = (value: number) => (most === least ? 0.5 : Math.min(1, Math.max(0, (value - least) / (most - least))));
  const best = overview.best ?? null;
  // A leaf is a configuration, or (a run level a column) a part of one: some of its runs, scored by those alone.
  const partOf = (run: string) => parts.get(run)?.map((at) => overview.experiments[at]!) ?? null;
  const scored = (runs: readonly Overview["experiments"][number][]) => {
    const values = runs.flatMap((run) => (run.value === null || run.value === undefined ? [] : [run.value]));
    return values.length ? { mean: values.reduce((sum, value) => sum + value, 0) / values.length, n: values.length } : null;
  };
  const scoreOf = (run: string) => {
    const part = partOf(run);
    return part ? scored(part)?.mean ?? null : overview.configurations[configurationOf(run)]?.score?.mean ?? null;
  };
  const better = (found: number | null, value: number) => (found === null || (higher ? value > found : value < found) ? value : found);
  const branchScore = (runs: readonly string[]) => runs.map(scoreOf).filter((value): value is number => value !== null).reduce<number | null>(better, null);
  // Hidden (every configuration under it, or every run of the part): fainter still than faded.
  const gone = (run: string) => {
    const part = partOf(run);
    if (!part) return hidden.has(configurationOf(run));
    const shown = shownOf.of(configurationOf(run));
    return !part.some((each) => shown.includes(each));
  };
  const away = (runs: readonly string[]) => runs.length > 0 && runs.every(gone);
  // Faint while others are lit (never the selected one, nor the best): a branch all of whose configurations are.
  const fades = fadedBy(lit, selected, best);
  const faded = (runs: readonly string[]) => away(runs) || (lit !== null && runs.every((run) => fades(configurationOf(run))));
  const fadeTo = (runs: readonly string[], opacity: number) => (away(runs) ? opacity * 0.4 : opacity);
  const pathTo = (index: number | null) => new Set(index === null ? [] : layout.nodes.filter(({ node }) => node.runs.some((run) => configurationOf(run) === index)).map(({ node }) => node.id));
  const [bestPath, selectedPath] = [pathTo(best), pathTo(selected)];
  // Of the best configuration taken apart: the part that scores best is the one said to be.
  const bestPart = best === null ? null : layout.rows.flatMap((node) => (node.run !== null && parts.has(node.run) && configurationOf(node.run) === best ? [node.run] : []))
    .reduce<string | null>((found, run) => {
      const [mine, theirs] = [scoreOf(run), found === null ? null : scoreOf(found)];
      return mine !== null && better(theirs, mine) === mine && mine !== theirs ? run : found;
    }, null);
  /** A node's value, as said: the mission for the root; none for a leaf of its own. */
  const said = (node: TreeNode) => (node.depth === 0 ? mission : node.level === null ? null : valueSaid(text, nodeValue(made, node)));
  // A leaf's row, as its mark in the tree and its scores beside it say it.
  const rowOf = (node: TreeNode) => {
    const index = leafConfiguration(node);
    if (index === null) return null;
    const configuration = overview.configurations[index]!;
    // A part of its configuration: the runs it stands for, scored by them alone, named by its run when it is one.
    const part = node.run === null ? null : partOf(node.run);
    const score: { mean: number; n: number } | null = part ? scored(part) : configuration.score ?? null;
    const name = part?.length === 1 ? `${names[index]} · ${part[0]!.name}` : names[index]!;
    const ran = part ? part.length > 0 : configuration.experiments.length > 0;
    // Of its runs, those shown: how they stand round its mark, the launches that ran them.
    const mine = <T,>(all: readonly T[]) => (part ? all.filter((run) => (part as readonly unknown[]).includes(run)) : all);
    const runs = mine(shownOf.of(index));
    const hiddenRuns = mine(shownOf.hiddenOf(index));
    const launches = (part ? [...new Set(part.map((run) => run.launch))] : configuration.launches)
      .filter((launch) => !hiddenRuns.length || runs.some((run) => run.launch === launch))
      .map((launch) => `#${launchNumbers.get(launch) ?? "?"}`).join(" ");
    const running = !score && !part && configuration.so_far;
    const label = score ? format(score.mean) : running ? `${format(configuration.so_far!.mean)} so far` : ran ? "no score" : "not run";
    // The sides compared with runs of it: their colours round its mark, what each scores it by the pointer.
    const of = (sides?.of[index] ?? []).map((side) => sides!.sides[side]!);
    const sidesSay = of.length ? (sides!.says[index] ?? []).map((each) => ` · ${each}`).join("") : "";
    // Picked for comparison: marked; while picking, it says that (not that it is selected) and what a click does.
    const picked = picking?.picked.has(index) ?? false;
    const refused = picking?.on ? picking.refused(index) : null;
    const pickSaid = pickSays(picking, index);
    const chosen = selected === index;
    return {
      index, configuration, score, runs, hiddenRuns, launches, running, label, of, picked, refused, chosen, name, ran,
      isBest: best === index && (!part || node.run === bestPart),
      tint: range ? scoreColour(score?.mean, range.worst, range.best) : DIM,
      // One with no finished run: "running" while a run of it is; else (stopped part way) its score so far.
      shownScore: running && runs.some((run) => run.state === "running") ? "… running" : label,
      title: `${name} · ${label}${score ? ` over ${plural(score.n, "finished run")}` : ""} · launches ${launches || "none"}${hiddenRuns.length ? ` · its runs: ${hiddenRunsText(hiddenRuns)}` : ""}${sidesSay}${pickSaid !== null ? ` · ${pickSaid}` : ""}`,
      fill: chosen ? "#0f1d33" : picked ? "#0d1830" : hovered === index ? "#0c1527" : "transparent",
      stroke: chosen ? "#5ce1ff" : picked ? "#ffffff" : "none",
      // Faint while others are lit; one with nothing shown is not to be clicked.
      shared: {
        opacity: faded(node.runs) ? fadeTo(node.runs, 0.25) : 1, style: { cursor: refused !== null ? "not-allowed" : "pointer", outline: "none" },
        pointerEvents: away(node.runs) ? "none" as const : undefined,
        onClick: () => onSelect(index), onMouseEnter: () => setHovered(index), onMouseLeave: () => setHovered(null),
      },
    };
  };
  // A leaf's mark, its middle at `x`: inside, its score; round it, its runs' states in Home's colours.
  const mark = (at: NonNullable<ReturnType<typeof rowOf>>, node: TreeNode, x: number, cy: number, place: number) => {
    const { index, score, runs, hiddenRuns, of, picked, chosen, tint } = at;
    return (
      <>
        {runs.some((run) => run.state === "running") && <Wave cx={x} cy={cy} r={10} />}
        {score ? (
          <>
            <Halo id={`tree-halo-${node.run !== null && parts.has(node.run) ? `row-${place}` : index}`} cx={x} cy={cy} r={7} spread={7} colour={tint} opacity={0.4} />
            <circle cx={x} cy={cy} r={7} fill={tint} stroke={BACKGROUND} strokeWidth={1.5} />
          </>
        )
          : at.ran ? <circle cx={x} cy={cy} r={7} fill="#161c2e" />
          : <circle cx={x} cy={cy} r={7} fill={BACKGROUND} stroke="#5f6a8c" strokeWidth={1.4} strokeDasharray="2.5 2" />}
        <StateArcs cx={x} cy={cy} r={10} runs={runs} hidden={hiddenRuns.length} />
        {of.length > 0 && <SideBand cx={x} cy={cy} r={SIDE_BAND} sides={of} width={2.5} />}
        {chosen && <circle cx={x} cy={cy} r={of.length ? 15.5 : 14} fill="none" stroke="#ffffff" strokeWidth={1.4} />}
        {picked && <PickMark cx={x} cy={cy} r={10} />}
      </>
    );
  };
  // What makes a leaf's row a button: said, pressed, clicked by the keys too.
  const pressed = (at: NonNullable<ReturnType<typeof rowOf>>, node: TreeNode) => ({
    role: "button", tabIndex: 0, "aria-label": `${at.name} ${at.label}${at.picked ? " picked" : ""}`, "aria-pressed": picking?.on ? at.picked : at.chosen,
    "aria-disabled": at.refused !== null || undefined, "data-hidden": away(node.runs) || undefined,
    onKeyDown: (event: ReactKeyboardEvent) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect(at.index); } },
  });
  // In the tree, from its last column on: its row's ground, clicked as its ring is.
  const row = (node: TreeNode, { y: cy }: { y: number }) => {
    const at = rowOf(node);
    if (at === null) return null;
    return (
      <g {...at.shared}>
        <title>{at.title}</title>
        <rect x={leafX - 14} y={cy - ROW / 2 + 2} width={Math.max(tree - leafX + 14, width - leafX + 8)} height={ROW - 4} rx={6}
          fill={at.fill} stroke={at.stroke} strokeOpacity={0.35} strokeDasharray={at.chosen ? "4 3" : undefined} />
      </g>
    );
  };
  // Its ring, where its branch ends: its score's mark with its runs' states round it, on the scores' left edge and held
  // there with them, as large as it is; what is said and pressed. (Drawn where the rows end in the drawing at rest.)
  const ring = (node: TreeNode, cy: number, place: number) => {
    const at = rowOf(node);
    if (at === null) return null;
    return (
      <g key={`ring-${node.id}`} {...pressed(at, node)} {...at.shared}>
        <title>{at.title}</title>
        <g {...heldAt(heldX - HELD_PAD, cy)}>
          <g transform={`translate(${-tree},${-cy})`}>{mark(at, node, tree, cy, place)}</g>
        </g>
      </g>
    );
  };
  // Beside the tree, held at the right over the columns that pass under it: its score as a bar along its track (the
  // least score: a stub, still seen; one still running: its score so far, fainter), its score and its short name.
  // Drawn from its track's start at its row's middle.
  const across = width - heldX - 6;
  // A branch in the colour of the best score under it; the path to the selected one thicker, white (gold: it is the
  // best); the path to the best gold.
  const branchLook = (node: TreeNode) => {
    const [toBest, toSelected] = [bestPath.has(node.id), selectedPath.has(node.id)];
    return {
      colour: toSelected && selected !== best ? SELECTED : toBest ? BEST_COLOUR : range ? scoreColour(branchScore(node.runs), range.worst, range.best) : undefined,
      strong: toSelected, opacity: faded(node.runs) ? fadeTo(node.runs, 0.12) : toBest && !toSelected ? 0.9 : undefined,
    };
  };
  const scores = (node: TreeNode, cy: number) => {
    const at = rowOf(node);
    if (at === null) return null;
    const { configuration, score, running, shownScore, chosen, picked, tint } = at;
    const short = names[at.index]!;
    // The name after the score, however long the score is written.
    const nameX = bar + 12 + Math.max(62, shownScore.length * (score ? 7.9 : 7)) + 12;
    const [top, bottom] = [-ROW / 2 + 2, ROW / 2 - 2];
    return (
      <g key={`scores-${node.id}`} {...heldAt(heldX, cy)} {...at.shared} data-scores-of={at.name}>
        <title>{at.title}</title>
        <rect x={-HELD_PAD} y={top} width={across + HELD_PAD} height={ROW - 4} fill={at.fill === "transparent" ? BACKGROUND : at.fill} />
        {(chosen || picked) && (
          <path d={`M${-HELD_PAD},${top} H${across - 6} a6,6 0 0 1 6,6 V${bottom - 6} a6,6 0 0 1 -6,6 H${-HELD_PAD}`} fill="none"
            stroke={at.stroke} strokeOpacity={0.35} strokeDasharray={chosen ? "4 3" : undefined} />
        )}
        <rect x={0} y={-BAR_HEIGHT / 2} width={bar} height={BAR_HEIGHT} rx={BAR_HEIGHT / 2} fill="#141b2e" />
        {(score || running) && (
          <rect x={0} y={-BAR_HEIGHT / 2} height={BAR_HEIGHT} rx={BAR_HEIGHT / 2}
            width={Math.max(BAR_HEIGHT, bar * along((score ?? configuration.so_far!).mean))}
            fill={score ? tint : "#4b5573"} fillOpacity={score ? 0.95 : 0.6}
            aria-label={score ? `${at.name} on the scores' track` : undefined} />
        )}
        <text x={bar + 12} y={4} fontSize={score ? 13 : 11.5} fontWeight={700} fill={score ? "#eef2ff" : DIM} fontFamily={MONO}>
          {shownScore}
        </text>
        <text x={nameX} y={4} fontSize={11} fill={DIM} fontFamily={MONO}>{short}</text>
        {at.isBest && (
          <text x={nameX + short.length * 6.7 + 8} y={4} fontSize={11.5}
            fill={BEST_COLOUR} fontWeight={700}>★ best</text>
        )}
      </g>
    );
  };

  return (
    <>
    <TreeBody layout={layout} columns={columns} top={HEADER} end={tree} lines={[HEADER - 4, height - 6]} colour={colour} fit={shortText}
      label={said}
      branch={branchLook}
      // A dot and its value above it (none for a leaf that is no value of a column's: its ring alone).
      // The root is the mission: clicked, what every configuration shares is selected.
      node={(node) => (node.depth === 0 ? (onRoot ? {
        title: `${mission} · ${SHARED_CLICK}`, chosen: rootSelected,
        props: {
          role: "button", tabIndex: 0, "aria-label": SHARED_SAYS, "aria-pressed": !!rootSelected, style: { cursor: "pointer", outline: "none" }, onClick: onRoot,
          onKeyDown: (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onRoot(); } },
        },
      } : { title: mission }) : {
        title: said(node) ?? undefined,
        mark: node.run !== null && node.level === null ? "none" : "dot",
        opacity: faded(node.runs) ? fadeTo(node.runs, 0.2) : undefined,
        props: node.run === null ? { "aria-label": `${made.names.get(node.level!) ?? node.level} ${said(node)}` } : undefined,
      })}
      row={row} />
    {/* The scores, over the tree, and the rings on their left edge, over its branches' ends. */}
    <g data-held-scores>
      <g {...heldFixed(heldX - HELD_PAD, 0)}>
        <rect x={0} y={0} width={width - heldX + HELD_PAD} height={shownHeight} fill={BACKGROUND} />
      </g>
      {layout.rows.map((node, at) => scores(node, rowMiddle(at, HEADER)))}
      {layout.rows.map((node, at) => ring(node, rowMiddle(at, HEADER), at))}
    </g>
    </>
  );
});
