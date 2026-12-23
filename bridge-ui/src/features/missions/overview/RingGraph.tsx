/** The mission ring: every configuration of the mission's launches, on the
 * ring of its level round what every session file shares (the middle), at
 * the angle of the configuration it grew from; each linked to those it
 * differs from least, the arrow toward the better, the path to the best
 * glowing. Hovering a dot says what it is; clicking selects it. */

import { memo, type ReactNode, useCallback, useMemo, useState } from "react";

import { useSettledWidth } from "../../../ui/settledWidth";
import { useSvgZoom, ZoomButtons } from "../../../ui/svgZoom";

import { Halo, glowStrokes } from "./glow";
import { BEST_COLOUR, cautionsSay, CODE_COLOUR, drawnEnds, inkOn, launchesText, linkChanges, type Overview, SCORE_RAMP, scoreColour, scoredBy, scoreFormat, scoreRange, settingNames, shortText, startNames, valueNames, valueText, verdictSays, verdictText } from "./overview";
import { arrowhead, linkShape, placeDotNames, placeLabels, ringLayout } from "./ringLayout";
import { runStateCounts, runStateText, runsOfConfigurations } from "./runStates";
import { StateArcs, Wave } from "./StateMarks";
import { plural } from "../describe";

/** Each link kind's colour; the path's (the best's gold); and a link whose ends have no score. */
export const LINK_COLOURS = { setting: "#8fb4ff", file: "#c9a2ff", several: "#f5b76b", path: BEST_COLOUR, unscored: "#4b5573", own: "#5b8cff" } as const;
/** Each starting point's colour (its file's), in order, round again past them. */
export const START_COLOURS = ["#8fb4ff", "#c9a2ff", "#6ee7c8", "#f5b76b", "#ff8fb1", "#a3e635"] as const;

export function startColour(start: number): string {
  return START_COLOURS[start % START_COLOURS.length]!;
}

const BACKGROUND = "#05060b";
const DIM = "#7f8bb0";
const MONO = "var(--mantine-font-family-monospace)";
/** A label's letters' width, in pixels (monospace at 9.5px). */
const LETTER = 5.9;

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
  /** The configurations hidden (by their runs' states): left faint where they are, unnamed and not to be clicked. */
  hidden?: ReadonlySet<number>;
  /** Clicking the middle. */
  onMiddle?: () => void;
}

const NONE: ReadonlySet<number> = new Set();

export function RingGraph(props: RingGraphProps) {
  const { overview } = props;
  const { ref, width: measured } = useSettledWidth();
  const width = Math.max(420, measured || 760);
  const height = Math.round(Math.min(780, Math.max(520, width * 0.86)));
  // What the pointer is over, said by it: kept here, so moving over the drawing draws the tip again, not the drawing.
  const [hover, setHover] = useState<Hover | null>(null);
  const zoomed = useSvgZoom(width, height);
  const say = useCallback((event: React.MouseEvent, lines: ReactNode[]) => {
    const box = (event.currentTarget as Element).closest("svg")!.getBoundingClientRect();
    setHover({ x: event.clientX - box.left + 14, y: event.clientY - box.top + 10, lines });
  }, []);
  const unsay = useCallback(() => setHover(null), []);
  const by = scoredBy(overview);
  const files = useMemo(() => startNames(overview), [overview]);

  return (
    <div ref={ref} style={{ position: "relative", width: "100%" }}>
      <svg ref={zoomed.ref} width={width} height={height}
        role="img" aria-label="Configurations on the mission ring"
        style={{ display: "block", cursor: zoomed.zoomed ? "grab" : undefined }} onMouseLeave={unsay}>
        <g transform={zoomed.transform} ref={zoomed.group}>
          <RingDrawing {...props} width={width} height={height} say={say} unsay={unsay} />
        </g>
        <Legend x={LEGEND_X} y={height - 20} unscored={by.unscored} analysisMission={overview.kind === "analysis"} backdrop={zoomed.zoomed} />
        {overview.starts.length > 1 && zoomed.zoomed && (() => {
          const box = filesBox(files, width, height)!;
          return <rect x={box.x} y={box.y} width={box.width} height={box.height} rx={6} fill={BACKGROUND} fillOpacity={0.88} />;
        })()}
        {overview.starts.length > 1 && overview.starts.map((_, index) => (
          <g key={`file-${index}`}>
            <rect x={width - 25} y={height - 25 - (overview.starts.length - 1 - index) * 18} width={10} height={10} rx={2} fill={startColour(index)} />
            <text x={width - 32} y={height - 16 - (overview.starts.length - 1 - index) * 18} fontSize={11} fill={startColour(index)} fontFamily={MONO}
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
const RingDrawing = memo(function RingDrawing({ overview, names, launchNumbers, mission, colour, selected, onSelect, lit, hidden = NONE,
  onMiddle, width, height, say, unsay }: RingGraphProps & {
  width: number; height: number;
  /** Say `lines` by the pointer (an event over the drawing), and say nothing. */
  say: (event: React.MouseEvent, lines: ReactNode[]) => void; unsay: () => void;
}) {
  const [hovered, setHovered] = useState<number | null>(null);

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
    })), width, height, (a, b) => signature[a]!.localeCompare(signature[b]!) || a - b);
  }, [configurations, overview.facts, width, height]);
  const range = scoreRange(overview);
  const format = useMemo(() => scoreFormat(configurations.flatMap((configuration) => (configuration.score ? [configuration.score.mean] : []))),
    [configurations]);
  const by = scoredBy(overview);
  const shared = overview.shared.length + overview.facts.filter((_, index) => overview.facts[index]!.common).length;

  const faded = (index: number) => lit !== null && !lit.has(index);
  const ghost = (index: number) => hidden.has(index);
  const runsOf = useMemo(() => runsOfConfigurations(overview.experiments), [overview.experiments]);
  // Each link as drawn, whatever is looked at: its ends (along the path to the best when on it), shape, colour, words.
  const drawn = useMemo(() => {
    const onPath = new Set(overview.path_links);
    return overview.links.map((link, index) => {
      const { from, to } = drawnEnds(overview, index);
      const shape = linkShape(layout, from, to, levels);
      const scored = !!configurations[link.a]!.score && !!configurations[link.b]!.score;
      const hot = onPath.has(index);
      // An analysis mission's link of its own settings alone: their colour.
      const own = link.kind === "setting" && link.settings.every((fact) => overview.facts[fact]?.source === false) && overview.kind === "analysis";
      const colour = hot ? LINK_COLOURS.path : !scored ? LINK_COLOURS.unscored : own ? LINK_COLOURS.own
        : LINK_COLOURS[link.kind as "setting" | "file" | "several"] ?? LINK_COLOURS.setting;
      const words = [...linkChanges(overview, link, from, to, settings)].join(" + ");
      const verdict = scored ? verdictText(link, to, format) : "";
      // An arrowhead toward the better, when a verdict names one; on the path, toward the best, whatever it passes.
      const arrow = hot || (link.better !== null && link.better !== undefined && scored);
      return { link, index, from, to, shape, scored, hot, colour, text: verdict ? `${words} ${verdict}` : words, arrow };
    });
  }, [overview, layout, levels, configurations, settings, format]);
  const links = drawn.map((item) => ({
    ...item,
    // Named where it is looked at: the path to the best, and the links of the dot hovered or selected.
    named: !ghost(item.link.a) && !ghost(item.link.b)
      && (item.hot || hovered === item.link.a || hovered === item.link.b || selected === item.link.a || selected === item.link.b),
    dim: faded(item.link.a) || faded(item.link.b) || ghost(item.link.a) || ghost(item.link.b),
  }));
  const labelled = links.filter((item) => item.named && item.text)
    .sort((a, b) => Number(b.hot) - Number(a.hot));
  const best = overview.best ?? null;
  const keys = useMemo(() => keyBoxes(overview.kind === "analysis", files, width, height), [overview.kind, files, width, height]);
  // A starting dot's file under it: when there is one file (more: the legend names them), or the dot is looked at.
  const fileUnder = (index: number) => overview.starts[configurations[index]!.start]?.configuration === index
    && (overview.starts.length === 1 || hovered === index || selected === index);
  // What each dot says by it: its name (with its launches), a starting point's file under that; ★ best over the best.
  const nameOf = (index: number) => {
    const configuration = configurations[index]!;
    const launches = launchesText(configuration.launches.map((launch) => launchNumbers.get(launch)));
    // Why it has no score: said by the dot looked at (the others: the grey dot and the legend say it).
    const lookedAt = hovered === index || selected === index;
    const said = !lookedAt ? "" : configuration.experiments.length === 0 ? (overview.kind === "analysis" ? " · not analysed" : " · not run")
      : configuration.score?.mean === undefined && by.analysis ? ` · ${by.unscored}` : "";
    return { name: `${names[index]}${launches ? ` ${launches}` : ""}${said}`, file: fileUnder(index) ? files[configuration.start] ?? "" : null };
  };
  const starred = best === null ? [] : [{ x: layout.dots[best]!.x - 26, y: layout.dots[best]!.y - layout.dots[best]!.r - 24, width: 52, height: 14 }];
  // Where each name is written: clear of every dot and of the others, those looked at first (always written), then
  // the best, the starting points and the rest, each where it is free or not at all (its dot says it when hovered).
  const looked = [selected, hovered].filter((index): index is number => index !== null && index !== undefined);
  const order = [...new Set([...looked, ...(best === null ? [] : [best]),
    ...configurations.flatMap((configuration, index) => (overview.starts[configuration.start]?.configuration === index ? [index] : [])),
    ...configurations.map((_, index) => index)])].filter((index) => !ghost(index));
  const namePlaces = placeDotNames(order.map((index) => {
    const { name, file } = nameOf(index);
    return { index, width: Math.max(name.length * 6, (file?.length ?? 0) * 7), height: file === null ? 13 : 27, givesWay: !looked.includes(index) };
  }), layout.dots, [...starred, ...keys], { width, height });
  const boxes = placeLabels(labelled.map((item) => ({ middle: item.shape.middle, width: item.text.length * LETTER + 12, height: 15 })),
    layout.dots, [...namePlaces.values(), ...starred, ...keys], { width, height });

  const dotLines = (index: number): ReactNode[] => {
    const configuration = configurations[index]!;
    const changes = configuration.changes.map((fact) => {
      const value = overview.facts[fact]!.values[index]!;
      return `${settings[fact]} → ${shortText(valueOf(value.value, value.present), 48)}`;
    });
    const score = configuration.score;
    return [
      <b key="name">{names[index]} · {files[configuration.start]}{configuration.level > 1 ? ` · level ${configuration.level}` : " as written"}</b>,
      configuration.experiments.length === 0 ? "no experiment ran it"
        : score ? `${by.tag} ${format(score.mean)}${score.std !== null && score.std !== undefined ? ` ±${format(score.std)}` : ""} ${by.over(score.n)}`
          : by.analysis ? "not analysed: no analysis of its checkpoints with this entry" : "no finished run with the outcome",
      ...(configuration.so_far ? [`running: ${format(configuration.so_far.mean)} so far (${configuration.so_far.n})`] : []),
      ...(runStateCounts(runsOf.get(index) ?? []).some(({ state }) => state !== "finished")
        ? [`its runs: ${runStateCounts(runsOf.get(index) ?? []).map(({ state, count }) => `${count} ${runStateText(state)}`).join(", ")}`] : []),
      ...(configuration.unread ? [`${configuration.unread} not here: fetch to read`] : []),
      ...(changes.length ? [`changes: ${changes.join(", ")}`] : []),
      ...(configuration.launches.length ? [`launches ${configuration.launches.map((launch) => `#${launchNumbers.get(launch) ?? "?"}`).join(" ")}`] : []),
      ...(configuration.commits.length > 1 ? [`ran on ${configuration.commits.length} commits (${configuration.commits.map((commit) => commit.slice(0, 7)).join(", ")}): its runs' code may differ`] : []),
      ...(best === index && overview.rivals.length
        ? [`best by its mean only: not clearly better than ${overview.rivals.slice(0, 4).map((rival) => names[rival]).join(", ")}${overview.rivals.length > 4 ? ` and ${overview.rivals.length - 4} more` : ""}`]
        : overview.rivals.includes(index) ? ["not clearly worse than the best"] : []),
    ];
  };

  return (
    <>
        {layout.rings.map((radius, index) => {
          // Its name, small and on one line out from the middle: how far from its own starting dot.
          const angle = (208 * Math.PI) / 180;
          const [bx, by] = [layout.cx + radius * Math.cos(angle), layout.cy + radius * Math.sin(angle)];
          return (
            <g key={`ring-${index}`} aria-label={`Level ${index + 1}`}>
              <circle cx={layout.cx} cy={layout.cy} r={radius} fill="none" stroke={colour} strokeOpacity={0.17} strokeDasharray="2 5" />
              <text x={bx} y={by + 3} fontSize={9} fill={DIM} fillOpacity={0.75} textAnchor="middle" fontFamily={MONO}
                stroke={BACKGROUND} strokeWidth={3} paintOrder="stroke">
                {ringName(index)}
                <title>{ringSays(index)}</title>
              </text>
            </g>
          );
        })}
        {glowStrokes(2.5, 0.85).map((glow) => (
          <circle key={`outer-glow-${glow.strokeWidth}`} cx={layout.cx} cy={layout.cy} r={layout.outer} fill="none" stroke={colour} {...glow} />
        ))}
        <circle cx={layout.cx} cy={layout.cy} r={layout.outer} fill="none" stroke={colour} strokeWidth={2.5} strokeOpacity={0.85} />
        <rect x={layout.cx - (mission.length * 7.2 + 20) / 2} y={layout.cy - layout.outer - 9} width={mission.length * 7.2 + 20} height={18} rx={9} fill={BACKGROUND} />
        <text x={layout.cx} y={layout.cy - layout.outer + 4} fontSize={12} fill={colour} textAnchor="middle" fontWeight={700} fontFamily={MONO}>{mission}</text>
        {overview.starts.map((start, index) => {
          const dot = layout.dots[start.configuration]!;
          return <line key={`spoke-${index}`} x1={layout.cx} y1={layout.cy} x2={dot.x} y2={dot.y} stroke={colour} strokeOpacity={0.45} strokeDasharray="2 3" />;
        })}
        <g aria-label={`Shared by every session file: ${shared} settings`} role="button" tabIndex={0} className="mo-dot"
          onClick={onMiddle} onKeyDown={(event) => { if (event.key === "Enter") onMiddle?.(); }}
          onMouseMove={(event) => say(event, middleLines(overview, settings, files))} onMouseLeave={unsay}>
          {glowStrokes(2).map((glow) => (
            <circle key={`middle-glow-${glow.strokeWidth}`} cx={layout.cx} cy={layout.cy} r={layout.middle} fill="none" stroke={colour} {...glow} />
          ))}
          <circle cx={layout.cx} cy={layout.cy} r={layout.middle} fill={colour} fillOpacity={0.1} stroke={colour} strokeWidth={2} />
          <text x={layout.cx} y={layout.cy - 1} fontSize={10.5} fill={colour} textAnchor="middle" fontWeight={700}>shared</text>
          <text x={layout.cx} y={layout.cy + 12} fontSize={10} fill={colour} textAnchor="middle" fontFamily={MONO}>{shared}</text>
        </g>
        {links.map(({ link, index, shape, colour: stroke, hot, scored, dim, arrow }) => {
          const width = hot ? 2.3 : link.kind === "setting" || !scored ? 1.2 : 1.7;
          const opacity = dim ? 0.08 : hot ? 0.95 : !scored ? 0.4 : link.kind === "setting" ? 0.45 : 0.8;
          // The path through configurations with no score yet: dashed, as such links are.
          const dash = hot ? (overview.path_scored ? undefined : "6 4")
            : link.kind === "several" ? "6 4" : !scored ? "2 3" : link.verdict === "one_run" ? "4 3" : undefined;
          return (
            <g key={`link-${index}`} aria-label={`Link ${names[link.a]} – ${names[link.b]}`} data-kind={link.kind} data-path={hot || undefined}
              onMouseMove={(event) => say(event, [<b key="t">{names[link.a]} – {names[link.b]}</b>, verdictSays(link, names, format, by.tag), ...cautionsSay(link)])}
              onMouseLeave={unsay}>
              <path d={shape.d} fill="none" stroke="transparent" strokeWidth={10} />
              {hot && !dim && glowStrokes(width, opacity).map((glow) => (
                <path key={`glow-${glow.strokeWidth}`} d={shape.d} fill="none" stroke={stroke} strokeDasharray={dash} {...glow} />
              ))}
              <path d={shape.d} fill="none" stroke={stroke} strokeOpacity={opacity} strokeWidth={width} strokeDasharray={dash} />
              {arrow && (
                <path d={arrowhead(shape.tip)} fill={stroke} fillOpacity={dim ? 0.1 : hot || link.kind !== "setting" ? 1 : 0.55} aria-label="Its arrowhead" />
              )}
              {/* The two ran on code that differs: its verdict may be the code's. */}
              {scored && link.cautions.includes("code") && (
                <circle cx={shape.middle.x} cy={shape.middle.y} r={2.4} fill={CODE_COLOUR} fillOpacity={dim ? 0.1 : 0.9} stroke={BACKGROUND} strokeWidth={0.8} aria-label="Code differs" />
              )}
            </g>
          );
        })}
        {configurations.map((configuration, index) => {
          const dot = layout.dots[index]!;
          const ring = startColour(configuration.start);
          const hollow = configuration.experiments.length === 0;
          const score = configuration.score?.mean;
          const fill = range ? scoreColour(score, range.worst, range.best) : scoreColour(score, 0, 1);
          const place = namePlaces.get(index);
          const said = nameOf(index);
          const dim = faded(index);
          const away = ghost(index);
          return (
            <g key={`dot-${index}`} className="mo-dot" role="button" tabIndex={away ? -1 : 0} opacity={away ? 0.07 : dim ? 0.18 : 1}
              pointerEvents={away ? "none" : undefined} data-hidden={away || undefined}
              aria-label={`${names[index]}${score !== undefined ? ` ${format(score)}` : hollow ? " no experiment" : ` ${by.unscored}`}${away ? " (hidden)" : ""}`}
              aria-pressed={selected === index} data-level={configuration.level} data-x={dot.x.toFixed(1)} data-y={dot.y.toFixed(1)}
              onClick={() => onSelect(index)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") onSelect(index); }}
              onMouseEnter={() => setHovered(index)} onMouseMove={(event) => say(event, dotLines(index))}
              onMouseLeave={() => { unsay(); setHovered(null); }}>
              {!away && runsOf.get(index)?.some((run) => run.state === "running") && <Wave cx={dot.x} cy={dot.y} r={dot.r + 4} />}
              {/* Inside: its score (a disc in the scores' colours; none: dark, "–"); around it, its runs' states in
                  Home's colours (all done: green). Nothing else rings a dot but the selection, outside that. */}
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
              <StateArcs cx={dot.x} cy={dot.y} r={dot.r + 4.5} runs={runsOf.get(index) ?? []} />
              {/* Its runs are of more than one commit: the same settings on code that may differ. */}
              {configuration.commits.length > 1 && (
                <circle cx={dot.x + (dot.r + 4.5) * 0.71} cy={dot.y + (dot.r + 4.5) * 0.71} r={3} fill={CODE_COLOUR} stroke={BACKGROUND} strokeWidth={1}
                  aria-label={`Ran on ${configuration.commits.length} commits`} />
              )}
              {selected === index && <circle cx={dot.x} cy={dot.y} r={dot.r + 9} fill="none" stroke="#fff" strokeWidth={1.6} strokeOpacity={0.85} />}
              {place && (
                <text x={place.x + place.width / 2} y={place.y + 10} fontSize={10} textAnchor="middle" fontFamily={MONO}
                  fill={overview.starts.length > 1 ? ring : score === undefined ? "#5f6a8c" : DIM} fillOpacity={overview.starts.length > 1 && score === undefined ? 0.7 : 1}>
                  {said.name}
                </text>
              )}
              {place && said.file !== null && (
                <text x={place.x + place.width / 2} y={place.y + 24} fontSize={11} fill={ring} textAnchor="middle" fontWeight={700} fontFamily={MONO}>
                  {said.file}
                </text>
              )}
              {best === index && !away && (
                <text x={dot.x} y={dot.y - dot.r - 12} fontSize={11.5} fill={BEST_COLOUR} textAnchor="middle" fontWeight={700}>★ best</text>
              )}
            </g>
          );
        })}
        {labelled.map((item, position) => {
          const box = boxes[position]!;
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

/** The legend's rows of link kinds, under its two rows of what a dot says. */
const legendRows = (analysisMission: boolean) => (analysisMission ? 3 : 2) + 3;

/** Where the legend is drawn (its rows' last at `y`) and the session files' key (more than one file), in the
 * drawing as it is first shown: kept clear of names and labels, as a dot is. */
function keyBoxes(analysisMission: boolean, files: readonly string[], width: number, height: number) {
  const top = height - 20 - (legendRows(analysisMission) - 1) * 16 - 2 * 18 - 12;
  const legend = { x: LEGEND_X - 8, y: top, width: 230, height: height - top };
  const both = filesBox(files, width, height);
  return both ? [legend, both] : [legend];
}

/** Where the key of the session files is drawn, by the drawing's bottom right; none for one file. */
function filesBox(files: readonly string[], width: number, height: number) {
  if (files.length < 2) return null;
  const wide = Math.max(...files.map((file) => file.length)) * 6.8 + 36;
  return { x: width - 4 - wide, y: height - 32 - (files.length - 1) * 18, width: wide, height: files.length * 18 + 6 };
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
      {backdrop && <rect x={x - 8} y={dots - 12} width={230} height={rows.length * 16 + 2 * 18 + 8} rx={6} fill={BACKGROUND} fillOpacity={0.88} />}
      <g aria-label="Inside a dot: its score, lighter is better">
        {SCORE_RAMP.map((colour, at) => <rect key={colour} x={x + at * 5.6} y={dots - 5} width={5.6} height={10} fill={colour} />)}
        <text x={x + 36} y={dots + 4} fontSize={11} fill={DIM}>inside: the score, lighter is better</text>
      </g>
      <g aria-label="Round a dot: how its runs stand, in Home's colours">
        <circle cx={x + 14} cy={dots + 18} r={4} fill="#9583f5" />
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
