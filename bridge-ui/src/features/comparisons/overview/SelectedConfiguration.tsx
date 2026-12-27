/** The configuration selected on the mission ring: its score and spread,
 * the launches that ran it, the settings it changed from its session file
 * (each with where its value came from), its runs, their curves, and what to
 * do with it: pick its checkpoints, compare it with another configuration,
 * launch it again. */

import { Menu } from "@mantine/core";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { AnchorLink, MenuItemLink } from "../../../ui/links";
import { FigureHeight } from "../../../ui/figures";
import { ALONG_HEIGHT, type AlongLine, AlongOrSaid, AlongTraining, drawnAlong } from "./AlongTraining";
import { ComparePair } from "./ComparePair";
import { FoldButton, PanelBody } from "./PanelFold";
import { namedAs, RunCurves } from "./RunCurves";
import { runStateColour, runStateText, type RunState } from "./runStates";
import { RunMark } from "./StateMarks";
import { ValueChange } from "./ValueChange";
import {
  type AnalysedAlong, analysedFormat, analysedOf, analysisLaunchNumbers, readsText, spanText, stepText,
} from "./analyses";
import { LaunchNumbers } from "./LaunchNumber";
import { againLink, overviewLink } from "./overviewAddress";
import { ResultsLinks } from "./ResultsLinks";
import { differences, fileShort, originText, type Overview, type OverviewAsked, runLabels, scoreColour, scoredBy, scoreFormat, scoreRange, settingNames, standing, startNames, valueNames } from "./overview";
import { analysisMissionNames, entryName, entryShort, entryTitle, namesApart } from "./analysisNames";
import { launchPage, runPage } from "../../home/pages";
import { jobAndRecipe } from "../../launches/experimentTree";
import { plural } from "../../missions/describe";

export interface SelectedProps {
  overview: Overview;
  /** What the overview was asked with. */
  asked: OverviewAsked;
  index: number;
  names: readonly string[];
  launchNumbers: ReadonlyMap<string, number>;
  /** The mission file its launches are of (for Launch again with...); null: not known. */
  file: string | null;
  /** Picking another configuration to compare with: on while it is. */
  comparing: boolean;
  onCompare: () => void;
  /** The configuration it is compared with, in place (null: none). */
  compared: number | null;
  onCloseCompare: () => void;
  /** Folds the panel to the ring's side (none: it has no such control here). */
  onFold?: () => void;
}

export function SelectedConfiguration({ overview, asked, index, names, launchNumbers, file, comparing, onCompare, compared, onCloseCompare, onFold }: SelectedProps) {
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
  const job = runs[0] ? jobAndRecipe(runs[0].name)?.job : undefined;
  const by = scoredBy(overview);
  const along = analysedOf(overview, index);
  const byAnalysis = overview.analysis;
  const askedEntry = byAnalysis ? overview.analysis_entries[byAnalysis.entry] : undefined;
  const askedName = askedEntry ? entryName(overview, askedEntry) : null;
  const askedAlong = byAnalysis ? along.find((item) => item.entry === byAnalysis.entry) : undefined;
  const at = askedAlong?.iteration;
  const training = overview.training_scores[index];
  const trainingFormat = scoreFormat(overview.training_scores.flatMap((each) => (each ? [each.mean] : [])));

  const launchAgain = file === null ? null : againLink(file, overview, changed,
    { job: job ?? "again", name: `again-${names[index]!.toLowerCase()}`, sessionFile: start.session_file });

  return (
    <section className="mo-panel" aria-label="The selected configuration" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div className="mo-panel-head">
        <span className="mo-title">{names[index]} · selected</span>
        <span className="mo-note" style={{ flex: 1 }}>{configuration.experiments.length ? `${files[configuration.start]} · level ${configuration.level}` : "a session file no experiment ran as written"}</span>
        {onFold && <FoldButton onFold={onFold} />}
      </div>
      <PanelBody label="Of the selected configuration">
        <div style={{ display: "flex", gap: 14, alignItems: "center" }}>
          <span className="mo-mono" style={{ fontSize: 34, fontWeight: 700, color: colour, lineHeight: 1 }} aria-label="Its score">
            {score ? format(score.mean) : "–"}
          </span>
          <span style={{ fontSize: 12.5 }}>
            {score && byAnalysis
              ? <><span title={askedEntry ? entryTitle(overview, askedEntry) : undefined}>{by.tag}{askedName && askedName !== "as written" ? ` (${askedName})` : ""}</span> at {byAnalysis.checkpoint === "best" ? "its best checkpoint" : "the latest checkpoint"}{at !== null && at !== undefined ? ` (${stepText(at)})` : ""}
                {score.std !== null && score.std !== undefined ? ` · ±${format(score.std)} over ${score.n} training runs` : ""}
                {training && overview.outcome ? <> · {overview.outcome.tag} {trainingFormat(training.mean)} from its own sessions</> : null}</>
              : score
                ? <>{tag} · {score.std !== null && score.std !== undefined ? `±${format(score.std)} over ` : ""}{plural(score.n, "finished run")}</>
                : asked && configuration.experiments.length ? "not analysed by this entry"
                  : configuration.experiments.length ? "no finished run with the outcome" : "not run"}
            {configuration.failed ? <> · {configuration.failed} failed</> : null}
            {configuration.so_far ? <> · running {format(configuration.so_far.mean)} so far</> : null}
            <br />
            <span className="mo-dim">
              {configuration.launches.length ? <>ran in launches <LaunchNumbers launches={configuration.launches} numbers={launchNumbers} /></> : ""}
              {score && runnerUp ? ` · ${rank === 0 ? "2nd best" : "best"}: ${format(runnerUp.mean)} (${names[runnerUp.at]})` : ""}
              {/* The best by its mean only, where others are not clearly worse; and each of those says so. */}
              {overview.best === index && overview.rivals.length
                ? <span aria-label="Its rivals"> · not clearly better than {overview.rivals.slice(0, 4).map((rival) => names[rival]).join(", ")}
                  {overview.rivals.length > 4 ? ` and ${overview.rivals.length - 4} more` : ""}</span>
                : overview.rivals.includes(index) ? <span aria-label="Its rivals"> · not clearly worse than the best</span> : null}
              {configuration.commits.length > 1
                ? <span aria-label="Its commits"> · ran on {configuration.commits.length} commits ({configuration.commits.map((commit) => commit.slice(0, 7)).join(", ")}): its runs' code may differ</span>
                : null}
            </span>
          </span>
        </div>

        <div>
          <div className="mo-title" style={{ marginBottom: 4 }}>Differs from {fileShort(start.session_file)}</div>
          {changed.length === 0 ? (
            <span className="mo-dim" style={{ fontSize: 12.5 }}>nothing: the session file as written</span>
          ) : (
            <div className="mo-rows" style={{ gridTemplateColumns: "var(--mo-name-track) minmax(0, auto) auto" }} aria-label="Its settings changed">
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
            <div className="mo-runs" aria-label="Its runs">
              {runs.map((run) => {
                const runColour = range ? scoreColour(run.value, range.worst, range.best) : "#8fb4ff";
                const state = run.state === "finished" || run.state === null || run.state === undefined ? null : run.state;
                const stateColour = state ? runStateColour(state) : undefined;
                return (
                  <div key={run.experiment} className="mo-run">
                    <span className="mo-run-name">
                      {/* Marked as on the timeline. */}
                      <svg width={16} height={16} aria-hidden style={{ overflow: "visible" }}>
                        <RunMark state={(state ?? "finished") as RunState} cx={8} cy={8} colour={runColour} />
                      </svg>
                      {/* Two links, each said as what it opens: its launch (by its number, as launches are named here),
                          then the run itself. */}
                      <span className="mo-mono mo-run-links">
                        <AnchorLink {...launchPage(run.launch)} className="mo-open mo-run-launch"
                          title={`Open its launch's page: ${run.launch}`} aria-label={`Launch #${launchNumbers.get(run.launch) ?? "?"}'s page`}>
                          launch #{launchNumbers.get(run.launch) ?? "?"} ↗
                        </AnchorLink>
                        <span className="mo-dim"> · </span>
                        <AnchorLink {...runPage(run.launch, run.name)} className="mo-open"
                          title="Open its experiment page" aria-label={`Open #${launchNumbers.get(run.launch) ?? "?"} ${run.name}`}>
                          {run.name} seed {String(run.seed ?? "–")} ↗
                        </AnchorLink>
                      </span>
                    </span>
                    <span className="mo-mono mo-run-stands" style={{ color: stateColour }}>
                      {state ? `${runStateText(state, run.status)}${run.value !== null && run.value !== undefined ? ` · ${format(run.value)}` : ""}`
                        : run.value !== null && run.value !== undefined ? format(run.value) : "not read"}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <Charts overview={overview} along={along} format={format} trained={tag && launches.length > 0 ? (
          <RunCurves tag={tag} runs={runs.filter((run) => launches.includes(run.launch))}
            named={(curves) => namedAs(curves, () => names[index]!, runLabels(overview, runs, names).label)} figureLabel={`${tag} of the selected configuration`}
            // Beside an analysis's values it says whose it is; where an analysis scores the page, that it does not.
            label={byAnalysis ? `${tag} along training (its own sessions: not what scores the page)`
              : along.length ? `${tag} along training (its own sessions)` : undefined} />
        ) : null} />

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
                <MenuItemLink key={run.experiment} {...launchPage(run.launch)}
                  search={{ analyseExperiment: run.name }}>
                  #{launchNumbers.get(run.launch)} {run.name}
                </MenuItemLink>
              ))}
            </Menu.Dropdown>
          </Menu>
          <button type="button" className="mo-button" data-active={comparing || undefined} onClick={onCompare}
            aria-pressed={comparing}>{comparing ? "Click another configuration…" : "Compare with…"}</button>
          {launchAgain && <Link className="mo-button" {...launchAgain}>Launch again with…</Link>}
        </div>
        {compared !== null && compared !== index && <ComparePair overview={overview} asked={asked} a={index} b={compared} names={names} onClose={onCloseCompare} />}
      </PanelBody>
    </section>
  );
}

/** Its charts, each as wide as the panel, side by side only where both have room: what scores the page first. An
 * analysis scores it: that quantity at its checkpoints (said in words where there is no line to draw: one
 * checkpoint, or none analysed), then its own sessions' metric, titled as not the outcome. Its runs score it: their
 * curves, then what the analyses of its checkpoints found. */
function Charts({ overview, along, trained, format }: {
  overview: Overview; along: AnalysedAlong[]; trained: ReactNode; format: (value: number) => string;
}) {
  const lines = analysedLines(overview, along);
  const chart = { lines: lines.lines, quantity: lines.quantity, label: `${lines.quantity} along training`,
    heading: `${lines.quantity} at its checkpoints`, detail: lines.files.join(", ") };
  const analysed = overview.analysis ? <AlongOrSaid {...chart} format={format} />
    : drawnAlong(lines.lines) ? <AlongTraining {...chart} /> : null;
  if (!trained && !analysed) return null;
  // Two charts are one height, to be read across.
  const curves = trained && <FigureHeight height={drawnAlong(lines.lines) ? ALONG_HEIGHT : null}>{trained}</FigureHeight>;
  return <div className="mo-charts">{overview.analysis ? <>{analysed}{curves}</> : <>{curves}{analysed}</>}</div>;
}

/** Its values along training, an analysis configuration each. An analysis scores the page: that quantity as its
 * mission's analysis configurations found it, the one asked first (what another mission shows is another quantity:
 * its row says it). Else the quantity each analysis mission shows; of more than one mission, each says whose. */
function analysedLines(overview: Overview, along: AnalysedAlong[]): { lines: AlongLine[]; quantity: string; files: string[] } {
  const scored = overview.analysis;
  const asked = scored?.entry;
  const entryOf = (item: AnalysedAlong) => overview.analysis_entries[item.entry];
  const shown = scored ? along.filter((item) => entryOf(item)?.file === scored.file && entryOf(item)?.quantity === scored.quantity) : along;
  const ordered = [...shown].sort((a, b) => Number(b.entry === asked) - Number(a.entry === asked) || a.entry - b.entry);
  const quantity = scored ? scoredBy(overview).tag : ordered.length ? entryOf(ordered[0]!)?.quantity ?? "" : "";
  const missions = analysisMissionNames(overview);
  const files = scored ? [missions.get(scored.file ?? null) ?? ""]
    : [...new Set(ordered.map((item) => missions.get(entryOf(item)?.file ?? null) ?? ""))];
  // Of more than one analysis mission: each line says whose, by what tells their names apart (`(2026-12-23)`).
  const apart = new Map(files.length > 1 ? files.map((file, index) => [file, namesApart(files)[index]!]) : []);
  const lines = ordered.map((item) => {
    const entry = entryOf(item);
    const whose = entry ? apart.get(missions.get(entry.file ?? null) ?? "") : undefined;
    return { name: entry ? `${whose ? `${whose} ` : ""}${entryName(overview, entry)}` : `analysis ${item.entry}`, points: item.points };
  });
  return { lines, quantity, files };
}

/** The analyses of its checkpoints: each analysis configuration's value (at its latest checkpoint analysed, or best:
 * as the page asks), which analysis launches read which of these launches, over which checkpoints; open its mission. */
function Analyses({ overview, along, launchNumbers, analysable, configurationLaunches }: {
  overview: Overview; along: AnalysedAlong[]; launchNumbers: ReadonlyMap<string, number>; analysable: boolean;
  /** The training launches it ran in: its results pages are theirs. */
  configurationLaunches: readonly string[];
}) {
  const numbers = analysisLaunchNumbers(overview);
  const checkpoint = overview.analysis?.checkpoint ?? "latest";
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
        const format = analysedFormat(overview, item.entry);
        const asked = overview.analysis?.entry === item.entry;
        return (
          <div key={item.entry} className="mo-analysis-row" aria-label={`${entryShort(overview, entry)} ${entry.quantity}`} title={entryTitle(overview, entry)}>
            <div style={{ minWidth: 0 }}>
              <div>
                <span className="mo-mono" style={{ fontWeight: 700, color: "#fff", overflowWrap: "anywhere" }}>{entryShort(overview, entry)}</span>
                <span className="mo-mono" style={{ marginLeft: 14, color: "#f5b76b", fontWeight: asked ? 700 : 400 }}>
                  {entry.quantity} {item.score ? format(item.score.mean) : "–"}
                </span>
              </div>
              <div className="mo-dim" style={{ fontSize: 11 }}>
                {mission ? readsText(mission, launchNumbers, item.launches) : item.launches.map((launch) => `#${numbers.get(launch) ?? "?"}`).join(", ")}
                {" · "}{spanText(item)}{checkpoint === "best" && item.iteration !== null ? ` · best at ${stepText(item.iteration)}` : ""}
              </div>
              {entry.file && (
                <ResultsLinks overview={overview} file={entry.file} trained={configurationLaunches} launches={item.launches} launchNumbers={launchNumbers} />
              )}
            </div>
            {entry.file && (
              <Link className="mo-button" aria-label={`Open ${fileShort(entry.file)}`} title={entry.file} {...overviewLink(entry.file)}>
                Open ↗
              </Link>
            )}
          </div>
        );
      })}
    </div>
  );
}
