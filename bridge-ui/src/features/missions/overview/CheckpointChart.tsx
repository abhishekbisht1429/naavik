/** A small chart of values along training: a line per series over the checkpoints analysed (their training
 * iterations), the first solid, the others dashed, each named at its end. */

import { stepText } from "./analyses";

export interface CheckpointLine {
  key: string | number;
  /** Its name at its end. */
  label: string;
  colour: string;
  dashed?: boolean;
  points: readonly { iteration: number; value: number }[];
}

/** The colours of the lines in order: the first the one that matters most. */
export const CHECKPOINT_COLOURS = ["#f5b76b", "#5b8cff", "#c9a2ff", "#5ce1ff"] as const;

const MONO = "var(--mantine-font-family-monospace)";

export function CheckpointChart({ lines, format, label, height = 210 }: {
  lines: readonly CheckpointLine[]; format: (value: number) => string; label: string; height?: number;
}) {
  const points = lines.flatMap((line) => line.points);
  if (!points.length) return null;
  const [width, left, right, top, bottom] = [320, 40, 58, 10, 18];
  const xs = points.map((point) => point.iteration);
  const ys = points.map((point) => point.value);
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
  const pad = (y1 - y0 || Math.abs(y1) || 1) * 0.12;
  const [low, high] = [y0 - pad, y1 + pad];
  const x = (iteration: number) => left + (x1 === x0 ? 0.5 : (iteration - x0) / (x1 - x0)) * (width - left - right);
  const y = (value: number) => top + (1 - (value - low) / (high - low)) * (height - top - bottom);
  const ticks = [high - pad, (high + low) / 2, low + pad];
  const steps = [...new Set(xs)].sort((a, b) => a - b);
  const shownSteps = steps.length > 5 ? [steps[0]!, steps[Math.floor(steps.length / 2)]!, steps[steps.length - 1]!] : steps;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width="100%" role="img" aria-label={label}
      style={{ display: "block", background: "#070a12", borderRadius: 4, border: "1px solid rgba(92, 225, 255, 0.12)" }}>
      {ticks.map((tick) => (
        <g key={tick}>
          <line x1={left} x2={width - right} y1={y(tick)} y2={y(tick)} stroke="#1a2236" strokeWidth={1} />
          <text x={left - 5} y={y(tick) + 3} fontSize={9} fill="#7f8bb0" textAnchor="end" fontFamily={MONO}>{format(tick)}</text>
        </g>
      ))}
      {shownSteps.map((step) => (
        <text key={step} x={x(step)} y={height - 5} fontSize={9} fill="#7f8bb0" textAnchor="middle" fontFamily={MONO}>{stepText(step)}</text>
      ))}
      {lines.map((line) => {
        if (!line.points.length) return null;
        const last = line.points[line.points.length - 1]!;
        const path = line.points.map((point, at) => `${at ? "L" : "M"}${x(point.iteration).toFixed(1)},${y(point.value).toFixed(1)}`).join(" ");
        return (
          <g key={line.key} aria-label={`${line.label} along training`}>
            <path d={path} fill="none" stroke={line.colour} strokeWidth={2} strokeDasharray={line.dashed ? "4 3" : undefined} />
            {line.points.map((point) => <circle key={point.iteration} cx={x(point.iteration)} cy={y(point.value)} r={2.6} fill={line.colour} />)}
            <text x={x(last.iteration) + 6} y={y(last.value) + 3} fontSize={9.5} fill={line.colour} fontWeight={700} fontFamily={MONO}>{line.label}</text>
          </g>
        );
      })}
    </svg>
  );
}
