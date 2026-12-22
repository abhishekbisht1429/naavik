/** The configuration selected on the mission ring: its score and spread,
 * the launches that ran it, the settings it changed from its session file
 * (each with where its value came from), its runs, their curves, and what to
 * do with it: pick its checkpoints, compare it with another configuration,
 * launch it again. */

import { Menu } from "@mantine/core";
import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";

import { useCurves } from "../../../api/presentation";
import { CurvesFigure, useFigurePreferences } from "../../../ui/figures";
import { comparisonQuery } from "../../comparisons/search";
import {
  differences, fileShort, type Overview, originText, scoreColour, scoreFormat, scoreRange, settingNames, startNames,
  valueText,
} from "./overview";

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
}

export function SelectedConfiguration({ overview, index, names, launchNumbers, file, comparing, onCompare }: SelectedProps) {
  const navigate = useNavigate();
  const configuration = overview.configurations[index]!;
  const settings = settingNames(overview.facts);
  const files = startNames(overview);
  const format = scoreFormat(overview.configurations.flatMap((each) => (each.score ? [each.score.mean] : [])));
  const range = scoreRange(overview);
  const score = configuration.score;
  const colour = range && score ? scoreColour(score.mean, range.worst, range.best) : "#7f8bb0";
  const ranked = overview.configurations.flatMap((each, at) => (each.score ? [{ at, mean: each.score.mean }] : []))
    .sort((a, b) => (overview.outcome?.higher_is_better === false ? a.mean - b.mean : b.mean - a.mean));
  const rank = ranked.findIndex((each) => each.at === index);
  const runnerUp = rank === 0 ? ranked[1] : ranked[0];
  const changed = differences(overview, index, settings);
  const runs = overview.experiments.filter((experiment) => experiment.configuration === index);
  const tag = overview.outcome?.tag;
  const launches = configuration.launches.filter((launch) => overview.launches.find((each) => each.launch === launch)?.here);
  const start = overview.starts[configuration.start]!;
  const job = runs[0]?.name.split("/")[0];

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
          {score
            ? <>{tag} · {score.std !== null && score.std !== undefined ? `±${format(score.std)} over ` : ""}{score.n} finished run{score.n === 1 ? "" : "s"}</>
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
                <span className="mo-mono" style={{ fontWeight: 700 }}>
                  {valueText(difference.written.value, difference.written.present)} → {valueText(difference.value.value, difference.value.present)}
                </span>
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
              return (
                <div key={run.experiment} style={{ display: "contents" }}>
                  <svg width={10} height={10} aria-hidden>
                    {state === "running" ? <circle cx={5} cy={5} r={4} fill="none" stroke={runColour} strokeWidth={1.5} />
                      : <circle cx={5} cy={5} r={4} fill={state === "failed" ? "#ff3355" : runColour} />}
                  </svg>
                  <span className="mo-mono">#{launchNumbers.get(run.launch)} {run.name} seed {String(run.seed ?? "–")}</span>
                  <span className="mo-mono" style={{ textAlign: "right", color: state === "failed" ? "#ff3355" : state ? "#5ce1ff" : undefined }}>
                    {state ? `${state}${run.value !== null && run.value !== undefined ? ` · ${format(run.value)}` : ""}`
                      : run.value !== null && run.value !== undefined ? format(run.value) : "not read"}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {tag && launches.length > 0 && <RunCurves tag={tag} launches={launches} runs={runs.filter((run) => launches.includes(run.launch))} />}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Menu position="bottom-start" withinPortal>
          <Menu.Target>
            <button type="button" className="mo-button" disabled={runs.length === 0}>Pick checkpoints</button>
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
    </section>
  );
}

/** Its runs' curves of `tag`: each run's, and their band. */
function RunCurves({ tag, launches, runs }: { tag: string; launches: string[]; runs: Overview["experiments"] }) {
  const [{ pointsPerLine }] = useFigurePreferences();
  // Grouped by seed (a band) unless its sessions cannot be: then a line each.
  const [grouped, setGrouped] = useState(true);
  const query = {
    ...comparisonQuery({ mission: launches, run: [], metric: [], seed_groups: grouped, experiment: runs.map((run) => `${run.launch}/${run.name}`) }),
    quantity: tag, max_points: pointsPerLine,
  };
  const curves = useCurves(query);
  useEffect(() => { if (curves.isError && grouped) setGrouped(false); }, [curves.isError, grouped]);
  return (
    <div aria-label={`${tag} over training`}>
      <div className="mo-dim" style={{ fontSize: 11.5, marginBottom: 2 }}>{tag} over training</div>
      {curves.data ? <CurvesFigure curves={curves.data} label={`${tag} of the selected configuration`} />
        : <span className="mo-dim" style={{ fontSize: 12 }}>{curves.isError ? "its curves cannot be read" : "reading its curves…"}</span>}
    </div>
  );
}
