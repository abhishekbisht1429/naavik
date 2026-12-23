/** The configuration selected on the mission ring: its score and spread,
 * the launches that ran it, the settings it changed from its session file
 * (each with where its value came from), its runs, their curves, and what to
 * do with it: pick its checkpoints, compare it with another configuration,
 * launch it again. */

import { Menu } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";

import { AnchorLink } from "../../../ui/links";
import { CHECKPOINT_COLOURS, CheckpointChart } from "./CheckpointChart";
import { ComparePair } from "./ComparePair";
import { namedAs, RunCurves } from "./RunCurves";
import { runStateColour, runStateText } from "./runStates";
import { ValueChange } from "./ValueChange";
import {
  type AnalysedAlong, analysedFormat, analysedOf, analysisLaunchNumbers, readsText, spanText, stepText,
  valueAt,
} from "./analyses";
import { ResultsLinks } from "./ResultsLinks";
import { differences, fileShort, originText, type Overview, scoreColour, scoredBy, scoreFormat, scoreRange, settingNames, standing, startNames, valueNames } from "./overview";
import { analysisMissionNames, entryName, entryShort, entryTitle, namesApart } from "./analysisNames";

export interface SelectedProps {
  overview: Overview;
  index: number;
  names: readonly string[];
  launchNumbers: ReadonlyMap<string, number>;
  /** The mission file (for Launch again with...). */
  file: string;
  /** Picking another configuration to compare with: on while it is. */
  comparing: boolean;
  onCompare: () => void;
  /** The configuration it is compared with, in place (null: none). */
  compared: number | null;
  onCloseCompare: () => void;
}

export function SelectedConfiguration({ overview, index, names, launchNumbers, file, comparing, onCompare, compared, onCloseCompare }: SelectedProps) {
  const navigate = useNavigate();
  const configuration = overview.configurations[index]!;
  const settings = settingNames(overview.facts);
  const files = startNames(overview);
  const format = scoreFormat(overview.configurations.flatMap((each) => (each.score ? [each.score.mean] : [])));
  const range = scoreRange(overview);
  const score = configuration.score;
  const colour = range && score ? scoreColour(score.mean, range.worst, range.best) : "#7f8bb0";
  const { rank, other: runnerUp } = standing(overview, index);
  const changed = differences(overview, index, settings);
  const runs = overview.experiments.filter((experiment) => experiment.configuration === index);
  const tag = overview.outcome?.tag;
  const launches = configuration.launches.filter((launch) => overview.launches.find((each) => each.launch === launch)?.here);
  const start = overview.starts[configuration.start]!;
  const job = runs[0]?.name.split("/")[0];
  const by = scoredBy(overview);
  const along = analysedOf(overview, index);
  const asked = overview.analysis;
  const askedEntry = asked ? overview.analysis_entries[asked.entry] : undefined;
  const askedName = askedEntry ? entryName(overview, askedEntry) : null;
  const askedAlong = asked ? along.find((item) => item.entry === asked.entry) : undefined;
  const at = asked && askedAlong ? valueAt(askedAlong, asked.checkpoint as "latest" | "best", asked.higher_is_better) : null;
  const training = overview.training_scores[index];
  const trainingFormat = scoreFormat(overview.training_scores.flatMap((each) => (each ? [each.mean] : [])));

  const launchAgain = () => {
    const overrides = changed.map((difference) => {
      const fact = overview.facts[difference.fact]!;
      return { ...(fact.component ? { component: fact.component } : {}), path: fact.path.join("."), value: difference.value.value };
    });
    void navigate({
      to: "/missions/$", params: { _splat: file },
      search: { edit: true, again: { job: job ?? "again", name: `again-${names[index]!.toLowerCase()}`, config_file: start.session_file, overrides } },
    });
  };

  return (
    <section className="mo-panel" aria-label="The selected configuration" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div className="mo-panel-head">
        <span className="mo-title">{names[index]} · selected</span>
        <span className="mo-note">{configuration.experiments.length ? `${files[configuration.start]} · level ${configuration.level}` : "a session file no experiment ran as written"}</span>
      </div>
      <div style={{ display: "flex", gap: 14, alignItems: "center" }}>
        <span className="mo-mono" style={{ fontSize: 34, fontWeight: 700, color: colour, lineHeight: 1 }} aria-label="Its score">
          {score ? format(score.mean) : "–"}
        </span>
        <span style={{ fontSize: 12.5 }}>
          {score && asked
            ? <><span title={askedEntry ? entryTitle(overview, askedEntry) : undefined}>{by.tag}{askedName && askedName !== "as written" ? ` (${askedName})` : ""}</span> at {asked.checkpoint === "best" ? "its best checkpoint" : "the latest checkpoint"}{at ? ` (${stepText(at.iteration)})` : ""}
              {score.std !== null && score.std !== undefined ? ` · ±${format(score.std)} over ${score.n} training runs` : ""}
              {training && overview.outcome ? <> · {overview.outcome.tag} {trainingFormat(training.mean)} from its own sessions</> : null}</>
            : score
              ? <>{tag} · {score.std !== null && score.std !== undefined ? `±${format(score.std)} over ` : ""}{score.n} finished run{score.n === 1 ? "" : "s"}</>
              : asked && configuration.experiments.length ? "not analysed by this entry"
                : configuration.experiments.length ? "no finished run with the outcome" : "not run"}
          {configuration.failed ? <> · {configuration.failed} failed</> : null}
          {configuration.so_far ? <> · running {format(configuration.so_far.mean)} so far</> : null}
          <br />
          <span className="mo-dim">
            {configuration.launches.length ? `ran in launches ${configuration.launches.map((launch) => `#${launchNumbers.get(launch)}`).join(", ")}` : ""}
            {score && runnerUp ? ` · ${rank === 0 ? "2nd best" : "best"}: ${format(runnerUp.mean)} (${names[runnerUp.at]})` : ""}
          </span>
        </span>
      </div>

      <div>
        <div className="mo-title" style={{ marginBottom: 4 }}>Differs from {fileShort(start.session_file)}</div>
        {changed.length === 0 ? (
          <span className="mo-dim" style={{ fontSize: 12.5 }}>nothing: the session file as written</span>
        ) : (
          <div className="mo-rows" style={{ gridTemplateColumns: "minmax(0, 1fr) auto auto" }} aria-label="Its settings changed">
            {changed.map((difference) => (
              <div key={difference.fact} style={{ display: "contents" }}>
                <span title={difference.address}>{difference.name}</span>
                <ValueChange written={difference.written} value={difference.value} text={valueNames(overview)} />
                <span className="mo-badge" title={difference.value.origin?.at ?? undefined}>{originText(difference.value.origin)}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {runs.length > 0 && (
        <div>
          <div className="mo-title" style={{ marginBottom: 4 }}>Runs</div>
          <div className="mo-rows" style={{ gridTemplateColumns: "12px minmax(0, 1fr) auto" }} aria-label="Its runs">
            {runs.map((run) => {
              const runColour = range ? scoreColour(run.value, range.worst, range.best) : "#8fb4ff";
              const state = run.state === "finished" || run.state === null || run.state === undefined ? null : run.state;
              const stateColour = state ? runStateColour(state) : undefined;
              return (
                <div key={run.experiment} style={{ display: "contents" }}>
                  <svg width={10} height={10} aria-hidden>
                    {state === "failed" || !state ? <circle cx={5} cy={5} r={4} fill={stateColour ?? runColour} />
                      : <circle cx={5} cy={5} r={4} fill="none" stroke={stateColour} strokeWidth={1.5} />}
                  </svg>
                  <AnchorLink to="/launches/$launch/experiments/$" params={{ launch: run.launch, _splat: run.name }} className="mo-mono mo-open"
                    title="Open its experiment page" aria-label={`Open #${launchNumbers.get(run.launch) ?? "?"} ${run.name}`}>
                    #{launchNumbers.get(run.launch)} {run.name} seed {String(run.seed ?? "–")} ↗
                  </AnchorLink>
                  <span className="mo-mono" style={{ textAlign: "right", color: stateColour }}>
                    {state ? `${runStateText(state, run.status)}${run.value !== null && run.value !== undefined ? ` · ${format(run.value)}` : ""}`
                      : run.value !== null && run.value !== undefined ? format(run.value) : "not read"}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {(tag && launches.length > 0) || along.length > 0 ? (
        <div style={{ display: "grid", gridTemplateColumns: along.length && tag && launches.length ? "repeat(2, minmax(0, 1fr))" : "minmax(0, 1fr)", gap: 10 }}>
          {tag && launches.length > 0 && <RunCurves tag={tag} runs={runs.filter((run) => launches.includes(run.launch))}
            named={(curves) => namedAs(curves, () => names[index]!)} figureLabel={`${tag} of the selected configuration`}
            label={along.length ? `${tag} along training (its own sessions)` : undefined} />}
          {along.length > 0 && <AnalysedCurves overview={overview} along={along} />}
        </div>
      ) : null}

      {(along.length > 0 || overview.analyses.length > 0) && (
        <Analyses overview={overview} along={along} launchNumbers={launchNumbers} analysable={runs.length > 0}
          configurationLaunches={configuration.launches} />
      )}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Menu position="bottom-start" withinPortal>
          <Menu.Target>
            <button type="button" className="mo-button" disabled={runs.length === 0}>Analyse checkpoints…</button>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Label>Its checkpoints, by experiment</Menu.Label>
            {runs.map((run) => (
              <Menu.Item key={run.experiment}
                onClick={() => void navigate({ to: "/launches/$launch", params: { launch: run.launch }, search: { analyseExperiment: run.name } })}>
                #{launchNumbers.get(run.launch)} {run.name}
              </Menu.Item>
            ))}
          </Menu.Dropdown>
        </Menu>
        <button type="button" className="mo-button" data-active={comparing || undefined} onClick={onCompare}
          aria-pressed={comparing}>{comparing ? "Click another configuration…" : "Compare with…"}</button>
        <button type="button" className="mo-button" onClick={launchAgain}>Launch again with…</button>
      </div>
      {compared !== null && compared !== index && <ComparePair overview={overview} a={index} b={compared} names={names} onClose={onCloseCompare} />}
    </section>
  );
}

/** Its values along training, an analysis configuration each (of the quantity each analysis mission shows): the one
 * scoring the page solid and first, the others dashed; each named at its end. */
function AnalysedCurves({ overview, along }: { overview: Overview; along: AnalysedAlong[] }) {
  const asked = overview.analysis?.entry;
  const ordered = [...along].sort((a, b) => Number(b.entry === asked) - Number(a.entry === asked) || a.entry - b.entry);
  const quantity = overview.analysis_entries[ordered[0]!.entry]?.quantity ?? "";
  const missions = analysisMissionNames(overview);
  const files = [...new Set(ordered.map((item) => missions.get(overview.analysis_entries[item.entry]?.file ?? null) ?? ""))];
  // Of more than one analysis mission: each line says whose, by what tells their names apart (`(2026-12-23)`).
  const apart = new Map(files.length > 1 ? files.map((file, index) => [file, namesApart(files)[index]!]) : []);
  const lines = ordered.map((item, order) => {
    const entry = overview.analysis_entries[item.entry];
    const whose = entry ? apart.get(missions.get(entry.file ?? null) ?? "") : undefined;
    return {
      key: item.entry, label: entry ? `${whose ? `${whose} ` : ""}${entryName(overview, entry)}` : "",
      colour: CHECKPOINT_COLOURS[order % CHECKPOINT_COLOURS.length]!,
      dashed: order > 0, points: item.points.map((point) => ({ iteration: point.iteration, value: point.value.mean })),
    };
  });
  return (
    <div aria-label={`${quantity} at its checkpoints`}>
      <div className="mo-dim" style={{ fontSize: 11.5, marginBottom: 2 }}>{quantity} at its checkpoints ({files.join(", ")})</div>
      <CheckpointChart lines={lines} format={analysedFormat(overview, ordered[0]!.entry)} label={`${quantity} along training`} />
    </div>
  );
}

/** The analyses of its checkpoints: each analysis configuration's value (at its latest checkpoint analysed, or best:
 * as the page asks), which analysis launches read which of these launches, over which checkpoints; open its mission. */
function Analyses({ overview, along, launchNumbers, analysable, configurationLaunches }: {
  overview: Overview; along: AnalysedAlong[]; launchNumbers: ReadonlyMap<string, number>; analysable: boolean;
  /** The training launches it ran in: its results pages are theirs. */
  configurationLaunches: readonly string[];
}) {
  const navigate = useNavigate();
  const numbers = analysisLaunchNumbers(overview);
  const checkpoint = (overview.analysis?.checkpoint ?? "latest") as "latest" | "best";
  return (
    <div aria-label="Analyses of its checkpoints">
      <div className="mo-title" style={{ marginBottom: 4 }}>Analyses of its checkpoints</div>
      {along.length === 0 && (
        <span className="mo-dim" style={{ fontSize: 12.5 }}>
          not analysed{analysable ? ": analyse its checkpoints to see it here" : ""}
        </span>
      )}
      {along.map((item) => {
        const entry = overview.analysis_entries[item.entry];
        if (!entry) return null;
        const mission = overview.analyses.find((each) => each.file === entry.file);
        const value = valueAt(item, checkpoint, overview.analysis?.higher_is_better ?? true);
        const format = analysedFormat(overview, item.entry);
        const asked = overview.analysis?.entry === item.entry;
        return (
          <div key={item.entry} className="mo-analysis-row" aria-label={`${entryShort(overview, entry)} ${entry.quantity}`} title={entryTitle(overview, entry)}>
            <div style={{ minWidth: 0 }}>
              <div>
                <span className="mo-mono" style={{ fontWeight: 700, color: "#fff", overflowWrap: "anywhere" }}>{entryShort(overview, entry)}</span>
                <span className="mo-mono" style={{ marginLeft: 14, color: "#f5b76b", fontWeight: asked ? 700 : 400 }}>
                  {entry.quantity} {value ? format(value.value) : "–"}
                </span>
              </div>
              <div className="mo-dim" style={{ fontSize: 11 }}>
                {mission ? readsText(mission, launchNumbers, item.launches) : item.launches.map((launch) => `#${numbers.get(launch) ?? "?"}`).join(", ")}
                {" · "}{spanText(item)}{value && checkpoint === "best" ? ` · best at ${stepText(value.iteration)}` : ""}
              </div>
              {entry.file && (
                <ResultsLinks overview={overview} file={entry.file} trained={configurationLaunches} launches={item.launches} launchNumbers={launchNumbers} />
              )}
            </div>
            {entry.file && (
              <button type="button" className="mo-button" aria-label={`Open ${fileShort(entry.file)}`} title={entry.file}
                onClick={() => void navigate({ to: "/missions/$", params: { _splat: entry.file! }, search: { tab: "overview" } })}>
                Open ↗
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
