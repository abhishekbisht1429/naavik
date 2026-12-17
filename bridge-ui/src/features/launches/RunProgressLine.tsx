/** A run's progress on its row of the launch tree: its line under its checkpoints (`progressMarks`), and its status
 * as an icon in the tree's status column (`RunStatusIcon`), which says it on hover and aloud. */

import { useGlide } from "../../ui/glide";
import { progressMarks, progressText, type RunState, type TreeRunProgress } from "./runProgress";

const TICK = 6;
/** How long the line takes to reach a new iteration: about the time between two of the progress
 * stream's reports (`LaunchProgressObserver.EVERY`), so it moves on evenly while the run trains. */
export const GLIDE_MS = 2000;
const MARK = 4;

export function RunProgressLine({ y, progress, xOf, extent }: {
  y: number;
  progress: TreeRunProgress;
  xOf: (iteration: number) => number;
  extent: [number, number];
}) {
  const training = progress.state === "running" || progress.state === "stopping";
  const iteration = useGlide(progress.iteration, training ? GLIDE_MS : 0);
  const marks = progressMarks({ ...progress, iteration: training ? iteration : progress.iteration }, xOf, extent);
  return (
    <g className="tree-progress" data-state={progress.state} pointerEvents="none" aria-hidden="true">
      {marks.line && <line className="tree-progress-line" x1={marks.line[0]} x2={marks.line[1]} y1={y} y2={y} />}
      {marks.tick !== null && <line className="tree-progress-tick" data-mark="last iteration" x1={marks.tick} x2={marks.tick} y1={y - TICK} y2={y + TICK} />}
      {marks.pulse && marks.line && <circle className="tree-progress-head" cx={marks.line[1]} cy={y} r={3} />}
      {marks.end?.marker === "failed" && <FailedMark x={marks.end.x} y={y} mark="failed" />}
      {marks.end?.marker === "cancelled" && <CancelledMark x={marks.end.x} y={y} mark="cancelled" />}
    </g>
  );
}

/** Half the size of an icon in the status column. */
const ICON = 5;

/** A run's status as an icon centred at (`x`, `y`): queued (a hollow ring), running (a green triangle), stopping
 * (two amber bars), completed (a green flag), failed (a red cross), cancelled (a grey square). */
export function RunStatusIcon({ run, x, y, progress }: { run: string; x: number; y: number; progress: TreeRunProgress }) {
  const text = progressText(run, progress);
  return (
    <g className="tree-status" role="img" aria-label={text} data-state={progress.state}>
      <title>{text}</title>
      <rect x={x - ICON - 3} y={y - ICON - 3} width={(ICON + 3) * 2} height={(ICON + 3) * 2} fill="transparent" />
      <StatusShape state={progress.state} x={x} y={y} />
      {progress.attempt && (
        <text className="tree-status-attempt" x={x + ICON + 2} y={y + 3} fontSize={9} aria-hidden>↻{progress.attempt}</text>
      )}
    </g>
  );
}

function StatusShape({ state, x, y }: { state: RunState; x: number; y: number }) {
  switch (state) {
    case "queued": return <circle className="tree-status-queued" cx={x} cy={y} r={ICON - 1} />;
    case "running": return <path className="tree-status-running" d={`M ${x - ICON + 1} ${y - ICON} L ${x + ICON} ${y} L ${x - ICON + 1} ${y + ICON} z`} />;
    case "stopping": return (
      <g className="tree-status-stopping">
        <rect x={x - ICON + 0.5} y={y - ICON} width={3} height={ICON * 2} rx={0.5} />
        <rect x={x + ICON - 3.5} y={y - ICON} width={3} height={ICON * 2} rx={0.5} />
      </g>
    );
    case "completed": return (
      <g className="tree-status-completed">
        <line x1={x - ICON + 1} x2={x - ICON + 1} y1={y + ICON + 1} y2={y - ICON - 1} strokeWidth={1.5} />
        <path d={`M ${x - ICON + 1} ${y - ICON - 1} l 9 3 l -9 3 z`} />
      </g>
    );
    case "failed": return <FailedMark x={x} y={y} />;
    case "cancelled": return <CancelledMark x={x} y={y} />;
  }
}

function FailedMark({ x, y, mark }: { x: number; y: number; mark?: string }) {
  return <path className="tree-end-failed" data-mark={mark} d={`M ${x - MARK} ${y - MARK} L ${x + MARK} ${y + MARK} M ${x - MARK} ${y + MARK} L ${x + MARK} ${y - MARK}`} />;
}

function CancelledMark({ x, y, mark }: { x: number; y: number; mark?: string }) {
  return <rect className="tree-end-cancelled" data-mark={mark} x={x - MARK} y={y - MARK} width={MARK * 2} height={MARK * 2} rx={1} />;
}
