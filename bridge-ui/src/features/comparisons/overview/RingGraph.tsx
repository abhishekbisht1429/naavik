/** The mission ring: every configuration of the mission's launches, on the
 * ring of its level round what every session file shares (the middle), at
 * the angle of the configuration it grew from; each linked to those it
 * differs from least, the arrow toward the better, the path to the best
 * glowing. Hovering a dot says what it is and names the changes on its links;
 * hovering a link lights it and says its change; clicking a dot selects it.
 * No text is written over another (`placeRingTexts`):
 * one with no free place is left out, and the tip by the pointer says it. */

import { memo, type ReactNode, useCallback, useMemo, useState } from "react";

import { useSettledWidth } from "../../../ui/settledWidth";
import { useSvgZoom, ZoomButtons } from "../../../ui/svgZoom";

import { type ConfigurationPicking, pickSays } from "../picking/configurations";
import { PickMark } from "../picking/PickMark";
import { Halo, glowStrokes } from "./glow";
import { BEST_COLOUR, cautionsSay, CODE_COLOUR, drawnEnds, fadedBy, inkOn, launchesText, linkChanges, litColour, type Overview, SCORE_RAMP, scoreColour, scoredBy, scoreFormat, scoreRange, settingNames, shortText, startNames, valueNames, valueText, verdictSays, verdictText } from "./overview";
import { arrowhead, type Box, heightWithKeys, type LinkShape, linkShape, pairArc, placeRingTexts, ringLayout, type RingPlaces, type Size } from "./ringLayout";
import { hiddenRunsText, runStateCounts, runStatesText, type ShownRuns, shownRuns } from "./runStates";
import { StateArcs, Wave } from "./StateMarks";
import { plural } from "../../missions/describe";

/** Each link kind's colour; the path's (the best's gold); and a link whose ends have no score. */
export const LINK_COLOURS = { setting: "#8fb4ff", file: "#c9a2ff", several: "#f5b76b", path: BEST_COLOUR, unscored: "#4b5573", own: "#5b8cff" } as const;
/** Each starting point's colour (its file's), in order, round again past them. */
export const START_COLOURS = ["#8fb4ff", "#c9a2ff", "#6ee7c8", "#f5b76b", "#ff8fb1", "#a3e635"] as const;

export function startColour(start: number): string {
  return START_COLOURS[start % START_COLOURS.length]!;
}

/** Each side's colour, of sides compared on the ring (the first is the first side's), round again past them: no
 * state's colour, nor the scores', nor the mission ring's own. */
export const SIDE_COLOURS = ["#38bdf8", "#ff5fd2", "#c4b5fd", "#fdba74", "#bef264", "#e2e8f0"] as const;

export function sideColour(side: number): string {
  return SIDE_COLOURS[side % SIDE_COLOURS.length]!;
}

/** A pair's join where the compared side is not clearly ahead (where it is: the best's gold). */
export const PAIR_COLOUR = "#dfe6ff";
/** Round a dot that wears its sides' colours: how far out their band is, how far out the join of a pair on one dot
 * is, and how much further the dot's marks reach for them (its links and its name keep that much further off). */
const SIDE_BAND = 8.5;
const SIDE_JOIN = 12.5;
const SIDE_MARKS = 9;

/** What the ring's middle and the tree's root are called (what a click on either selects), and what their tip
 * says a click does. */
export const SHARED_SAYS = "What every configuration shares";
export const SHARED_CLICK = "click: everything they share, component by component";

/** The sides compared, on the ring (the Comparisons page's runs against runs). */
export interface RingSides {
  /** Each side's name and colour. */
  sides: readonly { name: string; colour: string }[];
  /** For each configuration, the sides (by index) with runs of it: its dot wears their colours. */
  of: readonly (readonly number[])[];
  /** The pairs joined: the baseline's configuration and the compared side's (the same: one both ran), what their
   * verdict says, and whether the compared side is clearly ahead (its join is gold). */
  pairs: readonly { from: number; to: number; ahead: boolean; says: string }[];
  /** What each configuration's dot says of its sides, by the pointer (each side's score of it). */
  says: readonly (readonly string[])[];
  /** The side each run is on, by its experiment (the first that has it): what a tree is split by, by side. */
  runs?: ReadonlyMap<string, string>;
}

const BACKGROUND = "#05060b";
const DIM = "#7f8bb0";
const MONO = "var(--mantine-font-family-monospace)";
/** A letter's width in each text the ring writes, in pixels (monospace: a change at 9.5px bold, a dot's name at 10px,
 * its file at 11px bold, a ring's name at 9px, the mission's at 12px bold), as wide as a browser draws them at most;
 * and how high each text's box is. */
const LETTER = 5.9;
const NAME_LETTER = 6.1;
const FILE_LETTER = 7;
const RING_LETTER = 6;
const MISSION_LETTER = 7.2;
const NAME_HIGH = 13;
const FILE_HIGH = 14;
/** How many of the changes the ring has no room for a dot's tip says one by one (a link's own tip says each). */
const UNWRITTEN_SAID = 6;
/** "★ best", as it is drawn. */
const STAR: Size = { width: 46, height: 15 };

interface Hover {
  x: number;
  y: number;
  lines: ReactNode[];
}

export interface RingGraphProps {
  overview: Overview;
  /** Each configuration's name (A0, A1, ...). */
  names: readonly string[];
  /** Each launch's number. */
  launchNumbers: ReadonlyMap<string, number>;
  /** The mission's name, written on its ring, and its kind's colour. */
  mission: string;
  colour: string;
  selected: number | null;
  onSelect: (index: number) => void;
  /** The configurations lit (a launch hovered): the rest fade; null: all shown. */
  lit: ReadonlySet<number> | null;
  /** What is shown of its runs while states are hidden (`shownRuns`; all of them when not given): a dot's ring,
   * marks and words are of its shown runs alone; one with none shown is left faint where it is, unnamed and not to
   * be clicked. */
  shown?: ShownRuns<Overview["experiments"][number]>;
  /** Clicking the middle (what every configuration shares): it is selected, in place of a configuration. */
  onMiddle?: () => void;
  /** The middle is the one selected: ringed as a selected dot is. */
  middleSelected?: boolean;
  /** Sides compared: each dot wears the colours of the sides with runs of it, and the pairs compared are joined. */
  sides?: RingSides;
  /** The configurations picked for comparison: each wears the pick's mark; while picking is on, a dot says it is
   * picked (not that it is selected), and what a click does. The click itself is `onSelect`, as its page gives it. */
  picking?: ConfigurationPicking;
}

/** What the ring writes while a dot is hovered (or none is): what each dot's name says (`file`: a starting dot's
 * file under it, null for none; left out where only the name has room), the links whose changes it writes, and where
 * each text is, if it has a place. */
interface Written {
  said: (index: number) => { name: string; file: string | null };
  changes: { index: number; from: number; to: number; text: string; colour: string; dim: boolean; shape: LinkShape }[];
  places: RingPlaces;
}

export function RingGraph(props: RingGraphProps) {
  const { overview } = props;
  const { ref, width: measured } = useSettledWidth();
  const width = Math.max(420, measured || 760);
  const by = scoredBy(overview);
  const files = useMemo(() => startNames(overview), [overview]);
  // The ring in the drawing's top, as high as its width asks; the drawing higher where a key would be under the ring.
  const ringHeight = Math.round(Math.min(780, Math.max(520, width * 0.86)));
  const keys = keySizes(overview.kind === "analysis", files, width);
  const height = heightWithKeys(width, ringHeight, keys);
  // Where the session files' key ends: the drawing's bottom, or the legend's top when it is over it.
  const filesEnd = height - keys.lift;
  // What the pointer is over, said by it: kept here, so moving over the drawing draws the tip again, not the drawing.
  const [hover, setHover] = useState<Hover | null>(null);
  const zoomed = useSvgZoom(width, height);
  const say = useCallback((event: React.MouseEvent, lines: ReactNode[]) => {
    const box = (event.currentTarget as Element).closest("svg")!.getBoundingClientRect();
    setHover({ x: event.clientX - box.left + 14, y: event.clientY - box.top + 10, lines });
  }, []);
  const unsay = useCallback(() => setHover(null), []);

  return (
    <div ref={ref} style={{ position: "relative", width: "100%" }}>
      <svg ref={zoomed.ref} width={width} height={height}
        role="img" aria-label="Configurations on the mission ring"
        style={{ display: "block", cursor: zoomed.zoomed ? "grab" : undefined }} onMouseLeave={unsay}>
        <g transform={zoomed.transform} ref={zoomed.group}>
          <RingDrawing {...props} width={width} height={height} ringHeight={ringHeight} say={say} unsay={unsay} />
        </g>
        <Legend x={LEGEND_X} y={height - 20} unscored={by.unscored} analysisMission={overview.kind === "analysis"} backdrop={zoomed.zoomed} />
        {overview.starts.length > 1 && zoomed.zoomed && (() => {
          const box = filesBox(files, width, filesEnd)!;
          return <rect x={box.x} y={box.y} width={box.width} height={box.height} rx={6} fill={BACKGROUND} fillOpacity={0.88} />;
        })()}
        {overview.starts.length > 1 && overview.starts.map((_, index) => (
          <g key={`file-${index}`}>
            <rect x={width - 25} y={filesEnd - 25 - (overview.starts.length - 1 - index) * 18} width={10} height={10} rx={2} fill={startColour(index)} />
            <text x={width - 32} y={filesEnd - 16 - (overview.starts.length - 1 - index) * 18} fontSize={11} fill={startColour(index)} fontFamily={MONO}
              textAnchor="end">{files[index]}</text>
          </g>
        ))}
      </svg>
      <ZoomButtons zoom={zoomed} label="the mission ring" style={{ top: 8, right: 8 }} />
      {hover && (
        <div className="mo-tooltip" role="tooltip" style={{ position: "absolute", left: Math.min(hover.x, width - 300), top: hover.y, pointerEvents: "none" }}>
          {hover.lines.map((line, index) => <div key={index}>{line}</div>)}
        </div>
      )}
    </div>
  );
}

/** What the ring zooms: drawn again only when what it shows changes (a dot hovered or selected, a launch lit), not
 * as the pointer moves, the tip follows it or a zoom settles. */
const RingDrawing = memo(function RingDrawing({ overview, names, launchNumbers, mission, colour, selected, onSelect, lit, shown: given,
  onMiddle, middleSelected = false, sides, picking, width, height, ringHeight, say, unsay }: RingGraphProps & {
  /** The drawing's size, and how high its top that holds the ring is (under it: only keys). */
  width: number; height: number; ringHeight: number;
  /** Say `lines` by the pointer (an event over the drawing), and say nothing. */
  say: (event: React.MouseEvent, lines: ReactNode[]) => void; unsay: () => void;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  // The link the pointer is on: lit, so it is plain which one its tip speaks of.
  const [lookedLink, setLookedLink] = useState<number | null>(null);

  const configurations = overview.configurations;
  const levels = useMemo(() => configurations.map((configuration) => configuration.level), [configurations]);
  const settings = useMemo(() => settingNames(overview.facts), [overview.facts]);
  const files = useMemo(() => startNames(overview), [overview]);
  const valueOf = useMemo(() => valueNames(overview), [overview]);
  const layout = useMemo(() => {
    const signature = configurations.map((configuration) => configuration.changes
      .map((fact) => `${String(fact).padStart(4, "0")}=${JSON.stringify(overview.facts[fact]?.values[0]?.value ?? null)}`).join("|"));
    const runs = configurations.map((configuration) => configuration.experiments.length);
    return ringLayout(configurations.map((configuration, index) => ({
      level: configuration.level, parent: configuration.parent ?? null, start: configuration.start, runs: runs[index]!,
    })), width, ringHeight, (a, b) => signature[a]!.localeCompare(signature[b]!) || a - b);
  }, [configurations, overview.facts, width, ringHeight]);
  // What links and names keep off: each dot with its marks, which reach further where it wears its sides' colours.
  const sided = sides !== undefined;
  const marked = useMemo(() => (sided ? { ...layout, dots: layout.dots.map((dot) => ({ ...dot, r: dot.r + SIDE_MARKS })) } : layout), [layout, sided]);
  const range = scoreRange(overview);
  const format = useMemo(() => scoreFormat(configurations.flatMap((configuration) => (configuration.score ? [configuration.score.mean] : []))),
    [configurations]);
  const by = scoredBy(overview);
  const shared = overview.shared.length + overview.facts.filter((_, index) => overview.facts[index]!.common).length;

  // Faint while others are lit: not the selected one, nor the best. A link, or a pair's join, is as its fainter end.
  const faded = useMemo(() => fadedBy(lit, selected, overview.best), [lit, selected, overview.best]);
  const shownOf = useMemo(() => given ?? shownRuns(configurations.length, overview.experiments, []), [given, configurations.length, overview.experiments]);
  const hidden = shownOf.hidden;
  const ghost = (index: number) => hidden.has(index);
  // What a dot says and marks of its runs is of those shown: the launches that ran them, the commits they ran on
  // (all of its own when none of its runs is hidden).
  const seen = useMemo(() => {
    const commitOf = new Map(overview.launches.map((launch) => [launch.launch, launch.commit]));
    return configurations.map((configuration, index) => {
      const runs = shownOf.of(index);
      const away = shownOf.hiddenOf(index);
      if (!away.length) return { runs, away, launches: configuration.launches, commits: configuration.commits };
      const launches = configuration.launches.filter((launch) => runs.some((run) => run.launch === launch));
      return { runs, away, launches, commits: [...new Set(launches.flatMap((launch) => commitOf.get(launch) ?? []))] };
    });
  }, [configurations, overview.launches, shownOf]);
  // Each link as drawn, whatever is looked at: its ends (along the path to the best when on it), shape, colour, words.
  const drawn = useMemo(() => {
    const onPath = new Set(overview.path_links);
    return overview.links.map((link, index) => {
      const { from, to } = drawnEnds(overview, index);
      const scored = !!configurations[link.a]!.score && !!configurations[link.b]!.score;
      const hot = onPath.has(index);
      // An arrowhead toward the better, when a verdict names one; on the path, toward the best, whatever it passes.
      const arrow = hot || (link.better !== null && link.better !== undefined && scored);
      // Clear of its dots' marks, the selected one's too.
      const shape = linkShape(marked, from, to, levels, { selected, head: arrow });
      // An analysis mission's link of its own settings alone: their colour.
      const own = link.kind === "setting" && link.settings.every((fact) => overview.facts[fact]?.source === false) && overview.kind === "analysis";
      const colour = hot ? LINK_COLOURS.path : !scored ? LINK_COLOURS.unscored : own ? LINK_COLOURS.own
        : LINK_COLOURS[link.kind as "setting" | "file" | "several"] ?? LINK_COLOURS.setting;
      const words = [...linkChanges(overview, link, from, to, settings)].join(" + ");
      const verdict = scored ? verdictText(link, to, format) : "";
      return { link, index, from, to, shape, scored, hot, colour, words, text: verdict ? `${words} ${verdict}` : words, arrow };
    });
  }, [overview, marked, levels, configurations, settings, format, selected]);
  const links = useMemo(() => drawn.map((item) => ({
    ...item, dim: [item.link.a, item.link.b].some((end) => faded(end) || hidden.has(end)),
  })), [drawn, faded, hidden]);
  // The pairs compared, joined: two dots by an arc, one dot both sides ran by a join over it (none of a dot hidden).
  const joined = useMemo(() => (sides?.pairs ?? []).filter((pair) => !hidden.has(pair.from) && !hidden.has(pair.to)), [sides, hidden]);
  const arcs = useMemo(() => joined.filter((pair) => pair.from !== pair.to).map((pair) => ({ ...pair, shape: pairArc(marked, pair.from, pair.to, selected) })),
    [joined, marked, selected]);
  const best = overview.best ?? null;
  // Every text of the ring with `looked` hovered (null: none), each where it is free: worked out once for each dot
  // while what is drawn stays, so the tip can say what a hover leaves out before the drawing is drawn with it.
  const writtenWith = useMemo(() => {
    const starts = overview.starts.map((start) => start.configuration);
    const keys = keyBoxes(overview.kind === "analysis", files, width, height);
    const unscored = scoredBy(overview);
    const kept = new Map<number | null, Written>();
    return (looked: number | null): Written => {
      const had = kept.get(looked);
      if (had) return had;
      // What a dot says by it: its name with its launches, and why it has no score when it is looked at (the
      // others: the grey dot and the legend say it); a starting dot's file under that, when there is one file (more:
      // their key names them) or the dot is looked at.
      const said = (index: number) => {
        const configuration = configurations[index]!;
        const lookedAt = looked === index || selected === index;
        const launches = launchesText(seen[index]!.launches.map((launch) => launchNumbers.get(launch)));
        const why = !lookedAt ? "" : configuration.experiments.length === 0 ? (overview.kind === "analysis" ? " · not analysed" : " · not run")
          : configuration.score?.mean === undefined && unscored.analysis ? ` · ${unscored.unscored}` : "";
        const file = starts[configuration.start] === index && (starts.length === 1 || lookedAt) ? files[configuration.start] ?? "" : null;
        return { name: `${names[index]}${launches ? ` ${launches}` : ""}${why}`, file };
      };
      // The changes of the hovered dot's links, none of a link faded away.
      const changes = looked === null ? [] : links.filter((item) => !item.dim && item.text && (item.link.a === looked || item.link.b === looked));
      const named = configurations.map((_, index) => index).filter((index) => !hidden.has(index));
      const places = placeRingTexts(marked, {
        mission: { width: mission.length * MISSION_LETTER + 20, height: 18 },
        best: best === null || hidden.has(best) ? null : { dot: best, ...STAR },
        // Among the dots not looked at, the best's name first.
        names: [...named.filter((index) => index === best), ...named.filter((index) => index !== best)].map((index) => {
          const { name, file } = said(index);
          const alone = { width: name.length * NAME_LETTER + 2, height: NAME_HIGH };
          return file === null ? { dot: index, ...alone }
            : { dot: index, width: Math.max(alone.width, file.length * FILE_LETTER), height: NAME_HIGH + FILE_HIGH, alone };
        }),
        changes: changes.map((item) => ({ link: item.index, middle: item.shape.middle, width: item.text.length * LETTER + 12, height: 15 })),
        rings: layout.rings.map((_, index) => ({ width: ringName(index).length * RING_LETTER + 4, height: 12 })),
      }, {
        hovered: looked, selected, starts,
        // No name is written over a pair's arc, as over the path to the best.
        links: [...links.filter((item) => !item.dim).map((item) => ({ shape: item.shape, path: item.hot })),
          ...arcs.map((arc) => ({ shape: arc.shape, path: true }))],
        keys,
      }, { width, height });
      const made = { said, changes, places };
      kept.set(looked, made);
      return made;
    };
  }, [overview, configurations, layout, marked, links, arcs, files, names, launchNumbers, mission, selected, hidden, seen, best, width, height]);
  const written = writtenWith(hovered);

  // A link's change with the way it goes: `A0 → A1: lr → 3e-4`.
  const changeSays = (from: number, to: number, change: string) => `${names[from]} → ${names[to]}: ${change}`;
  const dotLines = (index: number): ReactNode[] => {
    const configuration = configurations[index]!;
    const changes = configuration.changes.map((fact) => {
      const value = overview.facts[fact]!.values[index]!;
      return `${settings[fact]} → ${shortText(valueOf(value.value, value.present), 48)}`;
    });
    const score = configuration.score;
    const { runs, away, launches, commits } = seen[index]!;
    // Its links' changes that the ring has no free place for while it is hovered.
    const hovering = writtenWith(index);
    const unwritten = hovering.changes.filter((item) => !hovering.places.changes.has(item.index));
    return [
      <b key="name">{names[index]} · {files[configuration.start]}{configuration.level > 1 ? ` · level ${configuration.level}` : " as written"}{best === index ? " · ★ best" : ""}</b>,
      configuration.experiments.length === 0 ? "no experiment ran it"
        : score ? `${by.tag} ${format(score.mean)}${score.std !== null && score.std !== undefined ? ` ±${format(score.std)}` : ""} ${by.over(score.n)}`
          : by.analysis ? "not analysed: no analysis of its checkpoints with this entry" : "no finished run with the outcome",
      // Each side's own score of it, and what the pair joined on it came to.
      ...(sides?.says[index] ?? []),
      ...joined.filter((pair) => pair.from === index && pair.to === index).map((pair) => pair.says),
      ...(configuration.so_far && runs.some((run) => run.state === "running")
        ? [`running: ${format(configuration.so_far.mean)} so far (${configuration.so_far.n})`] : []),
      // How its shown runs stand, when not all are done; and, in words, that some are hidden.
      ...(runStateCounts(runs).some(({ state }) => state !== "finished") || away.length
        ? [`its runs: ${[runStatesText(runs), hiddenRunsText(away)].filter(Boolean).join(" · ")}`] : []),
      ...(configuration.unread ? [`${configuration.unread} not here: fetch to read`] : []),
      ...(pickSays(picking, index) !== null ? [<i key="pick">{pickSays(picking, index)}</i>] : []),
      ...(changes.length ? [`changes: ${changes.join(", ")}`] : []),
      ...(launches.length ? [`launches ${launches.map((launch) => `#${launchNumbers.get(launch) ?? "?"}`).join(" ")}`] : []),
      ...(commits.length > 1 ? [`ran on ${commits.length} commits (${commits.map((commit) => commit.slice(0, 7)).join(", ")}): its runs' code may differ`] : []),
      ...(best === index && overview.rivals.length
        ? [`best by its mean only: not clearly better than ${overview.rivals.slice(0, 4).map((rival) => names[rival]).join(", ")}${overview.rivals.length > 4 ? ` and ${overview.rivals.length - 4} more` : ""}`]
        : overview.rivals.includes(index) ? ["not clearly worse than the best"] : []),
      ...(unwritten.length ? [
        <i key="unwritten">no room on the ring for {plural(unwritten.length, "change")} on its links:</i>,
        ...unwritten.slice(0, UNWRITTEN_SAID).map((item) => changeSays(item.from, item.to, item.text)),
        ...(unwritten.length > UNWRITTEN_SAID ? [`and ${unwritten.length - UNWRITTEN_SAID} more: a link hovered says its own`] : []),
      ] : []),
    ];
  };

  return (
    <>
        {layout.rings.map((radius, index) => {
          // Its name, small, on its ring where it is free: how far from its own starting dot.
          const place = written.places.rings.get(index);
          return (
            <g key={`ring-${index}`} aria-label={`Level ${index + 1}`}>
              <title>{ringSays(index)}</title>
              <circle cx={layout.cx} cy={layout.cy} r={radius} fill="none" stroke={colour} strokeOpacity={0.17} strokeDasharray="2 5" />
              {place && (
                <text x={place.x + place.width / 2} y={place.y + 9} fontSize={9} fill={DIM} fillOpacity={0.75} textAnchor="middle" fontFamily={MONO}
                  stroke={BACKGROUND} strokeWidth={3} paintOrder="stroke">
                  {ringName(index)}
                </text>
              )}
            </g>
          );
        })}
        {glowStrokes(2.5, 0.85).map((glow) => (
          <circle key={`outer-glow-${glow.strokeWidth}`} cx={layout.cx} cy={layout.cy} r={layout.outer} fill="none" stroke={colour} {...glow} />
        ))}
        <circle cx={layout.cx} cy={layout.cy} r={layout.outer} fill="none" stroke={colour} strokeWidth={2.5} strokeOpacity={0.85} />
        <rect {...written.places.mission} rx={9} fill={BACKGROUND} />
        <text x={layout.cx} y={written.places.mission.y + 13} fontSize={12} fill={colour} textAnchor="middle" fontWeight={700} fontFamily={MONO}>{mission}</text>
        {overview.starts.map((start, index) => {
          const dot = layout.dots[start.configuration]!;
          return <line key={`spoke-${index}`} x1={layout.cx} y1={layout.cy} x2={dot.x} y2={dot.y} stroke={colour} strokeOpacity={0.45} strokeDasharray="2 3" />;
        })}
        <g aria-label={SHARED_SAYS} role="button" tabIndex={0} className="mo-dot" aria-pressed={onMiddle ? middleSelected : undefined}
          onClick={onMiddle} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onMiddle?.(); } }}
          onMouseMove={(event) => say(event, [...middleLines(overview, settings, files), ...(onMiddle ? [SHARED_CLICK] : [])])} onMouseLeave={unsay}>
          {middleSelected && <circle cx={layout.cx} cy={layout.cy} r={layout.middle + 6} fill="none" stroke="#fff" strokeWidth={1.6} strokeOpacity={0.85} />}
          {glowStrokes(2).map((glow) => (
            <circle key={`middle-glow-${glow.strokeWidth}`} cx={layout.cx} cy={layout.cy} r={layout.middle} fill="none" stroke={colour} {...glow} />
          ))}
          <circle cx={layout.cx} cy={layout.cy} r={layout.middle} fill={colour} fillOpacity={0.1} stroke={colour} strokeWidth={2} />
          <text x={layout.cx} y={layout.cy - 1} fontSize={10.5} fill={colour} textAnchor="middle" fontWeight={700}>shared</text>
          <text x={layout.cx} y={layout.cy + 12} fontSize={10} fill={colour} textAnchor="middle" fontFamily={MONO}>{shared}</text>
        </g>
        {links.map(({ link, index, from, to, words, shape, colour: stroke, hot, scored, dim, arrow }) => {
          const { width, opacity, dash, head } = linkLook(overview, link, { hot, scored, dim });
          return (
            <g key={`link-${index}`} aria-label={`Link ${names[link.a]} – ${names[link.b]}`} data-kind={link.kind} data-path={hot || undefined}
              data-looked={(lookedLink === index && !dim) || undefined}
              onMouseEnter={() => setLookedLink(index)}
              onMouseMove={(event) => say(event, [<b key="t">{names[link.a]} – {names[link.b]}</b>, ...(words ? [changeSays(from, to, words)] : []),
                verdictSays(link, names, format, by.tag), ...cautionsSay(link)])}
              onMouseLeave={() => { unsay(); setLookedLink((was) => (was === index ? null : was)); }}>
              <path d={shape.d} fill="none" stroke="transparent" strokeWidth={10} />
              <LinkLine shape={shape} colour={stroke} width={width} opacity={opacity} dash={dash} glow={hot && !dim ? opacity : 0} head={arrow ? head : null} />
              {/* The two ran on code that differs: its verdict may be the code's. */}
              {scored && link.cautions.includes("code") && (
                <circle cx={shape.middle.x} cy={shape.middle.y} r={2.4} fill={CODE_COLOUR} fillOpacity={dim ? 0.1 : 0.9} stroke={BACKGROUND} strokeWidth={0.8} aria-label="Code differs" />
              )}
            </g>
          );
        })}
        {/* The link looked at, again over every other: the same line brighter (its colour lighter, at full strength,
            a little wider), its head with it, and no glow: one would blur its dashes. One faded away stays so. */}
        {links.filter((item) => item.index === lookedLink && !item.dim).map(({ link, index, shape, colour: stroke, hot, scored, arrow }) => {
          const { width, dash } = linkLook(overview, link, { hot, scored, dim: false });
          return (
            <g key={`looked-${index}`} pointerEvents="none" aria-hidden data-lit-link={index}>
              <LinkLine shape={shape} colour={litColour(stroke)} width={width + LIT_WIDER} opacity={1} dash={dash} glow={0} head={arrow ? 1 : null} />
            </g>
          );
        })}
        {arcs.map((arc) => (
          <g key={`pair-${arc.from}-${arc.to}`} aria-label={`Pair ${names[arc.from]} – ${names[arc.to]}`} data-ahead={arc.ahead || undefined}
            opacity={faded(arc.from) || faded(arc.to) ? 0.15 : 1}
            onMouseMove={(event) => say(event, [<b key="t">{names[arc.from]} – {names[arc.to]}</b>, arc.says])} onMouseLeave={unsay}>
            <path d={arc.shape.d} fill="none" stroke="transparent" strokeWidth={10} />
            <PairLine d={arc.shape.d} ahead={arc.ahead} />
          </g>
        ))}
        {configurations.map((configuration, index) => {
          const dot = layout.dots[index]!;
          const ring = startColour(configuration.start);
          const hollow = configuration.experiments.length === 0;
          const score = configuration.score?.mean;
          const fill = range ? scoreColour(score, range.worst, range.best) : scoreColour(score, 0, 1);
          const place = written.places.names.get(index);
          const said = written.said(index);
          const dim = faded(index);
          const away = ghost(index);
          const { runs, away: hiddenRuns, commits } = seen[index]!;
          const picked = picking?.picked.has(index) ?? false;
          const refused = picking?.on ? picking.refused(index) : null;
          return (
            <g key={`dot-${index}`} className="mo-dot" role="button" tabIndex={away ? -1 : 0} opacity={away ? 0.07 : dim ? 0.18 : 1}
              pointerEvents={away ? "none" : undefined} data-hidden={away || undefined}
              aria-label={`${names[index]}${score !== undefined ? ` ${format(score)}` : hollow ? " no experiment" : ` ${by.unscored}`}${away ? " (hidden)" : ""}${picked ? " picked" : ""}`}
              aria-pressed={picking?.on ? picked : selected === index} aria-disabled={refused !== null || undefined}
              style={refused !== null ? { cursor: "not-allowed" } : undefined} data-level={configuration.level} data-x={dot.x.toFixed(1)} data-y={dot.y.toFixed(1)}
              onClick={() => onSelect(index)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") onSelect(index); }}
              onMouseEnter={() => setHovered(index)} onMouseMove={(event) => say(event, dotLines(index))}
              onMouseLeave={() => { unsay(); setHovered(null); }}>
              {!away && runs.some((run) => run.state === "running") && <Wave cx={dot.x} cy={dot.y} r={dot.r + 4} />}
              {/* Inside: its score (a disc in the scores' colours; none: dark, "–"); around it, its shown runs' states
                  in Home's colours (all done: green). Nothing else rings a dot but the selection, outside that. */}
              {hollow ? (
                <circle className="mo-dot-ring" cx={dot.x} cy={dot.y} r={dot.r} fill="#090b14" stroke="#5f6a8c" strokeWidth={1.4} strokeDasharray="3 3" />
              ) : score === undefined ? (
                <>
                  <circle className="mo-dot-ring" cx={dot.x} cy={dot.y} r={dot.r} fill="#161c2e" stroke={BACKGROUND} strokeWidth={1.5} />
                  <text x={dot.x} y={dot.y + 4} fontSize={12} fill={DIM} textAnchor="middle" fontWeight={700} fontFamily={MONO}>–</text>
                </>
              ) : (
                <>
                  <Halo id={`mo-halo-${index}`} cx={dot.x} cy={dot.y} r={dot.r} spread={10} colour={fill} opacity={0.24} />
                  <circle className="mo-dot-ring" cx={dot.x} cy={dot.y} r={dot.r} fill={fill} stroke={BACKGROUND} strokeWidth={1.5} />
                  <text x={dot.x} y={dot.y + 4} fontSize={Math.max(8, Math.min(11.5, dot.r * 0.75))} fill={inkOn(fill)} textAnchor="middle" fontWeight={700}
                    fontFamily={MONO}>{short(format(score))}</text>
                </>
              )}
              <StateArcs cx={dot.x} cy={dot.y} r={dot.r + 4.5} runs={runs} hidden={hiddenRuns.length} />
              {/* Its runs (those shown) are of more than one commit: the same settings on code that may differ. */}
              {commits.length > 1 && (
                <circle cx={dot.x + (dot.r + 4.5) * 0.71} cy={dot.y + (dot.r + 4.5) * 0.71} r={3} fill={CODE_COLOUR} stroke={BACKGROUND} strokeWidth={1}
                  aria-label={`Ran on ${commits.length} commits`} />
              )}
              {sides && (sides.of[index]?.length ?? 0) > 0 && (
                <SideBand cx={dot.x} cy={dot.y} r={dot.r + SIDE_BAND} sides={sides.of[index]!.map((side) => sides.sides[side]!)} />
              )}
              {joined.filter((pair) => pair.from === index && pair.to === index).map((pair) => (
                <g key="pair" aria-label={`Pair on ${names[index]}`} data-ahead={pair.ahead || undefined}>
                  <PairLine d={arcRound(dot.x, dot.y, dot.r + SIDE_JOIN, -Math.PI / 2 - JOIN_HALF, -Math.PI / 2 + JOIN_HALF)} ahead={pair.ahead} />
                </g>
              ))}
              {selected === index && <circle cx={dot.x} cy={dot.y} r={dot.r + 9 + (sided ? SIDE_MARKS : 0)} fill="none" stroke="#fff" strokeWidth={1.6} strokeOpacity={0.85} />}
              {picked && <PickMark cx={dot.x} cy={dot.y} r={dot.r + 4.5} />}
              {place && (
                <text x={place.x + place.width / 2} y={place.y + 10} fontSize={10} textAnchor="middle" fontFamily={MONO}
                  fill={overview.starts.length > 1 ? ring : score === undefined ? "#5f6a8c" : DIM} fillOpacity={overview.starts.length > 1 && score === undefined ? 0.7 : 1}>
                  {said.name}
                </text>
              )}
              {place && said.file !== null && place.height > NAME_HIGH && (
                <text x={place.x + place.width / 2} y={place.y + NAME_HIGH + 11} fontSize={11} fill={ring} textAnchor="middle" fontWeight={700} fontFamily={MONO}>
                  {said.file}
                </text>
              )}
              {best === index && written.places.best && (
                <text x={written.places.best.x + STAR.width / 2} y={written.places.best.y + 12} fontSize={11.5} fill={BEST_COLOUR} textAnchor="middle" fontWeight={700}>★ best</text>
              )}
            </g>
          );
        })}
        {written.changes.map((item) => {
          const box = written.places.changes.get(item.index);
          if (!box) return null;
          const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
          const { middle } = item.shape;
          // Moved well off its link: a thin line back to it.
          const far = Math.hypot(x - middle.x, y - middle.y) > 24;
          return (
            <g key={`label-${item.index}`} pointerEvents="none" opacity={item.dim ? 0.1 : 1} aria-label={`Label ${item.text}`}>
              {far && <line x1={middle.x} y1={middle.y} x2={Math.max(box.x, Math.min(middle.x, box.x + box.width))}
                y2={Math.max(box.y, Math.min(middle.y, box.y + box.height))} stroke={item.colour} strokeOpacity={0.45} strokeWidth={0.8} />}
              <rect x={box.x} y={box.y} width={box.width} height={box.height} rx={7} fill={BACKGROUND} fillOpacity={0.94} stroke={item.colour} strokeOpacity={0.5} />
              <text x={box.x + box.width / 2} y={box.y + box.height / 2 + 3.4} fontSize={9.5} fill={item.colour} textAnchor="middle" fontFamily={MONO} fontWeight={700}>
                {item.text}
              </text>
            </g>
          );
        })}
    </>
  );
});

/** How far to either side of a dot's top the join of the pair on it reaches (radians). */
const JOIN_HALF = 0.72;

/** An arc round (`cx`, `cy`) from angle `from` to `to`, clockwise (the screen's y down). */
function arcRound(cx: number, cy: number, r: number, from: number, to: number): string {
  const point = (angle: number) => `${cx + r * Math.cos(angle)},${cy + r * Math.sin(angle)}`;
  return `M${point(from)} A${r},${r} 0 ${to - from > Math.PI ? 1 : 0} 1 ${point(to)}`;
}

/** The band round a dot in its sides' colours: a share each, the first side's from the dot's bottom round its left
 * (two sides: the first on the left, the second on the right). */
export function SideBand({ cx, cy, r, sides, width = 3 }: { cx: number; cy: number; r: number; sides: readonly { name: string; colour: string }[]; width?: number }) {
  const said = `Of ${sides.map((side) => side.name).join(" and ")}`;
  if (sides.length === 1) return <circle cx={cx} cy={cy} r={r} fill="none" stroke={sides[0]!.colour} strokeWidth={width} aria-label={said} />;
  const share = (Math.PI * 2) / sides.length;
  const gap = 0.2;
  return (
    <g aria-label={said} pointerEvents="none">
      {sides.map((side, index) => (
        <path key={side.name} d={arcRound(cx, cy, r, Math.PI / 2 + index * share + gap / 2, Math.PI / 2 + (index + 1) * share - gap / 2)}
          fill="none" stroke={side.colour} strokeWidth={width} />
      ))}
    </g>
  );
}

/** A pair's join as it is drawn: gold and glowing where the compared side is clearly ahead, plain otherwise. */
function PairLine({ d, ahead }: { d: string; ahead: boolean }) {
  const width = ahead ? 2.2 : 1.4;
  return (
    <>
      {ahead && glowStrokes(width, 0.9).map((under) => <path key={`glow-${under.strokeWidth}`} d={d} fill="none" stroke={BEST_COLOUR} {...under} />)}
      <path d={d} fill="none" stroke={ahead ? BEST_COLOUR : PAIR_COLOUR} strokeOpacity={ahead ? 0.95 : 0.6} strokeWidth={width} strokeLinecap="round" />
    </>
  );
}

/** How much wider the link looked at is drawn than at rest (Home's lit line: 1.6 for 1). */
const LIT_WIDER = 0.6;

/** How a link is drawn at rest: its line's width, strength and dashes, and its arrowhead's strength. */
function linkLook(overview: Overview, link: Overview["links"][number], { hot, scored, dim }: { hot: boolean; scored: boolean; dim: boolean }) {
  return {
    width: hot ? 2.3 : link.kind === "setting" || !scored ? 1.2 : 1.7,
    opacity: dim ? 0.08 : hot ? 0.95 : !scored ? 0.4 : link.kind === "setting" ? 0.45 : 0.8,
    // The path through configurations with no score yet: dashed, as such links are.
    dash: hot ? (overview.path_scored ? undefined : "6 4")
      : link.kind === "several" ? "6 4" : !scored ? "2 3" : link.verdict === "one_run" ? "4 3" : undefined,
    head: dim ? 0.1 : hot || link.kind !== "setting" ? 1 : 0.55,
  };
}

/** A link as it is drawn: its glow under it (`glow`: how strong, 0 for none), its line, and its arrowhead (`head`:
 * how strong, null for none). */
function LinkLine({ shape, colour, width, opacity, dash, glow, head }: {
  shape: LinkShape; colour: string; width: number; opacity: number; dash: string | undefined; glow: number; head: number | null;
}) {
  return (
    <>
      {glow > 0 && glowStrokes(width, glow).map((under) => (
        <path key={`glow-${under.strokeWidth}`} d={shape.d} fill="none" stroke={colour} strokeDasharray={dash} {...under} />
      ))}
      <path d={shape.d} fill="none" stroke={colour} strokeOpacity={opacity} strokeWidth={width} strokeDasharray={dash} />
      {head !== null && <path d={arrowhead(shape.tip)} fill={colour} fillOpacity={head} aria-label="Its arrowhead" />}
    </>
  );
}

/** A ring's name: its dots as written (the first), or how many settings they changed from their own starting dot. */
export function ringName(index: number): string {
  return index === 0 ? "as written" : `+${index}`;
}

function ringSays(index: number): string {
  return index === 0 ? "Level 1: each session file as written (its starting dot)"
    : `Level ${index + 1}: ${plural(index, "setting")} changed from its own starting dot`;
}

/** A score without its leading zero (`.761`), to fit in a dot. */
function short(text: string): string {
  return text.replace(/^(-?)0\./, "$1.");
}


function middleLines(overview: Overview, settings: readonly string[], files: readonly string[]): ReactNode[] {
  const shown = [
    ...overview.shared.map((fact) => `${fact.address} = ${valueText(fact.value, fact.present)}`),
    ...overview.facts.flatMap((fact, index) => (fact.common
      ? [`${settings[index]} = ${valueText(overview.starts[0]?.written[index]?.value, overview.starts[0]?.written[index]?.present ?? true)} (some recipes change it)`]
      : [])),
  ];
  return [
    <b key="t">What every session file shares ({shown.length})</b>,
    `session file${files.length > 1 ? "s" : ""}: ${files.join(", ")}`,
    ...shown.slice(0, 14),
    ...(shown.length > 14 ? [`… and ${shown.length - 14} more`] : []),
  ];
}

const LEGEND_X = 18;
/** How wide the legend is from there: its longest row (what rings a dot), as a browser draws it at most. */
const LEGEND_WIDE = 276;

/** The legend's rows of link kinds, under its two rows of what a dot says. */
const legendRows = (analysisMission: boolean) => (analysisMission ? 3 : 2) + 3;

/** How far each key reaches from its bottom corner of the drawing, sideways and up: the legend's (left), and the
 * session files' (right; none for one file). In a drawing too narrow for the two side by side the files' key is over
 * the legend, `lift` (the legend's height) above the drawing's bottom. */
function keySizes(analysisMission: boolean, files: readonly string[], width: number): { left: Size; right: Size | null; lift: number } {
  const left = { width: LEGEND_X + LEGEND_WIDE, height: 20 + (legendRows(analysisMission) - 1) * 16 + 2 * 18 + 12 };
  if (files.length < 2) return { left, right: null, lift: 0 };
  const wide = 4 + filesWide(files);
  const lift = left.width + wide > width ? left.height : 0;
  return { left, right: { width: wide, height: 32 + (files.length - 1) * 18 + lift }, lift };
}

/** Where the keys are drawn, in the drawing as it is first shown: nothing of the ring is written over them. */
function keyBoxes(analysisMission: boolean, files: readonly string[], width: number, height: number): Box[] {
  const { left, right } = keySizes(analysisMission, files, width);
  return [{ x: 0, y: height - left.height, ...left }, ...(right ? [{ x: width - right.width, y: height - right.height, ...right }] : [])];
}

/** How wide the key of the session files is: its longest name and its mark. */
function filesWide(files: readonly string[]): number {
  return Math.max(...files.map((file) => file.length)) * FILE_LETTER + 36;
}

/** Where the key of the session files is drawn, by the drawing's right edge, ending at `end`; none for one file. */
function filesBox(files: readonly string[], width: number, end: number) {
  if (files.length < 2) return null;
  const wide = filesWide(files);
  return { x: width - 4 - wide, y: end - 32 - (files.length - 1) * 18, width: wide, height: files.length * 18 + 6 };
}

function Legend({ x, y, unscored, analysisMission, backdrop }: {
  x: number; y: number; unscored: string; analysisMission: boolean;
  /** Over a zoomed drawing: on a ground of its own, to be read. */
  backdrop: boolean;
}) {
  const rows: [string, string | undefined, string][] = analysisMission ? [
    [LINK_COLOURS.setting, undefined, "a source setting"],
    [LINK_COLOURS.file, undefined, "the other session file"],
    [LINK_COLOURS.own, undefined, "its own setting"],
  ] : [
    [LINK_COLOURS.setting, undefined, "one setting"],
    [LINK_COLOURS.file, undefined, "the session file"],
  ];
  rows.push(
    [LINK_COLOURS.several, "6 4", "several at once"],
    [LINK_COLOURS.unscored, "2 3", `${unscored}: no head`],
    [LINK_COLOURS.path, undefined, "the path to the best"],
  );
  // Over the links: what a dot says, inside it and round it.
  const top = y - (rows.length - 1) * 16;
  const dots = top - 2 * 18;
  return (
    <g aria-label="Legend">
      {backdrop && <rect x={x - 8} y={dots - 12} width={LEGEND_WIDE + 8} height={rows.length * 16 + 2 * 18 + 8} rx={6} fill={BACKGROUND} fillOpacity={0.88} />}
      <g aria-label="Inside a dot: its score, from violet (the worst) to gold (the best)">
        {SCORE_RAMP.map((colour, at) => <rect key={colour} x={x + at * 5.6} y={dots - 5} width={5.6} height={10} fill={colour} />)}
        <text x={x + 36} y={dots + 4} fontSize={11} fill={DIM}>inside: the score, violet to gold (best)</text>
      </g>
      <g aria-label="Round a dot: how its runs stand, in Home's colours">
        <circle cx={x + 14} cy={dots + 18} r={4} fill={scoreColour(0.5, 0, 1)} />
        <StateArcs cx={x + 14} cy={dots + 18} r={7} runs={[{ state: "finished" }, { state: "failed" }, { state: "running" }, { state: "stopped" }]} />
        <text x={x + 36} y={dots + 22} fontSize={11} fill={DIM}>round it: its runs, as on Home (done green)</text>
      </g>
      {rows.map(([colour, dash, text], index) => (
        <g key={text}>
          <line x1={x} y1={top + index * 16} x2={x + 28} y2={top + index * 16} stroke={colour} strokeWidth={1.8} strokeDasharray={dash} />
          <text x={x + 36} y={top + index * 16 + 4} fontSize={11} fill={DIM}>{text}</text>
        </g>
      ))}
    </g>
  );
}
