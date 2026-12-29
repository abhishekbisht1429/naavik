/** What the overview draws of runs' states, the same wherever it is drawn (its charts and their legends):
 * a run's mark by its state; thin arcs round a configuration's dot, a share each state of its runs has; and a
 * wave out of a running one (Home's pulse). */

import { useEffect, useRef } from "react";

import { lessMotion } from "../../../ui/graphs";
import { runStateColour, runStateCounts, type RunState } from "./runStates";

/** A run's mark at its value: done, a dot of its score's colour; running or stopped, a hollow diamond of its state's
 * colour at its value so far; failed, a cross of its colour. */
export function RunMark({ state, cx, cy, colour }: { state: RunState | "finished"; cx: number; cy: number; colour: string }) {
  if (state === "failed") {
    return <path d={`M${cx - 4},${cy - 4} L${cx + 4},${cy + 4} M${cx - 4},${cy + 4} L${cx + 4},${cy - 4}`} stroke={runStateColour("failed")} strokeWidth={1.8} />;
  }
  if (state === "running" || state === "stopped" || state === "queued") {
    return <path d={`M${cx},${cy - 6} L${cx + 6},${cy} L${cx},${cy + 6} L${cx - 6},${cy}Z`} fill="none" stroke={runStateColour(state)} strokeWidth={1.6} />;
  }
  return <circle cx={cx} cy={cy} r={5} fill={colour} fillOpacity={0.9} stroke={colour} strokeOpacity={0.4} strokeWidth={4} />;
}

/** Thin arcs round a dot (centre, radius), each state's share of `runs`, in Home's state colours (all done: green
 * all round); none when it has no run. `hidden`: how many more runs it has that are not shown (their states
 * hidden), said with them. */
export function StateArcs({ cx, cy, r, runs, hidden = 0 }: {
  cx: number; cy: number; r: number; runs: readonly { state?: string | null }[]; hidden?: number;
}) {
  const counts = runStateCounts(runs);
  const total = counts.reduce((sum, { count }) => sum + count, 0);
  if (!total) return null;
  const said = `${counts.map(({ state, count }) => `${count} ${state}`).join(", ")}${hidden ? ` (${hidden} hidden)` : ""}`;
  if (counts.length === 1) {
    return <circle cx={cx} cy={cy} r={r} fill="none" stroke={runStateColour(counts[0]!.state)} strokeWidth={2} aria-label={`Its runs: ${said}`} />;
  }
  const gap = 0.12;
  let start = -Math.PI / 2;
  return (
    <g aria-label={`Its runs: ${said}`} pointerEvents="none">
      {counts.map(({ state, count }) => {
        const sweep = (count / total) * Math.PI * 2;
        const [a, b] = [start + gap / 2, start + sweep - gap / 2];
        start += sweep;
        const point = (angle: number) => `${cx + r * Math.cos(angle)},${cy + r * Math.sin(angle)}`;
        return <path key={state} d={`M${point(a)} A${r},${r} 0 ${b - a > Math.PI ? 1 : 0} 1 ${point(b)}`} fill="none"
          stroke={runStateColour(state)} strokeWidth={2} strokeLinecap="round" />;
      })}
    </g>
  );
}

/** How long one wave takes to go out (ms): slow, so a page of running dots stays calm. */
const WAVE_MS = 3200;
/** A wave: from just round the dot, out a little, fading. */
const WAVE_KEYFRAMES: Keyframe[] = [{ transform: "scale(0.85)", opacity: 0.6 }, { transform: "scale(1.9)", opacity: 0 }];

/** Waves out of a running dot, in the running colour: two, half a wave apart (gentler than Home's pulse); one still
 * ring where less motion is asked. */
export function Wave({ cx, cy, r }: { cx: number; cy: number; r: number }) {
  const first = useRef<SVGCircleElement>(null);
  const second = useRef<SVGCircleElement>(null);
  const still = typeof window.matchMedia === "function" && lessMotion();
  useEffect(() => {
    if (still) return;
    const made = [first.current, second.current].map((circle, at) => (circle && typeof circle.animate === "function"
      ? circle.animate(WAVE_KEYFRAMES, { duration: WAVE_MS, iterations: Infinity, easing: "ease-out", delay: (at * WAVE_MS) / 2 })
      : null));
    return () => made.forEach((animation) => animation?.cancel());
  }, [still]);
  const ring = { cx, cy, r, fill: "none", stroke: runStateColour("running"), strokeWidth: 1.6,
    style: { transformBox: "fill-box" as const, transformOrigin: "center", opacity: still ? 0.6 : 0 } };
  return (
    <g pointerEvents="none" aria-label="Running" data-running>
      <circle ref={first} {...ring} />
      {!still && <circle ref={second} {...ring} />}
    </g>
  );
}
