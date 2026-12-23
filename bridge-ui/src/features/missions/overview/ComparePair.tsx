/** Two configurations side by side, where the first is selected: both scores and the verdict between them (better
 * past the margin its noise allows, about equal, or no noise known: their link's, else asked of the bridge, which
 * judges any two by the same rule; with what else may explain the difference), the settings they differ in, and both over training on one chart: their runs' curves, or an analysis's values at each checkpoint; the Comparisons page
 * a click away. */

import { Link } from "@tanstack/react-router";

import { useDomain } from "../../../api/hooks";
import { alongCheckpoints } from "./analyses";
import { CHECKPOINT_COLOURS, CheckpointChart } from "./CheckpointChart";
import {
  cautionsSay, comparedRuns, linkVerdict, type Overview, type OverviewAsked, overviewQuery, pairDifferences, runLabels, scoreColour, scoreFormat, scoreRange, scoredBy, verdictSays,
} from "./overview";
import { namedAs, RunCurves } from "./RunCurves";
import { ValueChange } from "./ValueChange";

export function ComparePair({ overview, asked, a, b, names, onClose }: {
  overview: Overview; asked: OverviewAsked; a: number; b: number; names: readonly string[]; onClose: () => void;
}) {
  const by = scoredBy(overview);
  const configurations = overview.configurations;
  const format = scoreFormat(configurations.flatMap((configuration) => (configuration.score ? [configuration.score.mean] : [])));
  const range = scoreRange(overview);
  const linked = linkVerdict(overview, a, b);
  const judged = useDomain("/api/v1/missions/overview/verdict", { params: { query: {
    ...overviewQuery(overview.file, asked), a: configurations[a]!.key, b: configurations[b]!.key,
  } } }, { enabled: !linked, refetchOnWindowFocus: false });
  const verdict = linked ?? judged.data;
  const differ = pairDifferences(overview, a, b);
  const runs = overview.experiments.filter((experiment) => experiment.configuration === a || experiment.configuration === b);
  const { label, configurationOf } = runLabels(overview, runs, names);
  const tag = overview.outcome?.tag;
  const analysis = overview.kind === "analysis" || !!overview.analysis;

  return (
    <section className="mo-compare" aria-label={`${names[a]} compared with ${names[b]}`}>
      <div className="mo-compare-head">
        <span className="mo-title">{names[a]} · {names[b]}</span>
        <Link className="mo-link" to="/comparisons" search={comparedRuns(overview, [a, b])}>Open in Comparisons ↗</Link>
        <button type="button" className="mo-link" aria-label="Close the comparison" onClick={onClose}>×</button>
      </div>
      <div className="mo-rows" style={{ gridTemplateColumns: "auto minmax(0, 1fr)" }} aria-label="Their scores">
        {[a, b].map((index) => {
          const score = configurations[index]!.score;
          return (
            <div key={index} style={{ display: "contents" }}>
              <span className="mo-mono" style={{ fontWeight: 700 }}>{names[index]}</span>
              <span className="mo-dim">
                {score ? <>
                  <b className="mo-mono" style={{ color: range ? scoreColour(score.mean, range.worst, range.best) : undefined }}>{format(score.mean)}</b>
                  {score.std !== null && score.std !== undefined ? ` ±${format(score.std)}` : ""} {by.over(score.n)}
                </> : by.unscored}
              </span>
            </div>
          );
        })}
      </div>
      <div className="mo-verdict" aria-label="The verdict">
        {verdict ? verdictSays(verdict, names, format, by.tag)
          : judged.isError ? "the verdict between them cannot be read" : "reading their verdict…"}
      </div>
      {verdict && cautionsSay(verdict).length > 0 && (
        <ul className="mo-dim" aria-label="What else may explain it" style={{ fontSize: 12, margin: 0, paddingLeft: 18 }}>
          {cautionsSay(verdict).map((caution) => <li key={caution}>{caution}</li>)}
        </ul>
      )}
      <div>
        <div className="mo-title" style={{ marginBottom: 4 }}>They differ in</div>
        {differ.length ? (
          <div className="mo-rows" style={{ gridTemplateColumns: "minmax(0, 1fr) minmax(0, auto)" }} aria-label="What they differ in">
            {differ.map((difference) => (
              <div key={difference.name} style={{ display: "contents" }}>
                <span>{difference.name}</span>
                <ValueChange written={difference.from} value={difference.to} />
              </div>
            ))}
          </div>
        ) : <span className="mo-dim" style={{ fontSize: 12 }}>nothing they record: only their seeds</span>}
      </div>
      {analysis ? (
        <CheckpointChart format={format} label={`${by.tag} of ${names[a]} and ${names[b]} along training`} height={150} lines={[a, b].map((index, at) => ({
          key: index, label: names[index]!, colour: CHECKPOINT_COLOURS[at]!, dashed: at === 1,
          points: alongCheckpoints(overview, index).map((point) => ({ iteration: point.iteration, value: point.value.mean })),
        }))} />
      ) : tag && runs.length > 0 ? (
        <RunCurves tag={tag} runs={runs} label={`${tag} of both over training`} figureLabel={`${tag} of ${names[a]} and ${names[b]}`}
          named={(curves) => namedAs(curves, (sessions) => {
            const found = sessions.map(configurationOf).find((index) => index !== undefined);
            return found === undefined ? "?" : names[found]!;
          }, label)} />
      ) : null}
    </section>
  );
}
