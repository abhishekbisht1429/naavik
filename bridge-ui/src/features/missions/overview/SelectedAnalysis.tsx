/** An analysis mission's configuration selected: its score (at each training run's latest checkpoint analysed, or
 * its best) and spread, the training configuration it analysed, the settings it changed from the files as written
 * (the training's, `source`, and its own), its values along training beside the best's, its experiments by launch
 * (what each read), and what to do with it: open the training mission, compare it, analyse again, pick
 * checkpoints to analyse. */

import { Menu } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";

import { AnchorLink } from "../../../ui/links";
import { ComparePair } from "./ComparePair";
import { ValueChange } from "./ValueChange";

import { alongCheckpoints, iterationSpan, launchReads, namesText, provenanceText, stepText } from "./analyses";
import { CHECKPOINT_COLOURS, CheckpointChart } from "./CheckpointChart";
import {
  differences, fileShort, type Overview, scoreColour, scoreFormat, scoreRange, scoredBy, scoring, settingNames,
  shortText, startNames, valueText,
} from "./overview";
import type { SelectedProps } from "./SelectedConfiguration";

export function SelectedAnalysis({ overview, index, names, launchNumbers, file, comparing, onCompare, compared, onCloseCompare }: SelectedProps) {
  const navigate = useNavigate();
  const configuration = overview.configurations[index]!;
  const settings = settingNames(overview.facts);
  const starts = startNames(overview);
  const values = overview.configurations.flatMap((each) => (each.score ? [each.score.mean] : []));
  const format = scoreFormat(values.length ? values : overview.experiments.flatMap((each) => (each.value !== null && each.value !== undefined ? [each.value] : [])));
  const range = scoreRange(overview);
  const score = configuration.score;
  const colour = range && score ? scoreColour(score.mean, range.worst, range.best) : "#7f8bb0";
  const by = scoredBy(overview);
  const changed = differences(overview, index, settings);
  const experiments = overview.experiments.filter((experiment) => experiment.configuration === index);
  const start = overview.starts[configuration.start]!;
  const trainedFiles = [...new Set(overview.trained.flatMap((item) => (item.file ? [item.file] : [])))];
  const sourceChanges = changed.filter((difference) => overview.facts[difference.fact]?.source);
  const along = alongCheckpoints(overview, index);
  const best = overview.best;
  const bestAlong = best !== null && best !== undefined && best !== index ? alongCheckpoints(overview, best) : [];
  const latest = along.length ? along[along.length - 1]! : null;
  const checkpoint = overview.outcome?.reading === "best" ? "best" : "latest";
  const ranked = overview.configurations.flatMap((each, at) => (each.score ? [{ at, mean: each.score.mean }] : []))
    .sort((a, b) => (scoring(overview)?.higher_is_better === false ? a.mean - b.mean : b.mean - a.mean));
  const rank = ranked.findIndex((each) => each.at === index);
  const runnerUp = rank === 0 ? ranked[1] : ranked[0];
  const job = experiments[0]?.name.split("/")[0];
  const sources = [...new Map(experiments.flatMap((experiment) => (experiment.source ? [[experiment.source.experiment, experiment.source] as const] : []))).values()];

  const analyseAgain = () => {
    const overrides = changed.filter((difference) => !overview.facts[difference.fact]?.source).map((difference) => {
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
        <span className="mo-note" style={{ flex: 1 }}>{configuration.experiments.length ? "an analysis configuration" : "not analysed"}</span>
        {trainedFiles.map((trained) => (
          <button key={trained} type="button" className="mo-button" data-tone="go" aria-label={`Open in ${fileShort(trained)}`}
            onClick={() => void navigate({ to: "/missions/$", params: { _splat: trained }, search: { tab: "overview" } })}>
            Open in {fileShort(trained)} ↗
          </button>
        ))}
      </div>
      <div style={{ display: "flex", gap: 14, alignItems: "center" }}>
        <span className="mo-mono" style={{ fontSize: 34, fontWeight: 700, color: colour, lineHeight: 1 }} aria-label="Its score">
          {score ? format(score.mean) : "–"}
        </span>
        <span style={{ fontSize: 12.5 }}>
          {score
            ? <>{by.tag} at the {checkpoint} checkpoint{checkpoint === "latest" && latest ? ` (${stepText(latest.iteration)})` : ""}
              {" · "}{score.std !== null && score.std !== undefined ? `±${format(score.std)} over ` : ""}{score.n} training run{score.n === 1 ? "" : "s"}</>
            : configuration.experiments.length ? "its analyses are not read here" : "no analysis of this training configuration"}
          <br />
          <span className="mo-dim">
            the analysis of {trainedFiles.map(fileShort).join(", ") || "the training"}: {start.source_file ? fileShort(start.source_file) : "?"}
            {sourceChanges.map((difference) => `, ${difference.name.replace(/^source /, "")} ${shortText(valueText(difference.value.value, difference.value.present))}`).join("")}
            {score && runnerUp ? ` · ${rank === 0 ? "2nd best" : "best"}: ${format(runnerUp.mean)} (${names[runnerUp.at]})` : ""}
          </span>
        </span>
      </div>

      <div>
        <div className="mo-title" style={{ marginBottom: 4 }}>Differs from the files as written</div>
        <div className="mo-rows" style={{ gridTemplateColumns: "minmax(0, 1fr) auto auto" }} aria-label="Its settings changed">
          {changed.map((difference) => (
            <div key={difference.fact} style={{ display: "contents" }}>
              <span title={difference.address}>{difference.name}{overview.facts[difference.fact]?.source ? "" : " (its own)"}</span>
              <ValueChange written={difference.written} value={difference.value} />
              <span className="mo-dim" style={{ fontSize: 11.5, textAlign: "right" }} title={difference.value.origin?.at ?? undefined}>
                {provenanceText(overview, index, difference, launchNumbers, file)}
              </span>
            </div>
          ))}
          <span>files as written</span>
          <span className="mo-mono" style={{ fontWeight: 700 }}>{starts[configuration.start]}</span>
          <span />
        </div>
      </div>

      {along.length > 0 && (
        <div aria-label={`${by.tag} along training`}>
          <div className="mo-dim" style={{ fontSize: 11.5, marginBottom: 2 }}>{by.tag} along training (at each checkpoint's iteration)</div>
          <CheckpointChart format={format} label={`${by.tag} of ${names[index]} along training`} height={150} lines={[
            { key: index, label: names[index]!, colour: CHECKPOINT_COLOURS[0], points: along.map((point) => ({ iteration: point.iteration, value: point.mean })) },
            ...(bestAlong.length ? [{ key: best!, label: names[best!]!, colour: CHECKPOINT_COLOURS[1], dashed: true,
              points: bestAlong.map((point) => ({ iteration: point.iteration, value: point.mean })) }] : []),
          ]} />
        </div>
      )}

      {experiments.length > 0 && <ItsExperiments overview={overview} experiments={experiments} launchNumbers={launchNumbers} file={file} />}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button type="button" className="mo-button" data-active={comparing || undefined} onClick={onCompare}
          aria-pressed={comparing}>{comparing ? "Click another configuration…" : "Compare with…"}</button>
        <button type="button" className="mo-button" onClick={analyseAgain}>Analyse again with…</button>
        <Menu position="bottom-start" withinPortal>
          <Menu.Target>
            <button type="button" className="mo-button" disabled={sources.length === 0}>Pick checkpoints</button>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Label>The training runs it read</Menu.Label>
            {sources.map((source) => (
              <Menu.Item key={source.experiment}
                onClick={() => void navigate({ to: "/launches/$launch", params: { launch: source.launch }, search: { analyseExperiment: source.name } })}>
                {source.name}
              </Menu.Item>
            ))}
          </Menu.Dropdown>
        </Menu>
      </div>
      {compared !== null && compared !== index && <ComparePair overview={overview} a={index} b={compared} names={names} onClose={onCloseCompare} />}
    </section>
  );
}

/** Its experiments by launch: their names in short, what each launch's read (the training's file and launch,
 * its runs), over which checkpoints. */
function ItsExperiments({ overview, experiments, launchNumbers, file }: {
  overview: Overview; experiments: Overview["experiments"]; launchNumbers: ReadonlyMap<string, number>; file: string;
}) {
  const reads = launchReads(overview);
  const mission = fileShort(file).replace(/\.ya?ml$/, "");
  const byLaunch = new Map<string, Overview["experiments"]>();
  for (const experiment of experiments) byLaunch.set(experiment.launch, [...(byLaunch.get(experiment.launch) ?? []), experiment]);
  return (
    <div aria-label="Its experiments">
      <div className="mo-title" style={{ marginBottom: 4 }}>Its experiments ({experiments.length})</div>
      {[...byLaunch].map(([launch, mine]) => {
        const iterations = mine.flatMap((experiment) => (experiment.source ? [experiment.source.iteration] : []));
        const span = iterationSpan(iterations);
        return (
          <div key={launch} className="mo-experiments-row">
            <AnchorLink to="/launches/$launch" params={{ launch }} className="mo-mono mo-open" style={{ color: "#5ce1ff", fontWeight: 700 }}
              title="Open its launch page">{mission} #{launchNumbers.get(launch) ?? "?"} ↗</AnchorLink>
            <span className="mo-mono">
              {namesText(mine.map((experiment) => experiment.name))}{reads.get(launch) ? ` ← ${reads.get(launch)}` : ""}
              <br />
              <span className="mo-dim">
                {namesText([...new Set(mine.flatMap((experiment) => (experiment.source ? [experiment.source.name] : [])))]) || "what it read is not known here"}
                {span ? ` · ${span}` : ""}
              </span>
            </span>
          </div>
        );
      })}
      <div className="mo-dim" style={{ fontSize: 11.5, marginTop: 4 }}>
        a dot: what trained the checkpoint + its own settings; the training seed is a seed; checkpoints are its curve.
      </div>
    </div>
  );
}
