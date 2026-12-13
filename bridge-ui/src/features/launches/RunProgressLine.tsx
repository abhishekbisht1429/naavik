/** A run's progress on its row of the launch tree (`progressMarks`): drawn under its checkpoints. */

import { useGlide } from "../../ui/glide";
import { progressMarks, progressText, type TreeRunProgress } from "./runProgress";

const TICK = 6;
/** How long the line takes to reach a new iteration: about the time between two of the progress
 * stream's reports (`LaunchProgressObserver.EVERY`), so it moves on evenly while the run trains. */
export const GLIDE_MS = 2000;
const MARK = 4;

export function RunProgressLine({ run, y, progress, xOf, extent }: {
  run: string;
  y: number;
  progress: TreeRunProgress;
  xOf: (iteration: number) => number;
  extent: [number, number];
}) {
  const training = progress.state === "running" || progress.state === "stopping";
  const iteration = useGlide(progress.iteration, training ? GLIDE_MS : 0);
  const marks = progressMarks({ ...progress, iteration: training ? iteration : progress.iteration }, xOf, extent);
  const text = progressText(run, progress);
  return (
    <g className="tree-progress" role="img" aria-label={text} data-state={progress.state} pointerEvents="none">
      <title>{text}</title>
      {marks.line && <line className="tree-progress-line" x1={marks.line[0]} x2={marks.line[1]} y1={y} y2={y} />}
      {marks.tick !== null && <line className="tree-progress-tick" data-mark="last iteration" x1={marks.tick} x2={marks.tick} y1={y - TICK} y2={y + TICK} />}
      {marks.pulse && marks.line && <circle className="tree-progress-head" cx={marks.line[1]} cy={y} r={3} />}
      {marks.end?.marker === "completed" && (
        <g className="tree-end-completed" data-mark="completed">
          <line x1={marks.end.x} x2={marks.end.x} y1={y + TICK} y2={y - TICK - 3} strokeWidth={1.5} />
          <path d={`M ${marks.end.x} ${y - TICK - 3} l 7 2.5 l -7 2.5 z`} />
        </g>
      )}
      {marks.end?.marker === "failed" && (
        <path className="tree-end-failed" data-mark="failed"
          d={`M ${marks.end.x - MARK} ${y - MARK} L ${marks.end.x + MARK} ${y + MARK} M ${marks.end.x - MARK} ${y + MARK} L ${marks.end.x + MARK} ${y - MARK}`} />
      )}
      {marks.end?.marker === "cancelled" && (
        <rect className="tree-end-cancelled" data-mark="cancelled" x={marks.end.x - MARK} y={y - MARK} width={MARK * 2} height={MARK * 2} rx={1} />
      )}
    </g>
  );
}
