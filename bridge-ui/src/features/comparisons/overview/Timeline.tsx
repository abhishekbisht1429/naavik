/** A mission's history: a column per launch, in the order launched, each
 * experiment a dot at its outcome (running: a hollow diamond at its value so
 * far; failed: a red cross), the best configuration's score so far as a
 * staircase with each gain on it, and under each launch what it varied. A
 * launch whose commit differs from the one before is marked; one not here
 * is greyed. Hovering a launch lights its configurations. However many
 * launches there are, no label is written over another (`timelineLabels`):
 * they are fitted to their columns, then thinned to a number under every
 * few; the launch pointed at is said whole. */

import { Link } from "@tanstack/react-router";
import { launchPage } from "../../home/pages";
import { memo, useCallback, useState } from "react";

import { useSettledWidth } from "../../../ui/settledWidth";
import { runStateText, type RunState } from "./runStates";
import { RunMark } from "./StateMarks";
import {
  type Overview, scoreColour, scoreFormat, scoreRange, settingNames, shortText, variedText,
} from "./overview";
import { labelFit, labelWidth } from "./timelineLabels";

const DIM = "#7f8bb0";
const MONO = "var(--mantine-font-family-monospace)";
const PATH = "#5ce1ff";

export interface TimelineProps {
  /** What the drawing is called: its panel's title. */
  label: string;
  overview: Overview;
  launchNumbers: ReadonlyMap<string, number>;
  /** The launch hovered (its configurations lit elsewhere). */
  onHoverLaunch: (launch: string | null) => void;
  hoveredLaunch: string | null;
  onSelectConfiguration: (index: number) => void;
}

const HEIGHT = 190;

export function Timeline(props: TimelineProps) {
  const { ref, width: measured } = useSettledWidth();
  const width = Math.max(420, measured || 900);
  // What the pointer is over, said by it: kept here, so moving over the drawing draws the tip again, not the drawing.
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
  const say = useCallback((event: React.MouseEvent, text: string) => {
    const box = (event.currentTarget as Element).closest("svg")!.getBoundingClientRect();
    setTip({ x: event.clientX - box.left + 12, y: event.clientY - box.top + 8, text });
  }, []);
  return (
    <div ref={ref} style={{ position: "relative", width: "100%" }}>
      <svg width={width} height={HEIGHT} role="img"
        aria-label={props.label} style={{ display: "block" }} onMouseLeave={() => setTip(null)}>
        <TimelineDrawing {...props} width={width} say={say} />
      </svg>
      {tip && (
        <div className="mo-tooltip" role="tooltip" style={{ position: "absolute", left: Math.min(tip.x, width - 280), top: tip.y, pointerEvents: "none" }}>{tip.text}</div>
      )}
    </div>
  );
}

/** What the timeline draws: again only when what it shows changes (a launch hovered), not as the pointer moves. */
const TimelineDrawing = memo(function TimelineDrawing({ overview, launchNumbers, onHoverLaunch, hoveredLaunch, onSelectConfiguration, width, say }:
  TimelineProps & { width: number; say: (event: React.MouseEvent, text: string) => void }) {
  const height = HEIGHT;
  const settings = settingNames(overview.facts);
  const values = overview.experiments.flatMap((experiment) => (experiment.value !== null && experiment.value !== undefined ? [experiment.value] : []));
  const format = scoreFormat(values);
  const range = scoreRange(overview);
  const steps = overview.launches.map((launch) => launch.best_so_far);
  const [left, right, top, bottom] = [56, 24, 24, 60];
  const count = Math.max(1, overview.launches.length);
  const column = (index: number) => left + ((index + 0.5) * (width - left - right)) / count;
  const low = values.length ? Math.min(...values) : 0;
  const high = values.length ? Math.max(...values) : 1;
  const pad = (high - low) * 0.12 || Math.abs(high) * 0.05 || 0.5;
  const y = (value: number) => top + (1 - (value - (low - pad)) / (high - low + 2 * pad)) * (height - top - bottom);
  const ticks = [low, (low + high) / 2, high];
  const per = (width - left - right) / count;
  const spread = Math.min(30, per / 3);
  // Each launch's label whole: its number and date, what it varied (or that it is not here).
  const labels = overview.launches.map((launch, index) => {
    const number = launchNumbers.get(launch.launch) ?? index + 1;
    const date = launch.created ? new Date(launch.created).toLocaleDateString(undefined, { month: "short", day: "2-digit" }) : "";
    const mark = launch.commit_changed ? " ⟳" : "";
    return { number, short: `#${number}${mark}`, label: `#${number}${date ? ` · ${date}` : ""}${mark}`, under: launch.here ? variedText(overview, launch, settings) : "not fetched" };
  });
  const fit = labelFit(per, Math.max(0, ...labels.map((each) => labelWidth(each.label, each.under))));
  const labelTop = height - bottom + 12;

  return (
    <>
        {values.length > 0 && ticks.map((tick) => (
          <g key={`tick-${tick}`}>
            <line x1={left} x2={width - right} y1={y(tick)} y2={y(tick)} stroke="#8c9bc4" strokeOpacity={0.08} />
            <text x={left - 8} y={y(tick) + 3.5} fontSize={10} fill={DIM} textAnchor="end" fontFamily={MONO}>{format(tick)}</text>
          </g>
        ))}
        {steps.some((step) => step) && (() => {
          const points: string[] = [];
          steps.forEach((step, index) => {
            if (!step) return;
            const [x0, x1] = [column(index) - (index === 0 ? 0 : (width - left - right) / count / 2), column(index) + (width - left - right) / count / 2];
            points.push(`${x0},${y(step.value)}`, `${Math.min(x1, width - right)},${y(step.value)}`);
          });
          return <polyline points={points.join(" ")} fill="none" stroke={PATH} strokeWidth={2} strokeOpacity={0.9} aria-label="The best so far" />;
        })()}
        {steps.map((step, index) => step && step.gain !== null && (
          <text key={`gain-${index}`} x={column(index)} y={y(step.value) - 8} fontSize={10.5} fill={PATH} textAnchor="middle" fontWeight={700} fontFamily={MONO}>
            +{format(step.gain)}
          </text>
        ))}
        {overview.launches.map((launch, index) => {
          const mine = overview.experiments.filter((experiment) => experiment.launch === launch.launch);
          const x = column(index);
          const lit = hoveredLaunch === null || hoveredLaunch === launch.launch;
          const { number, short, label, under } = labels[index]!;
          // As its label fits: whole; in its column's width; or a tick, with its number under every few.
          const first = fit.mode === "whole" || (fit.mode === "fitted" && fit.date) ? label : short;
          const second = fit.mode === "whole" ? under : fit.mode === "fitted" && fit.varied ? shortText(under, fit.varied) : "";
          const boxWidth = fit.mode === "whole" ? labelWidth(label, under) : per - 4;
          const whole = `${label} · ${under}${launch.commit_changed ? ` · launched from another commit than #${number - 1}: ${launch.commit?.slice(0, 12) ?? ""}` : ""}`;
          return (
            <g key={launch.launch} className="mo-launch" opacity={lit ? 1 : 0.3} aria-label={`Launch #${number}`}
              onMouseEnter={() => onHoverLaunch(launch.launch)} onMouseLeave={() => onHoverLaunch(null)}>
              <rect x={x - per / 2} y={top - 6} width={per} height={height - top - 6} fill="transparent" />
              {mine.map((experiment, position) => {
                const offset = mine.length > 1 ? ((position / (mine.length - 1)) - 0.5) * spread : 0;
                const cx = x + offset;
                const configuration = overview.configurations[experiment.configuration];
                const colour = range ? scoreColour(experiment.value, range.worst, range.best) : "#8fb4ff";
                const said = `${experiment.name} seed ${String(experiment.seed ?? "–")}: ${experiment.value !== null && experiment.value !== undefined ? format(experiment.value) : "no value"} (${runStateText(experiment.state, experiment.status)})`;
                const onMove = (event: React.MouseEvent) => say(event, said);
                const select = () => configuration && onSelectConfiguration(experiment.configuration);
                const failed = experiment.state === "failed";
                if (!failed && (experiment.value === null || experiment.value === undefined)) return null;
                const cy = experiment.value !== null && experiment.value !== undefined ? y(experiment.value) : height - bottom - 4;
                const state = (experiment.state ?? "finished") as RunState;
                return (
                  <g key={experiment.experiment} onMouseMove={onMove} onClick={select}
                    aria-label={`${experiment.name} ${state === "finished" ? format(experiment.value!) : runStateText(state, experiment.status)}`}>
                    <RunMark state={state} cx={cx} cy={cy} colour={colour} />
                  </g>
                );
              })}
              {fit.mode === "numbers" ? (
                <Link {...launchPage(launch.launch)} aria-label={`Launch #${number}'s page`}>
                  <title>{whole}</title>
                  <rect x={x - per / 2} y={labelTop - 4} width={per} height={28} fill="transparent" />
                  <line x1={x} x2={x} y1={labelTop - 2} y2={labelTop + (index % fit.every === 0 ? 6 : 3)}
                    stroke={launch.here ? PATH : "#4b5573"} strokeOpacity={hoveredLaunch === launch.launch ? 0.9 : 0.5} strokeWidth={1.2} />
                  {index % fit.every === 0 && (
                    <text x={x} y={labelTop + 19} fontSize={10.5} fill={launch.here ? "#e5ecff" : DIM} textAnchor="middle" fontWeight={700} data-launch-label>
                      #{number}
                    </text>
                  )}
                </Link>
              ) : (
                <g>
                  <title>{whole}</title>
                  <rect x={x - boxWidth / 2} y={labelTop} width={boxWidth} height={second ? 34 : 20} rx={4}
                    fill="#0a0e18" stroke={launch.here ? PATH : "#4b5573"} strokeOpacity={hoveredLaunch === launch.launch ? 0.9 : 0.35}
                    strokeDasharray={launch.here ? undefined : "3 3"} />
                  <Link {...launchPage(launch.launch)} aria-label={`Launch #${number}'s page`}>
                    <text x={x} y={labelTop + 14} fontSize={11} fill={launch.here ? "#e5ecff" : DIM} textAnchor="middle" fontWeight={700} data-launch-label>
                      {first}
                    </text>
                  </Link>
                  {second && <text x={x} y={labelTop + 28} fontSize={10} fill={DIM} textAnchor="middle">{second}</text>}
                </g>
              )}
            </g>
          );
        })}
        {/* The launch pointed at, said whole over the others where they are fitted or thinned: inside the drawing. */}
        {fit.mode !== "whole" && overview.launches.map((launch, index) => {
          if (launch.launch !== hoveredLaunch) return null;
          const { label, under } = labels[index]!;
          const wide = labelWidth(label, under);
          const x = Math.min(Math.max(column(index), left + wide / 2), Math.max(left + wide / 2, width - right - wide / 2));
          return (
            <g key={`whole-${launch.launch}`} pointerEvents="none" aria-label={`Launch ${label}: ${under}`} data-launch-whole>
              <rect x={x - wide / 2} y={labelTop} width={wide} height={34} rx={4} fill="#0a0e18" stroke={launch.here ? PATH : "#4b5573"} strokeOpacity={0.9} />
              <text x={x} y={labelTop + 14} fontSize={11} fill={launch.here ? "#e5ecff" : DIM} textAnchor="middle" fontWeight={700}>{label}</text>
              <text x={x} y={labelTop + 28} fontSize={10} fill={DIM} textAnchor="middle">{under}</text>
            </g>
          );
        })}
    </>
  );
});

/** What the timeline's marks say, each drawn as it is on it. */
export function TimelineLegend() {
  const swatch = (mark: React.ReactNode, wide = 16) => <svg width={wide} height={14} aria-hidden style={{ verticalAlign: "middle" }}>{mark}</svg>;
  const items: [React.ReactNode, string][] = [
    [swatch(<RunMark state="finished" cx={8} cy={7} colour={scoreColour(0.6, 0, 1)} />), "an experiment at its outcome (its colour: how good)"],
    [swatch(<RunMark state="running" cx={8} cy={7} colour="" />), "running: so far"],
    [swatch(<RunMark state="stopped" cx={8} cy={7} colour="" />), "stopped: so far"],
    [swatch(<RunMark state="failed" cx={8} cy={7} colour="" />), "failed"],
    [swatch(<polyline points="1,10 10,10 10,4 21,4" fill="none" stroke={PATH} strokeWidth={2} />, 22), "the best so far"],
    [<span style={{ color: "#e5ecff", fontWeight: 700 }}>⟳</span>, "launched from another commit"],
  ];
  return (
    <div className="mo-legend" role="list" aria-label="What the marks say">
      {items.map(([mark, text]) => <span key={text} role="listitem">{mark}<span>{text}</span></span>)}
    </div>
  );
}
