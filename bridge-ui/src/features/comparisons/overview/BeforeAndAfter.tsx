/** Before and after (a side trained from the other's checkpoints), over the ring: the relay: both courses' curves
 * of what scores them on one iteration axis, the later one starting where it was trained from (the iteration of
 * the checkpoint its configurations name, as the ring's overview reads it; not known: after the earlier one's
 * last point, and that is said); under it, in a line, what the two came to and whether the difference is past
 * the noise, and that the later one's score carries the earlier training. */

import { afterBeforeSays, relayed, relayStart } from "../relay";
import { shortNumber } from "../../../ui/axis";
import { runLabels } from "./overview";
import { namedAs, RunCurves } from "./RunCurves";
import type { LayoutProps } from "./sidesLayouts";
import { cellRuns } from "./sidesCompared";

export function BeforeAndAfter({ read, overview }: LayoutProps) {
  const { answer, labels, focus, format, tag } = read;
  const against = answer.against[focus];
  const stage = against?.related.stages.find((each) => each.relation === "trained_from");
  if (!against || !stage) return null;
  // The stage's source was trained from its target: `forward`, the source is of the side in focus.
  const [later, earlier] = stage.forward ? [focus, answer.baseline] : [answer.baseline, focus];
  const [after, before] = [answer.sides[later]!, answer.sides[earlier]!];
  const runs = cellRuns(answer, [...before.cells, ...after.cells]);
  const laterCells = new Set(after.cells);
  // Each line's cell, by its session as the curves know it.
  const { configurationOf } = runLabels({ launches: overview?.launches ?? [] }, runs, answer.cells.map((_, cell) => read.cellName(cell)));
  const isLater = (session: string) => laterCells.has(configurationOf(session) ?? -1);
  const start = overview ? relayStart(overview, after.cells.flatMap((cell) => read.dotOf(cell) ?? []),
    new Set(cellRuns(answer, before.cells).map((run) => run.launch))) : null;
  // A side's courses are called by its name; of several configurations, by each one's too.
  const courseName = (cell: number) => {
    const side = laterCells.has(cell) ? later : earlier;
    return answer.sides[side]!.cells.length > 1 ? `${labels[side]} ${read.cellName(cell)}` : labels[side]!;
  };
  const score = (side: typeof after) => (side.best === null || side.best === undefined ? null : answer.cells[side.best]?.score?.mean ?? null);
  const verdicts = [...(against.verdict ? [against.verdict] : []), ...(against.matched?.verdicts ?? [])];
  const pairs = against.matched ? ` · ${against.matched.clear} of ${against.matched.of} pairs past the noise` : "";
  const best = (side: typeof after) => (side.cells.length > 1 ? " (its best)" : "");

  return (
    <section className="mo-panel" aria-label="Before and after" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div className="mo-panel-head" style={{ marginBottom: 0 }}>
        <span className="mo-title">Before and after</span>
        <span className="mo-note" style={{ flex: 1 }} aria-label="Where the later one starts">
          {labels[later]} was trained from {labels[earlier]}
          {start !== null ? ` at iteration ${shortNumber(start)}: its curve starts there`
            : `: where it started is not known here, its curve is drawn after ${labels[earlier]}'s last point`}
        </span>
      </div>
      {tag && runs.length > 0 ? (
        <RunCurves tag={tag} runs={runs} label={`${tag} of both, one after the other`} figureLabel={`${tag} of ${labels[earlier]} then ${labels[later]}`}
          detailed={false} named={(curves) => namedAs(relayed(curves, isLater, start).curves, (sessions) => {
            const cell = sessions.map(configurationOf).find((found) => found !== undefined);
            return cell === undefined ? "?" : courseName(cell);
          })} />
      ) : <span className="mo-dim" style={{ fontSize: 12.5 }}>{tag ? "no run of either is read here" : "nothing to score by: no curve to draw"}</span>}
      <div className="mo-verdict" aria-label="What the two came to">
        {afterBeforeSays(score(after), score(before), against.verdict?.verdict, format, [`after${best(after)}`, `before${best(before)}`])}{pairs}
      </div>
      {verdicts.some((verdict) => verdict.cautions?.includes("carries_earlier")) && (
        <div className="mo-dim" style={{ fontSize: 12 }} aria-label="What its score carries">
          {labels[later]} was trained from {labels[earlier]}&apos;s checkpoints: its score carries that training too, it is not {labels[later]}&apos;s alone.
        </div>
      )}
    </section>
  );
}
