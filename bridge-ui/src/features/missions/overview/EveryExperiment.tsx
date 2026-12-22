/** Every experiment across the settings (parallel coordinates): an axis per
 * launch, session file and setting the configurations differ in and the
 * outcome (better at the top), a line per experiment through its values;
 * the selected configuration's lines glowing. Dragging along an axis keeps
 * the lines inside that part of it (on several axes: inside all); a click on
 * an axis lets it go. A line clicked selects its configuration. */

import { useElementSize } from "@mantine/hooks";
import { type PointerEvent as ReactPointerEvent, useMemo, useState } from "react";

import { experimentLines, keptLines } from "./effects";
import { type Overview, scoreColour, scoreFormat, scoreRange, valueText } from "./overview";

const DIM = "#7f8bb0";
const MONO = "var(--mantine-font-family-monospace)";
const HEIGHT = 250;
const [TOP, BOTTOM, LEFT, RIGHT] = [34, 18, 46, 64];
const SELECTED = "#fde68a";

export interface EveryExperimentProps {
  overview: Overview;
  mission: string;
  names: readonly string[];
  launchNumbers: ReadonlyMap<string, number>;
  selected: number | null;
  onSelect: (index: number) => void;
  /** The configurations lit (a launch hovered): the rest fade; null: all shown. */
  lit: ReadonlySet<number> | null;
}

export function EveryExperiment({ overview, mission, names, launchNumbers, selected, onSelect, lit }: EveryExperimentProps) {
  const { ref, width: measured } = useElementSize();
  const width = Math.max(560, measured || 1100);
  const { axes, lines } = useMemo(() => experimentLines(overview, mission), [overview, mission]);
  const [ranges, setRanges] = useState<Map<string, [number, number]>>(new Map());
  const [brushing, setBrushing] = useState<{ axis: string; from: number; to: number } | null>(null);
  const kept = useMemo(() => (ranges.size ? keptLines(lines, axes, ranges) : null), [lines, axes, ranges]);

  const x = (axis: number) => (axes.length === 1 ? width / 2 : LEFT + (axis / (axes.length - 1)) * (width - LEFT - RIGHT));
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
    at.forEach((value, axis) => {
      if (value === null) { open = false; return; }
      d += `${open ? "L" : "M"}${x(axis)},${y(value)} `;
      open = true;
    });
    return d.trim();
  };
  const ordered = [...lines].sort((a, b) => Number(a.configuration === selected) - Number(b.configuration === selected));

  return (
    <div ref={ref} style={{ position: "relative", width: "100%" }}>
      <svg width={width} height={HEIGHT} role="img" aria-label="Every experiment across the settings" style={{ display: "block" }}
        onPointerMove={(event) => brushing && setBrushing({ ...brushing, to: share(pointerY(event)) })}
        onPointerUp={endBrush} onPointerLeave={endBrush}>
        <defs>
          <filter id="pc-glow" filterUnits="userSpaceOnUse" x={0} y={0} width={width} height={HEIGHT}>
            <feGaussianBlur stdDeviation="2.4" result="blur" />
            <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
        </defs>
        {ordered.map((line) => {
          const experiment = overview.experiments[line.experiment]!;
          const chosen = line.configuration === selected;
          const out = (kept !== null && !kept.has(line.experiment)) || (lit !== null && !lit.has(line.configuration));
          const tint = range ? scoreColour(overview.configurations[line.configuration]?.score?.mean ?? experiment.value, range.worst, range.best) : DIM;
          const d = path(line.at);
          return (
            <g key={experiment.experiment} style={{ cursor: "pointer" }} onClick={() => onSelect(line.configuration)}
              aria-label={`${experiment.name} of ${names[line.configuration]}${kept !== null ? (kept.has(line.experiment) ? " kept" : " left out") : ""}`}>
              <title>{`#${launchNumbers.get(experiment.launch) ?? "?"} ${experiment.name} · ${names[line.configuration]}${experiment.value !== null && experiment.value !== undefined ? ` · ${format(experiment.value)}` : ` · ${experiment.state ?? "not read"}`}`}</title>
              <path d={d} fill="none" stroke="transparent" strokeWidth={8} />
              <path d={d} fill="none" stroke={chosen ? SELECTED : tint} strokeWidth={chosen ? 2.6 : 1.2}
                strokeOpacity={out ? 0.06 : chosen ? 0.95 : 0.45} strokeDasharray={experiment.value === null || experiment.value === undefined ? "3 3" : undefined}
                filter={chosen && !out ? "url(#pc-glow)" : undefined} />
            </g>
          );
        })}
        {axes.map((axis, index) => {
          const kept = brushing?.axis === axis.key ? [brushing.from, brushing.to] as const : ranges.get(axis.key);
          const ticks: { at: number; text: string }[] = axis.values
            ? axis.values.map((value, at) => ({
              at: axis.values!.length === 1 ? 0.5 : at / (axis.values!.length - 1),
              text: axis.key === "launch" ? `#${launchNumbers.get(String(value)) ?? "?"}` : valueText(value),
            }))
            : axis.range ? [0, 0.5, 1].map((at) => ({ at, text: format(axis.range![0] + (axis.range![1] - axis.range![0]) * at) })) : [];
          const last = index === axes.length - 1;
          return (
            <g key={axis.key} aria-label={`Axis ${axis.name}`}>
              <line x1={x(index)} x2={x(index)} y1={TOP} y2={HEIGHT - BOTTOM} stroke="#3b4a73" strokeWidth={1.2} />
              <text x={x(index)} y={TOP - 14} fontSize={11.5} fontWeight={700} fill="#dfe6ff" textAnchor={last ? "end" : index === 0 ? "start" : "middle"}>
                {axis.name}
              </text>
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
    </div>
  );
}
