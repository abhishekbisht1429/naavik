/** The Tree view of the mission's configurations: the app's tree (`ui/tree`: a column per setting they differ in, a
 * heading dragged moves its level, the branches from the mission on the left) with, of its own, a list of what
 * else it may be split by (a job, a recipe, each column hidden) beside the zoom's buttons, a leaf per configuration
 * with its score as a bar, its name and the launches it ran in, and the branch to the best in the best's gold.
 * Hovering a leaf lights its row; clicking selects it. Taller than the page shows at once, or with more columns
 * than its panel has room for, it scrolls in its own box: under its headings, which stay at its top, and under the
 * scores (each row's bar, score and name), which stay at its right. */

import { Menu } from "@mantine/core";
import { Link } from "@tanstack/react-router";
import { type KeyboardEvent as ReactKeyboardEvent, memo, type PointerEvent as ReactPointerEvent, useCallback, useMemo, useState } from "react";

import { useDomain } from "../../../api/hooks";

import type { TreeRuns } from "../../launches/experimentTree";
import { AddColumn } from "../../../ui/AddColumn";
import { glowStrokes, Halo } from "../../../ui/glow";
import { useRemembered } from "../../../ui/kept";
import { useSettledWidth } from "../../../ui/settledWidth";
import { heldAt, heldFixed, useSvgZoom, ZoomButtons } from "../../../ui/svgZoom";
import { evenColumns, fits, HEADER, HEADING_SIZE, LABEL_SIZE, MONO, ROW, rowMiddle, SANS_CHAR, textWidth, type TreeColumns } from "../../../ui/tree/frame";
import { allExpanded, movedLevel, treeLayout, type TreeLayout, type TreeNode } from "../../../ui/tree/layout";
import { type Heading, LevelHeadings, useLevelDrag } from "../../../ui/tree/LevelHeadings";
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
/** Held with the scores while the columns scroll sideways, the leaves' column: how wide a leaf's value is written
 * there at most, and what a leaf's mark keeps free round its middle. */
const LEAF_LABEL_MOST = 84;
const MARK_ROOM = 18;
/** How far past its parent a held leaf's branch has reached the leaf's row: from there it runs straight along the
 * row, so it meets the stretch drawn on to the held leaf wherever the columns are scrolled to. */
const HELD_BEND = 44;
const COLUMN_MAX = 150;
/** A column is never narrower: its name and values stay readable; more columns than fit scroll sideways. */
const COLUMN_LEAST = 96;
/** What the scores' block keeps free before its tracks, over the columns that pass under it. */
const HELD_PAD = 10;
/** How far after the leaves' line the scores' track starts, at least: past the leaf's mark. */
const TRACK = 28;
/** What of the page a tree taller than it leaves for what is over it (the panel's head, the states' row), and how
 * high its box is at least. */
const OVER_TREE = 150;
const TREE_LEAST = 260;
/** What a scroll bar takes of its width. */
const SCROLL_BAR = 10;
/** Where the list of what to split by too is, after the zoom's buttons, before the first heading. */
const ADD_AT = 100;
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
  const room = width - LEFT - AFTER_BAR - 20;
  const column = Math.max(COLUMN_LEAST, Math.min(COLUMN_MAX, (room - BAR) / depth));
  const columns = useMemo(() => evenColumns(depth, LEFT, column), [depth, column]);
  const leafX = columns.x[depth]!;
  // The leaves' column has a heading too, centred on the leaves' line: the scores' track starts past its name (and
  // the × after it), so the two are never written over each other.
  const last = layout.levels[depth] ?? null;
  const lastName = last === null ? "" : shortText(made.names.get(last) ?? last, fits(columns.room[depth]! - 14, HEADING_SIZE, SANS_CHAR));
  const track = Math.max(TRACK, Math.ceil(textWidth(lastName, HEADING_SIZE, SANS_CHAR) / 2) + 28);
  const bar = Math.max(BAR_LEAST, Math.min(BAR, room - column * depth - (track - TRACK)));
  // The scores' block is held at the right, its tracks starting `heldX` across what is shown: just past the leaves
  // where the columns fit, else as far right as leaves it whole, the columns scrolling sideways under it.
  const heldX = Math.min(leafX + track, width - bar - AFTER_BAR - 2);
  const tree = leafX + track - HELD_PAD;
  const wide = tree > heldX - HELD_PAD;
  // Scrolling sideways, the leaves' column is held with the scores (a leaf's mark is never half under them): its
  // values, its marks and its heading on the scores' ground, which starts `lead` before the tracks.
  const leafRoom = Math.min(columns.room[depth]!, LEAF_LABEL_MOST);
  const lead = wide ? track + Math.max(MARK_ROOM, leafRoom / 2 + 6, track - TRACK + 16) : HELD_PAD;
  const heldLevel = wide ? last : null;
  const zoomed = useSvgZoom(tree, height, undefined, { width: heldX - HELD_PAD, height: shown });
  const { scroller } = zoomed;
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
  const valueOf = useMemo(() => valueNames(overview), [overview]);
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
        style={{ display: "block", position: "sticky", top: 0, left: 0, cursor: zoomed.zoomed ? "grab" : undefined }}
        onPointerMove={(event) => { drag.move(pointerX(event)); }} onPointerUp={() => { drag.end(); }}
        onPointerCancel={drag.cancel} onPointerLeave={drag.cancel}>
        <g transform={zoomed.transform} ref={zoomed.group}>
        <ConfigurationBody overview={overview} mission={mission} colour={colour} names={names} launchNumbers={launchNumbers} selected={selected}
          onSelect={onSelect} lit={lit} shown={shownOf} sides={sides} picking={picking} onRoot={onRoot} rootSelected={rootSelected} made={made} parts={every.parts} layout={layout} width={width} height={height} columns={columns} lead={lead} leafRoom={leafRoom} bar={bar} track={track} heldX={heldX} shownHeight={shown} wide={wide} />
        </g>
        {/* The headings' row, pinned over the rows that pass under it zoomed in: each heading over its column, as
            large as it is. */}
        <g ref={zoomed.pinned} data-pinned>
        <rect x={0} y={0} width={width} height={HEADER - 4} fill="var(--tree-ground)" data-pinned-ground />
        <LevelHeadings headings={headings} drag={drag} pointerX={pointerX} onMove={move} onRemove={remove} onOpen={openMenu} fit={shortText} pinned={zoomed}
          only={heldLevel === null ? undefined : (level) => level !== heldLevel} />
        {/* Over the scores' tracks, held at the right as they are (the columns' headings pass under it): what they
            are, which way is better, and their ends. */}
        <rect x={heldX - lead} y={0} width={width - heldX + lead} height={HEADER - 4} fill="var(--tree-ground)" data-held-ground />
        {/* The leaves' column held: its heading over its marks, where they are held. */}
        {heldLevel !== null && (
          <LevelHeadings headings={headings} drag={drag} pointerX={pointerX} onMove={move} onRemove={remove} onOpen={openMenu} fit={shortText}
            pinned={{ scale: zoomed.scale, pin: () => ({ transform: `translate(${heldX - track - leafX}, 0)` }) }} only={(level) => level === heldLevel} />
        )}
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
  sides, picking, onRoot, rootSelected, made, parts, layout, width, height, columns, bar, track, heldX, shownHeight, wide, lead, leafRoom }: ConfigurationTreeProps & {
  made: TreeRuns; layout: TreeLayout; width: number; height: number;
  /** The runs each leaf of a configuration taken apart stands for (a run level is a column). */
  parts: ConfigurationRuns["parts"];
  /** Where the columns are, how long the scores' track is, and how far after the leaves' line it starts. */
  columns: TreeColumns; bar: number; track: number;
  /** Where the scores' tracks start across what is shown, how high that is, and whether columns scroll under them. */
  heldX: number; shownHeight: number; wide: boolean;
  /** How far before the scores' tracks their ground starts; how wide a leaf's value is written on it (held). */
  lead: number; leafRoom: number;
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
  const pathNodes = new Set(best === null ? [] : layout.nodes.filter(({ node }) => node.runs.some((run) => configurationOf(run) === best)).map(({ node }) => node.id));
  // Of the best configuration taken apart: the part that scores best is the one said to be.
  const bestPart = best === null ? null : layout.rows.flatMap((node) => (node.run !== null && parts.has(node.run) && configurationOf(node.run) === best ? [node.run] : []))
    .reduce<string | null>((found, run) => {
      const [mine, theirs] = [scoreOf(run), found === null ? null : scoreOf(found)];
      return mine !== null && better(theirs, mine) === mine && mine !== theirs ? run : found;
    }, null);
  /** A node's value, as said: the mission for the root; none for a leaf of its own. */
  const valueSaid = (value: unknown) => (value === undefined ? "not set" : text(value));
  const said = (node: TreeNode) => (node.depth === 0 ? mission : node.level === null ? null : valueSaid(nodeValue(made, node)));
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
  // In the tree: its score's mark with its runs' states round it; the row is what is clicked and said. (Held with
  // the scores while the columns scroll sideways: drawn there, not here.)
  const row = (node: TreeNode, { y: cy, row: place }: { y: number; row: number }) => {
    const at = rowOf(node);
    if (at === null || wide) return null;
    return (
      <g {...pressed(at, node)} {...at.shared}>
        <title>{at.title}</title>
        <rect x={leafX - 14} y={cy - ROW / 2 + 2} width={Math.max(track + 14, width - leafX + 8)} height={ROW - 4} rx={6}
          fill={at.fill} stroke={at.stroke} strokeOpacity={0.35} strokeDasharray={at.chosen ? "4 3" : undefined} />
        {mark(at, node, leafX, cy, place)}
      </g>
    );
  };
  // Beside the tree, held at the right over the columns that pass under it: its score as a bar along its track (the
  // least score: a stub, still seen; one still running: its score so far, fainter), its score and its short name.
  // Drawn from its track's start at its row's middle. While the columns scroll sideways, the leaf is held here too,
  // before its track: its value over its mark, the whole row the button.
  const across = width - heldX - 6;
  // A branch in the colour of the best score under it; the path to the best gold, thicker.
  const branchLook = (node: TreeNode) => ({
    colour: pathNodes.has(node.id) ? BEST_COLOUR : range ? scoreColour(branchScore(node.runs), range.worst, range.best) : undefined,
    strong: pathNodes.has(node.id), opacity: faded(node.runs) ? fadeTo(node.runs, 0.12) : undefined,
  });
  // A held leaf's branch, drawn on to it over the scores' ground from where the columns pass under it: the leaf is
  // still on its branch, as it is in the tree (the row fades it with the leaf, so it is drawn whole here).
  const heldBranch = (node: TreeNode) => {
    const { colour, strong } = branchLook(node);
    // As the tree draws it: a branch to a leaf of the last column, a thinner line on from one that ends before it.
    const [thick, opacity] = node.depth < depth ? [strong ? 2.4 : 1.2, 0.55] : strong ? [2.8, 0.95] : [1.4, 0.6];
    const line = (glow: { strokeWidth: number; strokeOpacity: number }) => (
      <line key={glow.strokeWidth} x1={-lead} x2={-track} y1={0} y2={0} stroke={colour ?? "var(--tree-branch)"} {...glow} />
    );
    return (
      <g data-held-branch aria-hidden="true">
        {strong && node.depth === depth && glowStrokes(thick, opacity).map(line)}
        {line({ strokeWidth: thick, strokeOpacity: opacity })}
      </g>
    );
  };
  const scores = (node: TreeNode, cy: number, place: number) => {
    const at = rowOf(node);
    if (at === null) return null;
    const { configuration, score, running, shownScore, chosen, picked, tint } = at;
    const short = names[at.index]!;
    const value = wide && node.depth === depth && node.level !== null ? said(node) : null;
    // The name after the score, however long the score is written.
    const nameX = bar + 12 + Math.max(62, shownScore.length * (score ? 7.9 : 7)) + 12;
    const [top, bottom] = [-ROW / 2 + 2, ROW / 2 - 2];
    return (
      <g key={`scores-${node.id}`} {...heldAt(heldX, cy)} {...(wide ? pressed(at, node) : {})} {...at.shared} data-scores-of={at.name}>
        <title>{at.title}</title>
        <rect x={-lead} y={top} width={across + lead} height={ROW - 4} fill={at.fill === "transparent" ? BACKGROUND : at.fill} />
        {(chosen || picked) && (
          <path d={`M${-lead},${top} H${across - 6} a6,6 0 0 1 6,6 V${bottom - 6} a6,6 0 0 1 -6,6 H${-lead}`} fill="none"
            stroke={at.stroke} strokeOpacity={0.35} strokeDasharray={chosen ? "4 3" : undefined} />
        )}
        {wide && (
          <g data-held-leaf>
            {heldBranch(node)}
            {value !== null && (
              <text x={-track} y={-14} fontSize={LABEL_SIZE} fill="var(--tree-ink)" textAnchor="middle" fontFamily={MONO}>{shortText(value, fits(leafRoom, LABEL_SIZE))}</text>
            )}
            {mark(at, node, -track, 0, place)}
          </g>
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
    <TreeBody layout={layout} columns={columns} top={HEADER} lines={[HEADER - 4, height - 6]} colour={colour} fit={shortText}
      // A leaf of the last column held with the scores (the columns scrolling sideways) is said there.
      label={(node) => (wide && node.run !== null && node.depth === depth ? null : said(node))}
      branch={branchLook}
      // A leaf held with the scores is not at its column: its branch is at its row soon after its parent, so it runs
      // under the scores' ground at the height it is drawn on from there.
      bend={(node) => (wide && node.run !== null && node.depth === depth ? HELD_BEND : null)}
      // A dot and its value above it; a leaf's mark is its row's (its score), a dot too where it is before the last column.
      // The root is the mission: clicked, what every configuration shares is selected.
      node={(node) => (node.depth === 0 ? (onRoot ? {
        title: `${mission} · ${SHARED_CLICK}`, chosen: rootSelected,
        props: {
          role: "button", tabIndex: 0, "aria-label": SHARED_SAYS, "aria-pressed": !!rootSelected, style: { cursor: "pointer", outline: "none" }, onClick: onRoot,
          onKeyDown: (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onRoot(); } },
        },
      } : { title: mission }) : {
        title: said(node) ?? undefined,
        mark: node.run !== null && (node.level === null || node.depth === depth) ? "none" : "dot",
        opacity: faded(node.runs) ? fadeTo(node.runs, 0.2) : undefined,
        props: node.run === null ? { "aria-label": `${made.names.get(node.level!) ?? node.level} ${said(node)}` } : undefined,
      })}
      row={row} />
    {/* The scores, over the tree: on their own ground, which the columns pass under (a line at its start says so
        while they do). */}
    <g data-held-scores>
      <g {...heldFixed(heldX - lead, 0)}>
        <rect x={0} y={0} width={width - heldX + lead} height={shownHeight} fill={BACKGROUND} />
        {wide && <line x1={0.5} x2={0.5} y1={HEADER - 4} y2={shownHeight} stroke="var(--tree-column)" strokeWidth={1} />}
      </g>
      {layout.rows.map((node, at) => scores(node, rowMiddle(at, HEADER), at))}
    </g>
    </>
  );
});
