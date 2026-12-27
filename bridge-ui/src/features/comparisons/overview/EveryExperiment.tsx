/** Every experiment across the settings (parallel coordinates): an axis per
 * launch, session file and setting the configurations differ in, each growing
 * upwards, the step each outcome was read at, and last the outcome (its own:
 * in the scores' colours, saying which way is better); a line per experiment
 * through its values (the best's in its gold); the selected configuration's
 * lines glowing white. Dragging along an axis keeps the lines inside
 * that part of it (on several axes: inside all); a click on an axis lets it
 * go. An axis' name dragged sideways (or Alt and an arrow) moves it among the
 * others; the × after a setting's hides its axis, as a tree's column is hidden
 * (in every tree and here, by the setting's name), and the list at the left
 * shows one again. A line clicked selects its configuration. */

import { type PointerEvent as ReactPointerEvent, useMemo, useState } from "react";

import { movedLevel } from "../../launches/experimentTree";
import { useHiddenLevels } from "../../launches/hiddenLevels";
import { AddColumn } from "../../../ui/AddColumn";
import { shortNumber } from "../../../ui/axis";
import { useRemembered } from "../../../ui/kept";
import { useSettledWidth } from "../../../ui/settledWidth";
import { glowStrokes } from "../../../ui/glow";
import { configurationRuns } from "./configurationTree";
import { experimentLines, keptLines, scaleTicks, STEP_AXIS } from "./effects";
import { BEST_COLOUR, type Overview, scoreColour, scoreFormat, scoreRange, valueNames } from "./overview";

const DIM = "#7f8bb0";
const MONO = "var(--mantine-font-family-monospace)";
const HEIGHT = 250;
const [TOP, BOTTOM, LEFT, RIGHT] = [42, 18, 46, 64];
const OUTCOME = "#5ce1ff";
/** How far a name moves before it is dragged, not clicked (px). */
const DRAG_FROM = 4;
/** The selected configuration's lines: white, as the selected is page-wide (gold is the best's). */
const SELECTED = "#ffffff";

export interface EveryExperimentProps {
  overview: Overview;
  mission: string;
  /** What its choices are remembered by (its overview's). */
  keptBy: string;
  names: readonly string[];
  launchNumbers: ReadonlyMap<string, number>;
  selected: number | null;
  onSelect: (index: number) => void;
  /** The configurations lit (a launch hovered): the rest fade; null: all shown. */
  lit: ReadonlySet<number> | null;
}

export function EveryExperiment({ overview, mission, keptBy, names, launchNumbers, selected, onSelect, lit }: EveryExperimentProps) {
  const valueOf = useMemo(() => valueNames(overview), [overview]);
  const { ref, width: measured } = useSettledWidth();
  const width = Math.max(560, measured || 1100);
  // The settings a reader hid have no axis: hidden here or as a tree's column, by the same name.
  const every = useMemo(() => configurationRuns(overview, mission), [overview, mission]);
  const hiding = useHiddenLevels(every);
  const { axes, lines } = useMemo(() => experimentLines(overview, mission, hiding.runs), [overview, mission, hiding.runs]);
  const hideable = (key: string) => every.runs.some((run) => run.values.has(key));
  const offers = hiding.hidden.map((level) => {
    const name = every.names.get(level) ?? level;
    return { key: level, name, label: `Show the ${name} axis`, note: "hidden in every tree" };
  });
  const [ranges, setRanges] = useState<Map<string, [number, number]>>(new Map());
  const [brushing, setBrushing] = useState<{ axis: string; from: number; to: number } | null>(null);
  // A part kept of an axis since hidden keeps nothing out.
  const kept = useMemo(() => {
    const drawn = new Map([...ranges].filter(([key]) => axes.some((axis) => axis.key === key)));
    return drawn.size ? keptLines(lines, axes, drawn) : null;
  }, [lines, axes, ranges]);
  // The axes in the order asked (the outcome last, always): each axis' index in `axes` at its place.
  const [asked, setAsked] = useRemembered<string[]>(`missionOverview:axes:${keptBy}`, []);
  const movable = axes.filter((axis) => axis.key !== "outcome").map((axis) => axis.key);
  const order = [...asked.filter((key) => movable.includes(key)), ...movable.filter((key) => !asked.includes(key))];
  const placed = [...order, ...axes.filter((axis) => axis.key === "outcome").map((axis) => axis.key)]
    .map((key) => axes.findIndex((axis) => axis.key === key));
  const [moving, setMoving] = useState<{ key: string; x0: number; x: number } | null>(null);
  const moveAxis = (key: string, to: number) => setAsked(movedLevel(order, key, to));

  const spacing = axes.length === 1 ? 0 : (width - LEFT - RIGHT) / (axes.length - 1);
  const x = (place: number) => (axes.length === 1 ? width / 2 : LEFT + place * spacing);
  const pointerX = (event: ReactPointerEvent) => event.clientX - (event.currentTarget as Element).closest("svg")!.getBoundingClientRect().left;
  const endMove = () => {
    if (!moving) return;
    const from = order.indexOf(moving.key);
    if (Math.abs(moving.x - moving.x0) >= DRAG_FROM && spacing > 0) moveAxis(moving.key, Math.round(from + (moving.x - moving.x0) / spacing));
    setMoving(null);
  };
  const y = (at: number) => TOP + (1 - at) * (HEIGHT - TOP - BOTTOM);
  const share = (pixel: number) => Math.min(1, Math.max(0, 1 - (pixel - TOP) / (HEIGHT - TOP - BOTTOM)));
  const range = scoreRange(overview);
  const format = scoreFormat(overview.experiments.flatMap((experiment) => (experiment.value !== null && experiment.value !== undefined ? [experiment.value] : [])));
  const pointerY = (event: ReactPointerEvent) => event.clientY - (event.currentTarget as Element).closest("svg")!.getBoundingClientRect().top;

  const endBrush = () => {
    if (!brushing) return;
    const next = new Map(ranges);
    if (Math.abs(brushing.to - brushing.from) < 0.02) next.delete(brushing.axis);
    else next.set(brushing.axis, [Math.min(brushing.from, brushing.to), Math.max(brushing.from, brushing.to)]);
    setRanges(next);
    setBrushing(null);
  };

  const path = (at: readonly (number | null)[]) => {
    let d = "";
    let open = false;
    placed.forEach((axis, place) => {
      const value = at[axis];
      if (value === null || value === undefined) { open = false; return; }
      d += `${open ? "L" : "M"}${x(place)},${y(value)} `;
      open = true;
    });
    return d.trim();
  };
  const ordered = useMemo(() => [...lines].sort((a, b) => Number(a.configuration === selected) - Number(b.configuration === selected)),
    [lines, selected]);
  const stepAxis = axes.find((axis) => axis.key === STEP_AXIS);

  // The lines: drawn again when what they show changes, not as a part of an axis is dragged or an axis moved.
  const placedKey = placed.join(",");
  const drawnLines = useMemo(() => ordered.map((line) => {
    const experiment = overview.experiments[line.experiment]!;
    const chosen = line.configuration === selected;
    const out = (kept !== null && !kept.has(line.experiment)) || (lit !== null && !lit.has(line.configuration));
    const tint = line.configuration === overview.best ? BEST_COLOUR
      : range ? scoreColour(overview.configurations[line.configuration]?.score?.mean ?? experiment.value, range.worst, range.best) : DIM;
    const d = path(line.at);
    return (
      <g key={experiment.experiment} style={{ cursor: "pointer" }} onClick={() => onSelect(line.configuration)}
        aria-label={`${experiment.name} of ${names[line.configuration]}${kept !== null ? (kept.has(line.experiment) ? " kept" : " left out") : ""}`}>
        <title>{`#${launchNumbers.get(experiment.launch) ?? "?"} ${experiment.name} · ${names[line.configuration]}${experiment.value !== null && experiment.value !== undefined ? ` · ${format(experiment.value)}` : ` · ${experiment.state ?? "not read"}`}${stepAxis && experiment.value !== null && experiment.value !== undefined && experiment.value_step !== null && experiment.value_step !== undefined ? ` · ${stepAxis.name} ${shortNumber(experiment.value_step)}` : ""}`}</title>
        <path d={d} fill="none" stroke="transparent" strokeWidth={8} />
        {chosen && !out && glowStrokes(2.6, 0.95).map((glow) => <path key={glow.strokeWidth} d={d} fill="none" stroke={SELECTED} {...glow} />)}
        <path d={d} fill="none" stroke={chosen ? SELECTED : tint} strokeWidth={chosen ? 2.6 : 1.2}
          strokeOpacity={out ? 0.06 : chosen ? 0.95 : 0.45} strokeDasharray={experiment.value === null || experiment.value === undefined ? "3 3" : undefined} />
      </g>
    );
  }), [ordered, placedKey, width, kept, lit, selected, overview, names, launchNumbers, onSelect]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div ref={ref} style={{ position: "relative", width: "100%" }}>
      <svg width={width} height={HEIGHT} role="img"
        aria-label="Every experiment across the settings" style={{ display: "block" }}
        onPointerMove={(event) => {
          if (brushing) setBrushing({ ...brushing, to: share(pointerY(event)) });
          if (moving) setMoving({ ...moving, x: pointerX(event) });
        }}
        onPointerUp={() => { endBrush(); endMove(); }} onPointerLeave={() => { endBrush(); endMove(); }}>
        <defs>
          {range && (
            <linearGradient id="pc-outcome" x1={0} y1={1} x2={0} y2={0}>
              {[0, 0.25, 0.5, 0.75, 1].map((at) => {
                const [least, most] = range.worst < range.best ? [range.worst, range.best] : [range.best, range.worst];
                return <stop key={at} offset={at} stopColor={scoreColour(least + (most - least) * at, range.worst, range.best)} />;
              })}
            </linearGradient>
          )}
        </defs>
        {drawnLines}
        {placed.map((axisAt, index) => {
          const axis = axes[axisAt]!;
          const outcome = axis.key === "outcome";
          const place = order.indexOf(axis.key);
          const shifted = moving?.key === axis.key && Math.abs(moving.x - moving.x0) >= DRAG_FROM ? moving.x - moving.x0 : 0;
          const kept = brushing?.axis === axis.key ? [brushing.from, brushing.to] as const : ranges.get(axis.key);
          const ticks: { at: number; text: string }[] = axis.values
            ? axis.values.map((value, at) => ({
              at: axis.values!.length === 1 ? 0.5 : at / (axis.values!.length - 1),
              text: axis.key === "launch" ? `#${launchNumbers.get(String(value)) ?? "?"}` : valueOf(value),
            }))
            : axis.range && axis.key === STEP_AXIS ? scaleTicks(axis.range).map(({ at, value }) => ({ at, text: shortNumber(value) }))
            // A scale of one value: one tick, where its lines are.
            : axis.range ? (axis.range[0] === axis.range[1] ? [0.5] : [0, 0.5, 1])
              .map((at) => ({ at, text: format(axis.range![0] + (axis.range![1] - axis.range![0]) * at) })) : [];
          const last = index === axes.length - 1;
          return (
            <g key={axis.key} aria-label={`Axis ${axis.name}`} transform={shifted ? `translate(${shifted}, 0)` : undefined}>
              {outcome && range
                ? <rect x={x(index) - 3} y={TOP} width={6} height={HEIGHT - TOP - BOTTOM} rx={3} fill="url(#pc-outcome)" opacity={0.85} aria-label={`${axis.name}: the scores' colours`} />
                : <line x1={x(index)} x2={x(index)} y1={TOP} y2={HEIGHT - BOTTOM} stroke={shifted ? "#5ce1ff" : "#3b4a73"} strokeWidth={1.2} />}
              {outcome ? (
                <g aria-label={`Outcome ${axis.name}, ${axis.better === "down" ? "lower" : "higher"} is better`}>
                  <text x={x(index)} y={TOP - 22} fontSize={11.5} fontWeight={700} fill={OUTCOME} textAnchor="end">{axis.name}</text>
                  <text x={x(index)} y={TOP - 9} fontSize={10} fill={OUTCOME} fillOpacity={0.8} textAnchor="end">
                    {axis.better === "down" ? "lower is better ↓" : "higher is better ↑"}
                  </text>
                </g>
              ) : (
                <g role="button" tabIndex={0} style={{ cursor: shifted ? "grabbing" : "grab", outline: "none" }}
                  aria-label={`Axis ${axis.name}: drag it sideways, or Alt and an arrow key, to move it`}
                  onPointerDown={(event: ReactPointerEvent<SVGGElement>) => {
                    if (event.button !== 0) return;
                    (event.currentTarget.ownerSVGElement as Element | null)?.setPointerCapture?.(event.pointerId);
                    const at = pointerX(event);
                    setMoving({ key: axis.key, x0: at, x: at });
                  }}
                  onKeyDown={(event) => {
                    if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
                    event.preventDefault();
                    moveAxis(axis.key, place + (event.key === "ArrowLeft" ? -1 : 1));
                  }}>
                  <title>{`${axis.name}: ${axis.about ? `${axis.about} · ` : ""}drag sideways to move it`}</title>
                  <rect x={x(index) - (index === 0 ? 4 : axis.name.length * 3.4 + 6)} y={TOP - 30} width={axis.name.length * 6.8 + 12} height={20} rx={5}
                    fill={shifted ? "#123042" : "transparent"} />
                  <text x={x(index)} y={TOP - 16} fontSize={11.5} fontWeight={700} fill={shifted ? "#5ce1ff" : "#dfe6ff"} textAnchor={index === 0 ? "start" : "middle"}>
                    {axis.name}
                  </text>
                </g>
              )}
              {hideable(axis.key) && (
                <text x={x(index) + (index === 0 ? axis.name.length * 6.8 + 4 : axis.name.length * 3.4 + 5)} y={TOP - 16} fontSize={11} fill={DIM}
                  role="button" tabIndex={0} aria-label={`Hide the ${axis.name} axis`} style={{ cursor: "pointer", outline: "none" }}
                  onPointerDown={(event) => event.stopPropagation()} onClick={() => hiding.hide(axis.key)}
                  onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); hiding.hide(axis.key); } }}>
                  <title>{`Hide the ${axis.name} axis: here and as a column of every tree`}</title>×
                </text>
              )}
              {ticks.map((tick) => (
                <g key={`${axis.key}-${tick.at}`}>
                  <rect x={x(index) - 2.5} y={y(tick.at) - 2.5} width={5} height={5} fill="#8fa3e0" />
                  <text x={last ? x(index) + 7 : x(index) - 6} y={y(tick.at) + 3.5} fontSize={10} fill={DIM} fontFamily={MONO} textAnchor={last ? "start" : "end"}
                    stroke="#05060b" strokeWidth={3} paintOrder="stroke">
                    {tick.text.length > 12 ? `${tick.text.slice(0, 11)}…` : tick.text}
                  </text>
                </g>
              ))}
              {kept && (
                <rect x={x(index) - 6} y={y(Math.max(kept[0], kept[1]))} width={12} height={Math.abs(y(kept[0]) - y(kept[1]))} rx={3}
                  fill="#5ce1ff" fillOpacity={0.18} stroke="#5ce1ff" strokeOpacity={0.8} aria-label={`${axis.name} kept`} />
              )}
              <rect x={x(index) - 12} y={TOP} width={24} height={HEIGHT - TOP - BOTTOM} fill="transparent" style={{ cursor: "ns-resize" }}
                role="slider" aria-label={`Keep a part of ${axis.name}`} aria-valuemin={0} aria-valuemax={1}
                aria-valuetext={ranges.has(axis.key) ? "a part kept" : "all of it"}
                onPointerDown={(event: ReactPointerEvent<SVGRectElement>) => {
                  if (event.button !== 0) return;
                  event.stopPropagation();
                  (event.currentTarget.ownerSVGElement as Element | null)?.setPointerCapture?.(event.pointerId);
                  const at = share(pointerY(event));
                  setBrushing({ axis: axis.key, from: at, to: at });
                }} />
            </g>
          );
        })}
      </svg>
      {/* The axes hidden (here, or as a tree's column), to show again. */}
      {offers.length > 0 && (
        <AddColumn offers={offers} onAdd={hiding.show} label="Show an axis hidden" heading="Hidden axes"
          none="Every axis is shown" style={{ top: 6, left: 8 }} />
      )}
    </div>
  );
}
