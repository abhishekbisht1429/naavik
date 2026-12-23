/** The Tree view of the mission's configurations: a column per setting they
 * differ in (a heading dragged moves its level; a job or a recipe dragged
 * in, or clicked, adds it), the branches from the mission on the left, a
 * leaf per configuration on the right with its score as a bar, its name and
 * the launches it ran in; the branch to the best thicker, in the best's gold. Hovering a leaf
 * lights its row; clicking selects it. */

import { memo, type PointerEvent as ReactPointerEvent, useMemo, useState } from "react";

import { allExpanded, movedLevel, treeLayout, type TreeLayout, type TreeRuns } from "../../launches/experimentTree";
import { useKept } from "../../../ui/kept";
import { useSettledWidth } from "../../../ui/settledWidth";
import { useSvgZoom, ZoomButtons } from "../../../ui/svgZoom";
import { glowStrokes, Halo } from "./glow";
import { runsOfConfigurations } from "./runStates";
import { StateArcs, Wave } from "./StateMarks";
import {
  ADDABLE, configurationRuns, configurationTree, leafConfiguration, nodeValue, offeredLevels,
} from "./configurationTree";
import { BEST_COLOUR, type Overview, scoreColour, scoreFormat, scoreRange, scoring, shortText, valueNames } from "./overview";
import { plural } from "../describe";

const BACKGROUND = "#05060b";
const DIM = "#7f8bb0";
const MONO = "var(--mantine-font-family-monospace)";
const HEADER = 34;
const ROW = 34;
/** Room left of the root for the mission's name. */
const LEFT = 100;
/** What is drawn after the leaves' column: the bar (at most, at least), then the score, the name and launches. */
const BAR = 170;
const BAR_LEAST = 56;
const AFTER_BAR = 210;
const COLUMN_MAX = 150;
const COLUMN_LEAST = 56;
/** About how wide a character is, for its size: of the values' monospace font, and of the headings' own. */
const CHAR = 0.62;
const SANS_CHAR = 0.58;
/** How many characters of a label `size` pixels high fit in `room` pixels. */
const fits = (room: number, size: number, char = CHAR) => Math.max(4, Math.floor(room / (size * char)));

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
  /** The configurations hidden (by their runs' states): left faint where they are, not to be clicked. */
  hidden?: ReadonlySet<number>;
}

const NONE: ReadonlySet<number> = new Set();

export function ConfigurationTree({ overview, mission, colour, names, launchNumbers, selected, onSelect, lit, hidden = NONE }: ConfigurationTreeProps) {
  const { ref, width: measured } = useSettledWidth();
  const width = Math.max(560, measured || 900);
  // The levels as the reader ordered them and those added (job, recipe): kept per mission file.
  const [order, setOrder] = useKept<string[]>(`missionTree:order:${overview.file}`, []);
  const [added, setAdded] = useKept<string[]>(`missionTree:added:${overview.file}`, []);
  const offered = useMemo(() => offeredLevels(overview), [overview]);
  const made = useMemo(() => configurationRuns(overview, mission, added.filter((level) => offered.includes(level))),
    [overview, mission, added, offered]);
  const root = useMemo(() => configurationTree(made, order), [made, order]);
  const layout = useMemo(() => treeLayout(root, allExpanded(root)), [root]);
  const [drag, setDrag] = useState<{ level: string; x0: number; x: number; adding: boolean } | null>(null);

  const depth = Math.max(1, layout.depth);
  // The columns as wide as there is room for beside a whole bar; short of room, the bar gives way first.
  const room = width - LEFT - AFTER_BAR - 20;
  const column = Math.max(COLUMN_LEAST, Math.min(COLUMN_MAX, (room - BAR) / depth));
  const bar = Math.max(BAR_LEAST, Math.min(BAR, room - column * depth));
  const x = (at: number) => LEFT + at * column;
  const leafX = x(depth);
  const height = HEADER + layout.rows.length * ROW + 10;
  const zoomed = useSvgZoom(width, height);

  const range = scoreRange(overview);
  const format = scoreFormat(overview.configurations.flatMap((configuration) => (configuration.score ? [configuration.score.mean] : [])));
  const [least, most] = range ? [Math.min(range.worst, range.best), Math.max(range.worst, range.best)] : [0, 1];
  const by = scoring(overview);

  // The headings: each shown depth's level; dragged to move it (or a job or recipe dragged in to add it).
  const headings = layout.levels.flatMap((level, at) => (level === null ? [] : [{ level, at }]));
  const shown = headings.map((heading) => heading.level);
  const dropPlace = (level: string, to: number) => headings.filter((heading) => heading.level !== level)
    .filter((heading) => x(heading.at) < to).length;
  const move = (level: string, to: number) => setOrder(movedLevel(shown, level, to));
  const add = (level: string, to: number = shown.length) => {
    setAdded((now) => [...now.filter((each) => each !== level), level]);
    setOrder(movedLevel(shown, level, to));
  };
  const remove = (level: string) => {
    setAdded((now) => now.filter((each) => each !== level));
    setOrder((now) => now.filter((each) => each !== level));
  };
  // Where the pointer is across the drawing, zoomed or not.
  const pointerX = (event: ReactPointerEvent) => zoomed.local(event.clientX, event.clientY).x;
  const onUp = () => {
    if (!drag) return;
    setDrag(null);
    if (Math.abs(drag.x - drag.x0) < 4) {
      if (drag.adding) add(drag.level);
      return;
    }
    if (drag.adding) add(drag.level, dropPlace(drag.level, drag.x));
    else move(drag.level, dropPlace(drag.level, drag.x));
  };

  return (
    <div ref={ref} style={{ position: "relative", width: "100%" }}>
      <svg ref={zoomed.ref} width={width} height={height}
        role="img" aria-label="Configurations as a tree"
        style={{ display: "block", cursor: zoomed.zoomed ? "grab" : undefined }}
        onPointerMove={(event) => drag && setDrag({ ...drag, x: pointerX(event) })} onPointerUp={onUp}
        onPointerCancel={() => setDrag(null)} onPointerLeave={() => setDrag(null)}>
        <g transform={zoomed.transform} ref={zoomed.group}>
        {/* Each level's column: a faint line down it. */}
        {headings.map(({ level, at }) => (
          <line key={`column-${level}`} x1={x(at)} x2={x(at)} y1={HEADER - 4} y2={height - 6} stroke="#1c2540" strokeWidth={1} />
        ))}
        {headings.map(({ level, at }, place) => {
          const whole = made.names.get(level) ?? level;
          // As much of its name as its column holds (the whole on hover).
          const name = shortText(whole, fits(column - 10 - ((ADDABLE as readonly string[]).includes(level) ? 14 : 0), 11.5, SANS_CHAR));
          const dragging = drag?.level === level && !drag.adding && Math.abs(drag.x - drag.x0) >= 4;
          const removable = (ADDABLE as readonly string[]).includes(level);
          return (
            <g key={`heading-${level}`} role="button" tabIndex={0} data-level={level} data-no-pan style={{ cursor: dragging ? "grabbing" : "grab", outline: "none" }}
              aria-label={`Level ${whole}: drag it to another column, or Alt and an arrow key, to split by it earlier or later`}
              transform={dragging ? `translate(${drag.x - drag.x0}, 0)` : undefined}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                (event.currentTarget.ownerSVGElement as Element | null)?.setPointerCapture?.(event.pointerId);
                const at0 = pointerX(event);
                setDrag({ level, x0: at0, x: at0, adding: false });
              }}
              onKeyDown={(event) => {
                if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
                event.preventDefault();
                move(level, place + (event.key === "ArrowLeft" ? -1 : 1));
              }}>
              <title>{`${whole}: drag to split by it earlier or later`}</title>
              <rect x={x(at) - 6} y={6} width={name.length * 6.6 + 12 + (removable ? 14 : 0)} height={20} rx={5}
                fill={dragging ? "#123042" : "transparent"} />
              <text x={x(at)} y={20} fontSize={11.5} fontWeight={700} fill={dragging ? "#5ce1ff" : "#aab6dc"}>{name}</text>
              {removable && (
                <text x={x(at) + name.length * 6.6 + 4} y={20} fontSize={11} fill={DIM} role="button" aria-label={`Split no more by ${whole}`}
                  style={{ cursor: "pointer" }} onPointerDown={(event) => event.stopPropagation()}
                  onClick={() => remove(level)}>×</text>
              )}
            </g>
          );
        })}
        {/* Over the scores' tracks: what they are, which way is better, and their ends. */}
        {by && range && (
          <g aria-label={`Scores: ${by.tag}, ${format(least)} to ${format(most)}, ${by.higher_is_better ? "higher" : "lower"} is better`} pointerEvents="none">
            <text x={leafX + 18} y={13} fontSize={10} fill={DIM} fontFamily={MONO}>
              {`${shortText(by.tag, 14)} · ${by.higher_is_better ? "higher is better →" : "← lower is better"}`}
            </text>
            <text x={leafX + 18} y={27} fontSize={9.5} fill={DIM} fontFamily={MONO}>{format(least)}</text>
            <text x={leafX + 18 + bar} y={27} fontSize={9.5} fill={DIM} fontFamily={MONO} textAnchor="end">{format(most)}</text>
          </g>
        )}
        {/* A job or a recipe to split by too: dragged onto the headings, or clicked. */}
        {offered.filter((level) => !shown.includes(level)).map((level, place) => {
          const at = width - 16 - (offered.length - place) * 74;
          const dragging = drag?.level === level && drag.adding;
          return (
            <g key={`offer-${level}`} role="button" tabIndex={0} aria-label={`Split by ${level} too`} data-no-pan style={{ cursor: "grab", outline: "none" }}
              transform={dragging ? `translate(${drag.x - drag.x0}, 0)` : undefined}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                (event.currentTarget.ownerSVGElement as Element | null)?.setPointerCapture?.(event.pointerId);
                const at0 = pointerX(event);
                setDrag({ level, x0: at0, x: at0, adding: true });
              }}
              onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); add(level); } }}>
              <title>{`Drag ${level} onto the headings to split by it there, or click to split by it last`}</title>
              <rect x={at} y={7} width={66} height={19} rx={9.5} fill="#0c1222" stroke="#2c3a63" strokeDasharray="3 2" />
              <text x={at + 33} y={20} fontSize={11} fill="#aab6dc" textAnchor="middle">+ {level}</text>
            </g>
          );
        })}

        <TreeBody overview={overview} mission={mission} colour={colour} names={names} launchNumbers={launchNumbers} selected={selected}
          onSelect={onSelect} lit={lit} hidden={hidden} made={made} layout={layout} width={width} column={column} bar={bar} />
        </g>
      </svg>
      <ZoomButtons zoom={zoomed} label="the tree" style={{ top: 4, left: 8 }} />
    </div>
  );
}

/** The tree's branches, nodes and leaves: drawn again only when what they show changes (a leaf hovered or selected,
 * a launch lit, another layout), not as a heading is dragged or a zoom settles. */
const TreeBody = memo(function TreeBody({ overview, mission, colour, names, launchNumbers, selected, onSelect, lit, hidden = NONE,
  made, layout, width, column, bar }: ConfigurationTreeProps & {
  made: TreeRuns; layout: TreeLayout; width: number;
  /** A column's width, and the scores' track's. */
  column: number; bar: number;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  const depth = Math.max(1, layout.depth);
  const x = (at: number) => LEFT + at * column;
  const leafX = x(depth);
  const y = (row: number) => HEADER + row * ROW + ROW / 2;
  const runsOf = useMemo(() => runsOfConfigurations(overview.experiments), [overview.experiments]);
  const text = useMemo(() => valueNames(overview), [overview]);
  const range = scoreRange(overview);
  const format = scoreFormat(overview.configurations.flatMap((configuration) => (configuration.score ? [configuration.score.mean] : [])));
  const higher = scoring(overview)?.higher_is_better !== false;
  // Where a score sits on its track: the least score at its start, the most at its end (larger further right, as every
  // axis of the page grows; which way is better is said over the tracks).
  const [least, most] = range ? [Math.min(range.worst, range.best), Math.max(range.worst, range.best)] : [0, 1];
  const along = (value: number) => (most === least ? 0.5 : Math.min(1, Math.max(0, (value - least) / (most - least))));
  const best = overview.best ?? null;
  const scoreOf = (index: number) => overview.configurations[index]?.score?.mean ?? null;
  const branchScore = (runs: readonly string[]) => runs.map(Number).map(scoreOf).filter((value): value is number => value !== null)
    .reduce<number | null>((found, value) => (found === null || (higher ? value > found : value < found) ? value : found), null);
  // Hidden (every configuration under it): fainter still than faded.
  const away = (runs: readonly string[]) => runs.length > 0 && runs.every((run) => hidden.has(Number(run)));
  const faded = (runs: readonly string[]) => away(runs) || (lit !== null && !runs.some((run) => lit.has(Number(run))));
  const fadeTo = (runs: readonly string[], opacity: number) => (away(runs) ? opacity * 0.4 : opacity);
  const pathNodes = new Set(best === null ? [] : layout.nodes.filter(({ node }) => node.runs.includes(String(best))).map(({ node }) => node.id));
  const byId = new Map(layout.nodes.map((placed) => [placed.node.id, placed]));
  const parentOf = new Map(layout.nodes.flatMap(({ node }) => node.children.map((child) => [child.id, node.id] as const)));

  return (
    <>
        {/* The branches: from each node to each of its children, coloured by the best score under it. */}
        {layout.nodes.map(({ node, y: row }) => {
          const parentId = parentOf.get(node.id);
          if (parentId === undefined) return null;
          const parent = byId.get(parentId)!;
          const [x0, y0, x1, y1] = [x(parent.node.depth), y(parent.y), x(node.depth), y(row)];
          const score = branchScore(node.runs);
          const onPath = pathNodes.has(node.id);
          const middle = (x0 + x1) / 2;
          const d = `M${x0},${y0} C${middle},${y0} ${middle},${y1} ${x1},${y1}`;
          const stroke = onPath ? BEST_COLOUR : range ? scoreColour(score, range.worst, range.best) : DIM;
          const opacity = faded(node.runs) ? fadeTo(node.runs, 0.12) : onPath ? 0.95 : 0.6;
          return (
            <g key={`branch-${node.id}`}>
              {onPath && glowStrokes(2.8, opacity).map((glow) => <path key={glow.strokeWidth} d={d} fill="none" stroke={stroke} {...glow} />)}
              <path d={d} fill="none" stroke={stroke} strokeWidth={onPath ? 2.8 : 1.4} strokeOpacity={opacity} />
            </g>
          );
        })}
        {/* A leaf before the last column: a straight line on to it. */}
        {layout.nodes.filter(({ node }) => node.run !== null && node.depth < depth).map(({ node, y: row }) => {
          const score = branchScore(node.runs);
          return (
            <g key={`on-${node.id}`} opacity={faded(node.runs) ? fadeTo(node.runs, 0.12) : 0.55}>
              <line x1={x(node.depth)} x2={leafX} y1={y(row)} y2={y(row)}
                stroke={pathNodes.has(node.id) ? BEST_COLOUR : range ? scoreColour(score, range.worst, range.best) : DIM}
                strokeWidth={pathNodes.has(node.id) ? 2.4 : 1.2} />
              {Array.from({ length: depth - node.depth - 1 }, (_, step) => (
                <circle key={step} cx={x(node.depth + step + 1)} cy={y(row)} r={1.6} fill="#3b4a73" />
              ))}
            </g>
          );
        })}
        {/* The inner nodes: a dot and its value above it. */}
        {layout.nodes.filter(({ node }) => node.depth > 0 && node.run === null).map(({ node, y: row }) => (
          <g key={`node-${node.id}`} opacity={faded(node.runs) ? fadeTo(node.runs, 0.2) : 1} aria-label={`${made.names.get(node.level!) ?? node.level} ${text(nodeValue(made, node))}`}>
            <circle cx={x(node.depth)} cy={y(row)} r={3.6} fill="#dfe6ff" />
            <text x={x(node.depth)} y={y(row) - 8} fontSize={10.5} fill="#dfe6ff" textAnchor="middle" fontFamily={MONO}>
              {shortText(text(nodeValue(made, node)), fits(column - 10, 10.5))}
              <title>{text(nodeValue(made, node))}</title>
            </text>
          </g>
        ))}
        {/* The root: the mission. */}
        <g>
          <Halo id="tree-halo-root" cx={x(0)} cy={y(layout.nodes[0]?.y ?? 0)} r={10} spread={7} colour={colour} opacity={0.35} />
          <circle cx={x(0)} cy={y(layout.nodes[0]?.y ?? 0)} r={9} fill={BACKGROUND} stroke={colour} strokeWidth={2.2} />
          <text x={x(0) - 15} y={y(layout.nodes[0]?.y ?? 0) + 4} fontSize={11.5} fill={colour} fontFamily={MONO} fontWeight={700}
            textAnchor="end">{shortText(mission, fits(LEFT - 21, 11.5))}<title>{mission}</title></text>
        </g>

        {layout.rows.map((node, row) => {
          const index = leafConfiguration(node);
          if (index === null) return null;
          const configuration = overview.configurations[index]!;
          const score = configuration.score;
          const tint = range ? scoreColour(score?.mean, range.worst, range.best) : DIM;
          const chosen = selected === index;
          const launches = configuration.launches.map((launch) => `#${launchNumbers.get(launch) ?? "?"}`).join(" ");
          const running = !score && configuration.so_far;
          const label = score ? format(score.mean) : running ? `${format(configuration.so_far!.mean)} so far` : configuration.experiments.length ? "no score" : "not run";
          const cy = y(row);
          const shownScore = running ? "… running" : label;
          // The name after the score, however long the score is written.
          const nameX = leafX + bar + 30 + Math.max(62, shownScore.length * (score ? 7.9 : 7)) + 12;
          return (
            <g key={`leaf-${index}`} role="button" tabIndex={0} aria-label={`${names[index]} ${label}`} aria-pressed={chosen}
              opacity={faded(node.runs) ? fadeTo(node.runs, 0.25) : 1} style={{ cursor: "pointer", outline: "none" }}
              pointerEvents={away(node.runs) ? "none" : undefined} data-hidden={away(node.runs) || undefined}
              onClick={() => onSelect(index)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect(index); } }}
              onMouseEnter={() => setHovered(index)} onMouseLeave={() => setHovered(null)}>
              <title>{`${names[index]} · ${label}${score ? ` over ${plural(score.n, "finished run")}` : ""} · launches ${launches || "none"}`}</title>
              <rect x={leafX - 14} y={cy - ROW / 2 + 2} width={width - leafX + 8} height={ROW - 4} rx={6}
                fill={chosen ? "#0f1d33" : hovered === index ? "#0c1527" : "transparent"}
                stroke={chosen ? "#5ce1ff" : "none"} strokeOpacity={0.35} strokeDasharray={chosen ? "4 3" : undefined} />
              {runsOf.get(index)?.some((run) => run.state === "running") && <Wave cx={leafX} cy={cy} r={10} />}
              {/* As on the ring: inside, its score; round it, its runs' states in Home's colours. */}
              {score ? (
                <>
                  <Halo id={`tree-halo-${index}`} cx={leafX} cy={cy} r={7} spread={7} colour={tint} opacity={0.4} />
                  <circle cx={leafX} cy={cy} r={7} fill={tint} stroke={BACKGROUND} strokeWidth={1.5} />
                </>
              )
                : configuration.experiments.length ? <circle cx={leafX} cy={cy} r={7} fill="#161c2e" />
                : <circle cx={leafX} cy={cy} r={7} fill={BACKGROUND} stroke="#5f6a8c" strokeWidth={1.4} strokeDasharray="2.5 2" />}
              <StateArcs cx={leafX} cy={cy} r={10} runs={runsOf.get(index) ?? []} />
              {chosen && <circle cx={leafX} cy={cy} r={14} fill="none" stroke="#ffffff" strokeWidth={1.4} />}
              <rect x={leafX + 18} y={cy - 2} width={bar} height={4} rx={2} fill="#141b2e" />
              {(score || running) && (() => {
                const at = leafX + 18 + bar * along((score ?? configuration.so_far!).mean);
                return score
                  ? <circle cx={at} cy={cy} r={5.5} fill={tint} stroke={BACKGROUND} strokeWidth={1.5} aria-label={`${names[index]} on the scores' track`} />
                  : <circle cx={at} cy={cy} r={5} fill="none" stroke="#7f8bb0" strokeWidth={1.4} strokeDasharray="2 2" />;
              })()}
              <text x={leafX + bar + 30} y={cy + 4} fontSize={score ? 13 : 11.5} fontWeight={700} fill={score ? "#eef2ff" : DIM} fontFamily={MONO}>
                {shownScore}
              </text>
              <text x={nameX} y={cy + 4} fontSize={11} fill={DIM} fontFamily={MONO}>{`${names[index]}  ${launches}`}</text>
              {best === index && (
                <text x={nameX + (names[index]!.length + launches.length + 2) * 6.7 + 10} y={cy + 4} fontSize={11.5}
                  fill={BEST_COLOUR} fontWeight={700}>★ best</text>
              )}
            </g>
          );
        })}
        {/* The leaves' values (and a dot where a leaf is before the last column): over their rows. */}
        {layout.nodes.filter(({ node }) => node.run !== null && node.depth > 0 && node.level !== null).map(({ node, y: row }) => (
          <g key={`leafvalue-${node.id}`} opacity={faded(node.runs) ? fadeTo(node.runs, 0.2) : 1}>
            {node.depth < depth && <circle cx={x(node.depth)} cy={y(row)} r={3.6} fill="#dfe6ff" />}
            <text x={x(node.depth)} y={y(row) - (node.depth < depth ? 8 : 14)} fontSize={10.5} fill="#dfe6ff" textAnchor="middle" fontFamily={MONO}>
              {shortText(text(nodeValue(made, node)), fits(column - 10, 10.5))}
              <title>{text(nodeValue(made, node))}</title>
            </text>
          </g>
        ))}
    </>
  );
});
