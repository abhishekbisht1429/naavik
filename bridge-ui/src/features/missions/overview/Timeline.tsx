/** How the mission went: a column per launch, in the order launched, each
 * experiment a dot at its outcome (running: a hollow diamond at its value so
 * far; failed: a red cross), the best configuration's score so far as a
 * staircase with each gain on it, and under each launch what it varied. A
 * launch whose commit differs from the one before is marked; one not here
 * is greyed. Hovering a launch lights its configurations. */

import { useElementSize } from "@mantine/hooks";
import { useState } from "react";

import {
  bestSoFar, type Overview, scoreColour, scoreFormat, scoreRange, settingNames, variedText,
} from "./overview";

const DIM = "#7f8bb0";
const MONO = "var(--mantine-font-family-monospace)";
const PATH = "#5ce1ff";
const FAILED = "#ff3355";

export interface TimelineProps {
  overview: Overview;
  launchNumbers: ReadonlyMap<string, number>;
  /** The launch hovered (its configurations lit elsewhere). */
  onHoverLaunch: (launch: string | null) => void;
  hoveredLaunch: string | null;
  onSelectConfiguration: (index: number) => void;
}

export function Timeline({ overview, launchNumbers, onHoverLaunch, hoveredLaunch, onSelectConfiguration }: TimelineProps) {
  const { ref, width: measured } = useElementSize();
  const width = Math.max(420, measured || 900);
  const height = 190;
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
  const settings = settingNames(overview.facts);
  const values = overview.experiments.flatMap((experiment) => (experiment.value !== null && experiment.value !== undefined ? [experiment.value] : []));
  const format = scoreFormat(values);
  const range = scoreRange(overview);
  const steps = bestSoFar(overview);
  const [left, right, top, bottom] = [56, 24, 24, 60];
  const count = Math.max(1, overview.launches.length);
  const column = (index: number) => left + ((index + 0.5) * (width - left - right)) / count;
  const low = values.length ? Math.min(...values) : 0;
  const high = values.length ? Math.max(...values) : 1;
  const pad = (high - low) * 0.12 || Math.abs(high) * 0.05 || 0.5;
  const y = (value: number) => top + (1 - (value - (low - pad)) / (high - low + 2 * pad)) * (height - top - bottom);
  const ticks = [low, (low + high) / 2, high];
  const spread = Math.min(30, (width - left - right) / count / 3);

  return (
    <div ref={ref} style={{ position: "relative", width: "100%" }}>
      <svg width={width} height={height} role="img" aria-label="How the mission went" style={{ display: "block" }} onMouseLeave={() => setTip(null)}>
        {values.length > 0 && ticks.map((tick) => (
          <g key={`tick-${tick}`}>
            <line x1={left} x2={width - right} y1={y(tick)} y2={y(tick)} stroke="#8c9bc4" strokeOpacity={0.08} />
            <text x={left - 8} y={y(tick) + 3.5} fontSize={10} fill={DIM} textAnchor="end" fontFamily={MONO}>{format(tick)}</text>
          </g>
        ))}
        {steps.some((step) => step.value !== null) && (() => {
          const points: string[] = [];
          steps.forEach((step, index) => {
            if (step.value === null) return;
            const [x0, x1] = [column(index) - (index === 0 ? 0 : (width - left - right) / count / 2), column(index) + (width - left - right) / count / 2];
            points.push(`${x0},${y(step.value)}`, `${Math.min(x1, width - right)},${y(step.value)}`);
          });
          return <polyline points={points.join(" ")} fill="none" stroke={PATH} strokeWidth={2} strokeOpacity={0.9} aria-label="The best so far" />;
        })()}
        {steps.map((step, index) => step.gain !== null && step.value !== null && (
          <text key={`gain-${index}`} x={column(index)} y={y(step.value) - 8} fontSize={10.5} fill={PATH} textAnchor="middle" fontWeight={700} fontFamily={MONO}>
            +{format(step.gain)}
          </text>
        ))}
        {overview.launches.map((launch, index) => {
          const mine = overview.experiments.filter((experiment) => experiment.launch === launch.launch);
          const x = column(index);
          const lit = hoveredLaunch === null || hoveredLaunch === launch.launch;
          const number = launchNumbers.get(launch.launch) ?? index + 1;
          const date = launch.created ? new Date(launch.created).toLocaleDateString(undefined, { month: "short", day: "2-digit" }) : "";
          const label = `#${number}${date ? ` · ${date}` : ""}`;
          const varied = variedText(overview, launch, settings);
          const boxWidth = Math.max(label.length, varied.length) * 6 + 16;
          return (
            <g key={launch.launch} className="mo-launch" opacity={lit ? 1 : 0.3} aria-label={`Launch #${number}`}
              onMouseEnter={() => onHoverLaunch(launch.launch)} onMouseLeave={() => onHoverLaunch(null)}>
              <rect x={x - Math.max(30, (width - left - right) / count / 2)} y={top - 6} width={Math.max(60, (width - left - right) / count)} height={height - top - 6} fill="transparent" />
              {mine.map((experiment, position) => {
                const offset = mine.length > 1 ? ((position / (mine.length - 1)) - 0.5) * spread : 0;
                const cx = x + offset;
                const configuration = overview.configurations[experiment.configuration];
                const colour = range ? scoreColour(experiment.value, range.worst, range.best) : "#8fb4ff";
                const say = `${experiment.name} seed ${String(experiment.seed ?? "–")}: ${experiment.value !== null && experiment.value !== undefined ? format(experiment.value) : "no value"} (${experiment.state ?? "state not known"})`;
                const onMove = (event: React.MouseEvent) => {
                  const box = (event.currentTarget as Element).closest("svg")!.getBoundingClientRect();
                  setTip({ x: event.clientX - box.left + 12, y: event.clientY - box.top + 8, text: say });
                };
                const select = () => configuration && onSelectConfiguration(experiment.configuration);
                if (experiment.state === "failed") {
                  const cy = experiment.value !== null && experiment.value !== undefined ? y(experiment.value) : height - bottom - 4;
                  return (
                    <g key={experiment.experiment} aria-label={`${experiment.name} failed`} onMouseMove={onMove} onClick={select}>
                      <path d={`M${cx - 4},${cy - 4} L${cx + 4},${cy + 4} M${cx - 4},${cy + 4} L${cx + 4},${cy - 4}`} stroke={FAILED} strokeWidth={1.8} />
                    </g>
                  );
                }
                if (experiment.value === null || experiment.value === undefined) return null;
                const cy = y(experiment.value);
                if (experiment.state === "running" || experiment.state === "stopped") {
                  return (
                    <path key={experiment.experiment} aria-label={`${experiment.name} running`} onMouseMove={onMove} onClick={select}
                      d={`M${cx},${cy - 6} L${cx + 6},${cy} L${cx},${cy + 6} L${cx - 6},${cy}Z`} fill="none" stroke={colour} strokeWidth={1.6} />
                  );
                }
                return (
                  <circle key={experiment.experiment} aria-label={`${experiment.name} ${format(experiment.value)}`} onMouseMove={onMove} onClick={select}
                    cx={cx} cy={cy} r={5} fill={colour} fillOpacity={0.9} stroke={colour} strokeOpacity={0.4} strokeWidth={4} />
                );
              })}
              <rect x={x - boxWidth / 2} y={height - bottom + 12} width={boxWidth} height={34} rx={4}
                fill="#0a0e18" stroke={launch.here ? PATH : "#4b5573"} strokeOpacity={hoveredLaunch === launch.launch ? 0.9 : 0.35}
                strokeDasharray={launch.here ? undefined : "3 3"} />
              <text x={x} y={height - bottom + 26} fontSize={11} fill={launch.here ? "#e5ecff" : DIM} textAnchor="middle" fontWeight={700}>
                {label}{launch.commit_changed ? " ⟳" : ""}
              </text>
              <text x={x} y={height - bottom + 40} fontSize={10} fill={DIM} textAnchor="middle">
                {launch.here ? varied : "not fetched"}
              </text>
              {launch.commit_changed && <title>{`Launched from another commit than #${number - 1}: ${launch.commit?.slice(0, 12) ?? ""}`}</title>}
            </g>
          );
        })}
      </svg>
      {tip && (
        <div className="mo-tooltip" role="tooltip" style={{ position: "absolute", left: Math.min(tip.x, width - 280), top: tip.y, pointerEvents: "none" }}>{tip.text}</div>
      )}
    </div>
  );
}
