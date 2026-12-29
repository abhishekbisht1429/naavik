/** A results page's tree of runs: the training launch's runs as its checkpoint listing has them (the
 * launch's Analyse page's tree: the same levels, kept state and run keys), each split by the analysis's own
 * settings it was analysed with (levels under the training's), its analysed checkpoints the ones that can be
 * selected; or, where the listing cannot be read, the runs analysed alone. A row is a run analysis (its key) or
 * a run not analysed (its experiment). Selections are by checkpoint key (`iteration@row`), as on the Analyse page. */

import type { AnalysedCheckpoint, AnalysisSetting } from "../../api/analysis";
import type { Model } from "../../api/models";
import { stateLabel, stateTone } from "../../ui/StateBadge";
import { checkpointKey } from "./checkpointSelection";
import { type CheckpointMark, experimentLevels, type MarkState, type TreeCheckpoint, type TreeRun, type TreeRuns } from "./experimentTree";
import { type RunAnalysis, settingLabels } from "./resultsTable";

/** A tree of the runs analysed, and which of its checkpoints were. */
export interface AnalysedTree {
  runs: TreeRuns;
  /** The checkpoint keys of the analysed checkpoints: the only ones that can be selected. */
  selectable: Set<string>;
  /** Each row's run analysis (by row key; a row not analysed has none). */
  analysisOf: Map<string, RunAnalysis>;
  /** Run analyses of runs the listing does not have (another launch's, or since removed): rows of their own. */
  unlisted: RunAnalysis[];
}

/** An analysis setting's level on the tree: apart from a training setting of the same name. */
const analysisLevel = (name: string) => `analysis\u0000${name}`;

/** The analysis's own settings it was run with more than one value of (one value tells no run apart) as
 * levels: their names ("analysis: depth"), seeds, all split by last. */
function ownLevels(settings: AnalysisSetting[]) {
  const labels = settingLabels(settings);
  const own = settings.filter((each) => each.of === "analysis" && each.values.length > 1);
  return {
    own,
    names: own.map((each): [string, string] => [analysisLevel(each.name), `analysis: ${labels.get(each.name) ?? each.name}`]),
    seeds: own.filter((each) => each.seed).map((each) => analysisLevel(each.name)),
    last: new Set(own.map((each) => analysisLevel(each.name))),
  };
}

/** The training's settings the analyses differ in as levels (named as the core names them, as a launch's listing
 * does): their short names and seeds. */
function trainingLevels(settings: AnalysisSetting[]) {
  const labels = settingLabels(settings);
  const training = settings.filter((each) => each.of === "training");
  return {
    training,
    names: training.map((each): [string, string] => [each.name, labels.get(each.name) ?? each.name]),
    seeds: training.filter((each) => each.seed).map((each) => each.name),
  };
}

/** A run analysis's training values, as the core gives them (`AnalysedRun.settings`: a setting its launch fixed too). */
const trainingValues = (training: AnalysisSetting[], analysis: RunAnalysis): [string, unknown][] =>
  training.filter((setting) => setting.name in analysis.run.settings).map((setting) => [setting.name, analysis.run.settings[setting.name]]);

const ownValues = (own: AnalysisSetting[], analysis: RunAnalysis): [string, unknown][] =>
  own.filter((setting) => setting.name in analysis.analysis).map((setting) => [analysisLevel(setting.name), analysis.analysis[setting.name]]);

const analysedCheckpoints = (analysis: RunAnalysis): TreeCheckpoint[] =>
  analysis.checkpoints.map((iteration) => ({ iteration, total_iterations: analysis.length }));

function made(runs: TreeRuns, rows: TreeRun[], analyses: Map<string, RunAnalysis>, unlisted: RunAnalysis[]): AnalysedTree {
  const selectable = new Set([...analyses].flatMap(([row, analysis]) => analysis.checkpoints.map((iteration) => checkpointKey(row, iteration))));
  // A row is an analysis of a run (of any launch), or a run of the listing.
  const experimentOf = (row: string) => {
    const analysis = analyses.get(row);
    return analysis ? `experiment:${analysis.run.launch}/${analysis.run.experiment}` : runs.experimentOf?.(row) ?? null;
  };
  return { runs: { ...runs, runs: rows, experimentOf }, selectable, analysisOf: analyses, unlisted };
}

/** The launch's tree (`listed`: its runs as its listing has them) with its analyses: a run analysed with
 * several combinations of the analysis's own settings is a row for each, under levels of those settings;
 * its checkpoints the listing's, and any it was analysed at that the listing no longer has. */
export function listedTree(listed: TreeRuns, analyses: RunAnalysis[], settings: AnalysisSetting[]): AnalysedTree {
  const { own, names, seeds, last } = ownLevels(settings);
  const trained = trainingLevels(settings);
  const listedExperiments = new Set(listed.runs.map((run) => run.run));
  // A run of this launch the listing has (`listed.name`: the launch); another launch's run is never one of its.
  const isListed = (analysis: RunAnalysis) => analysis.run.launch === listed.name && listedExperiments.has(analysis.run.experiment);
  const byExperiment = new Map<string, RunAnalysis[]>();
  for (const analysis of analyses.filter(isListed)) {
    const of = byExperiment.get(analysis.run.experiment) ?? [];
    of.push(analysis);
    byExperiment.set(analysis.run.experiment, of);
  }
  const analysisOf = new Map<string, RunAnalysis>();
  const rows = listed.runs.flatMap((run): TreeRun[] => {
    const made = byExperiment.get(run.run) ?? [];
    if (made.length === 0) return [run];
    return made.map((analysis) => {
      analysisOf.set(analysis.key, analysis);
      const listedAt = new Set(run.checkpoints.map((checkpoint) => checkpoint.iteration));
      const gone = analysedCheckpoints(analysis).filter((checkpoint) => !listedAt.has(checkpoint.iteration));
      // The listing's values, then the core's for the run analysed (one its launch fixed too).
      const values = new Map([...run.values, ...trainingValues(trained.training, analysis), ...ownValues(own, analysis)]);
      return { run: analysis.key, values, checkpoints: [...run.checkpoints, ...gone] };
    });
  });
  const unlisted = analyses.filter((analysis) => !isListed(analysis));
  for (const analysis of unlisted) {
    analysisOf.set(analysis.key, analysis);
    const values = new Map([...experimentLevels(analysis.run.experiment), ...trainingValues(trained.training, analysis), ...ownValues(own, analysis)]);
    rows.push({ run: analysis.key, values, checkpoints: analysedCheckpoints(analysis) });
  }
  const tree = {
    ...listed, lastLevels: last,
    names: new Map([...trained.names, ...listed.names, ...names]), seeds: new Set([...listed.seeds, ...trained.seeds, ...seeds]),
  };
  return made(tree, rows, analysisOf, unlisted);
}

/** The runs analysed alone (the launch's listing unread): the training's settings, then the analysis's own. */
export function analysesTree(analyses: RunAnalysis[], settings: AnalysisSetting[], name: string, keptAs: string): AnalysedTree {
  const { own, names, seeds, last } = ownLevels(settings);
  const trained = trainingLevels(settings);
  const rows = analyses.map((analysis): TreeRun => ({
    run: analysis.key,
    values: new Map<string, unknown>([...trainingValues(trained.training, analysis), ...ownValues(own, analysis)]),
    checkpoints: analysedCheckpoints(analysis),
  }));
  const tree: TreeRuns = {
    name, runs: rows, keptAs, lastLevels: last,
    names: new Map([...trained.names, ...names]), seeds: new Set([...trained.seeds, ...seeds]),
  };
  return made(tree, rows, new Map(analyses.map((analysis) => [analysis.key, analysis])), []);
}

/** The run analyses with a checkpoint selected (by their keys). */
export function shownOf(selected: ReadonlySet<string>, tree: AnalysedTree): Set<string> {
  const shown = new Set<string>();
  for (const key of selected) {
    const analysis = tree.analysisOf.get(key.slice(key.indexOf("@") + 1));
    if (analysis && tree.selectable.has(key)) shown.add(analysis.key);
  }
  return shown;
}

/** The analysed checkpoints `selected` (those that can be), as the analysis routes name them. */
export function checkpointsOf(selected: ReadonlySet<string>, tree: AnalysedTree): AnalysedCheckpoint[] {
  const named: AnalysedCheckpoint[] = [];
  for (const key of selected) {
    const at = key.indexOf("@");
    const analysis = tree.analysisOf.get(key.slice(at + 1));
    if (!analysis || !tree.selectable.has(key)) continue;
    named.push({ launch: analysis.run.launch, experiment: analysis.run.experiment, iteration: Number(key.slice(0, at)), settings: analysis.analysis });
  }
  return named;
}

/** The checkpoints a chart keeps as its own: each checkpoint key it has, and every analysed checkpoint of a row key it has
 * (as charts kept them before checkpoints were selected). */
export function keptSelection(kept: readonly string[], tree: AnalysedTree): Set<string> {
  const rows = new Set(kept);
  return new Set([...tree.selectable].filter((key) => rows.has(key) || rows.has(key.slice(key.indexOf("@") + 1))));
}

/** Where the analyses of an analysis launch stand: the launch, the training launch they read (`source`), what each
 * of its experiments analyses (`MissionStatus.analysed`) and its experiments' states. */
export interface Standing {
  mission: string;
  source: string;
  analysed: Model<"MissionStatus">["analysed"];
  experiments: readonly Model<"ExperimentState">[];
}

/** Where an experiment in `state` stands as a mark; null: it ended well (its results are what shows it). */
export function markOf(state: string): MarkState | null {
  const tone = stateTone(state);
  return tone === "green" ? null : tone === "red" ? "failed" : tone === "orange" ? "stopped" : tone === "blue" ? "running" : "queued";
}

/** Of several analyses of one checkpoint, the mark that is said: a failure first, then what still runs or waits. */
const MARK_RANK: Record<MarkState, number> = { failed: 3, running: 2, queued: 1, stopped: 0 };

/** The experiments of `standing`'s launch that analyse a checkpoint of its `source`: each with what it analyses and
 * its state ("no status": the launch does not say it yet), in the launch's order. */
export function standingAnalyses(standing: Standing) {
  const states = new Map(standing.experiments.map((each) => [each.name, each]));
  const named = [...standing.experiments.map((each) => each.name), ...Object.keys(standing.analysed).filter((name) => !states.has(name))];
  return named.flatMap((name) => {
    const of = standing.analysed[name];
    if (!of || of.mission !== standing.source) return [];
    const row = states.get(name);
    return [{ name, run: of.experiment, iteration: of.iteration, state: row?.state ?? "no status", why: (row?.waiting ?? row?.detail) || null }];
  });
}

/** `tree` with where the launch's analyses stand: every checkpoint it analyses is on the tree (`analysing`, by
 * checkpoint key; a row given one its listing lacks), and one whose analysis has not ended well is marked, on every
 * row of its training run that has no result there. A run analysed with several of the analysis's own settings has
 * a row for each: the mark is on each of them without a result, since the launch does not say which experiment is
 * which row's. */
export function withStanding(tree: AnalysedTree, standing: Standing): { tree: AnalysedTree; marks: Map<string, CheckpointMark>; analysing: Set<string> } {
  // By training run, then iteration: the mark there (null: its analysis ended well).
  const at = new Map<string, Map<number, CheckpointMark | null>>();
  for (const each of standingAnalyses(standing)) {
    if (each.iteration === null) continue;
    const state = markOf(each.state);
    const of = at.get(each.run) ?? new Map<number, CheckpointMark | null>();
    const there = of.get(each.iteration) ?? null;
    const said = `${each.name}: ${stateLabel(each.state)}${each.why ? ` (${each.why})` : ""}`;
    of.set(each.iteration, state === null ? there
      : !there ? { state, said }
        : { state: MARK_RANK[state] > MARK_RANK[there.state] ? state : there.state, said: `${there.said}\n${said}` });
    at.set(each.run, of);
  }
  const marks = new Map<string, CheckpointMark>();
  const analysing = new Set<string>();
  const rows = tree.runs.runs.map((run): TreeRun => {
    const analysis = tree.analysisOf.get(run.run);
    if (analysis && analysis.run.launch !== standing.source) return run;      // another launch's run
    const found = at.get(analysis ? analysis.run.experiment : run.run);
    if (!found) return run;
    const listedAt = new Set(run.checkpoints.map((checkpoint) => checkpoint.iteration));
    const added: TreeCheckpoint[] = [];
    for (const [iteration, mark] of found) {
      const key = checkpointKey(run.run, iteration);
      analysing.add(key);
      if (tree.selectable.has(key)) continue;
      if (mark) marks.set(key, mark);
      if (!listedAt.has(iteration)) added.push({ iteration, total_iterations: run.checkpoints[0]?.total_iterations ?? null });
    }
    return added.length ? { ...run, checkpoints: [...run.checkpoints, ...added] } : run;
  });
  return { tree: { ...tree, runs: { ...tree.runs, runs: rows } }, marks, analysing };
}
