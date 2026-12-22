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
  type AnalysedAlong, analysedFormat, analysedOf, analysisLaunchNumbers, entryText, ownText, readsText, spanText, stepText,
  valueAt,
} from "./analyses";
import {
  differences, fileShort, type Overview, originText, scoreColour, scoreFormat, scoreRange, scoredBy, scoring, settingNames,
  startNames, valueText,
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
    .sort((a, b) => (scoring(overview)?.higher_is_better === false ? a.mean - b.mean : b.mean - a.mean));
  const rank = ranked.findIndex((each) => each.at === index);
  const runnerUp = rank === 0 ? ranked[1] : ranked[0];
  const changed = differences(overview, index, settings);
  const runs = overview.experiments.filter((experiment) => experiment.configuration === index);
  const tag = overview.outcome?.tag;
  const launches = configuration.launches.filter((launch) => overview.launches.find((each) => each.launch === launch)?.here);
  const start = overview.starts[configuration.start]!;
  const job = runs[0]?.name.split("/")[0];
  const by = scoredBy(overview);
  const along = analysedOf(overview, index);
  const asked = overview.analysis;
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
            ? <>{by.tag} ({ownText(asked.settings)}) at {asked.checkpoint === "best" ? "its best checkpoint" : "the latest checkpoint"}{at ? ` (${stepText(at.iteration)})` : ""}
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

      {(tag && launches.length > 0) || along.length > 0 ? (
        <div style={{ display: "grid", gridTemplateColumns: along.length && tag && launches.length ? "repeat(2, minmax(0, 1fr))" : "minmax(0, 1fr)", gap: 10 }}>
          {tag && launches.length > 0 && <RunCurves tag={tag} launches={launches} runs={runs.filter((run) => launches.includes(run.launch))}
            label={along.length ? `${tag} along training (its own sessions)` : undefined} />}
          {along.length > 0 && <AnalysedCurves overview={overview} along={along} />}
        </div>
      ) : null}

      {(along.length > 0 || overview.analyses.length > 0) && (
        <Analyses overview={overview} along={along} launchNumbers={launchNumbers} analysable={runs.length > 0} />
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
    </section>
  );
}

/** Its runs' curves of `tag`: each run's, and their band. */
function RunCurves({ tag, launches, runs, label }: { tag: string; launches: string[]; runs: Overview["experiments"]; label?: string }) {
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
      <div className="mo-dim" style={{ fontSize: 11.5, marginBottom: 2 }}>{label ?? `${tag} over training`}</div>
      {curves.data ? <CurvesFigure curves={curves.data} label={`${tag} of the selected configuration`} />
        : <span className="mo-dim" style={{ fontSize: 12 }}>{curves.isError ? "its curves cannot be read" : "reading its curves…"}</span>}
    </div>
  );
}

/** The colours of a configuration's analyses along training: the one scoring the page first. */
const ANALYSED_COLOURS = ["#f5b76b", "#5b8cff", "#c9a2ff", "#5ce1ff"] as const;

/** Its values along training, an analysis configuration each (of the quantity each analysis mission shows): the one
 * scoring the page solid and first, the others dashed; each named at its end. */
function AnalysedCurves({ overview, along }: { overview: Overview; along: AnalysedAlong[] }) {
  const asked = overview.analysis?.entry;
  const ordered = [...along].sort((a, b) => Number(b.entry === asked) - Number(a.entry === asked) || a.entry - b.entry);
  const quantity = overview.analysis_entries[ordered[0]!.entry]?.quantity ?? "";
  const files = [...new Set(ordered.map((item) => fileShort(overview.analysis_entries[item.entry]?.file ?? "")))];
  const points = ordered.flatMap((item) => item.points);
  const [width, height, left, right, top, bottom] = [320, 210, 40, 58, 10, 18];
  const xs = points.map((point) => point.iteration);
  const ys = points.map((point) => point.value.mean);
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
  const pad = (y1 - y0 || Math.abs(y1) || 1) * 0.12;
  const [low, high] = [y0 - pad, y1 + pad];
  const x = (iteration: number) => left + (x1 === x0 ? 0.5 : (iteration - x0) / (x1 - x0)) * (width - left - right);
  const y = (value: number) => top + (1 - (value - low) / (high - low)) * (height - top - bottom);
  const format = analysedFormat(overview, ordered[0]!.entry);
  const ticks = [high - pad, (high + low) / 2, low + pad];
  const steps = [...new Set(xs)].sort((a, b) => a - b);
  const shownSteps = steps.length > 5 ? [steps[0]!, steps[Math.floor(steps.length / 2)]!, steps[steps.length - 1]!] : steps;
  return (
    <div aria-label={`${quantity} at its checkpoints`}>
      <div className="mo-dim" style={{ fontSize: 11.5, marginBottom: 2 }}>{quantity} at its checkpoints ({files.join(", ")})</div>
      <svg viewBox={`0 0 ${width} ${height}`} width="100%" style={{ display: "block", background: "#070a12", borderRadius: 4, border: "1px solid rgba(92, 225, 255, 0.12)" }}>
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={left} x2={width - right} y1={y(tick)} y2={y(tick)} stroke="#1a2236" strokeWidth={1} />
            <text x={left - 5} y={y(tick) + 3} fontSize={9} fill="#7f8bb0" textAnchor="end" fontFamily="var(--mantine-font-family-monospace)">{format(tick)}</text>
          </g>
        ))}
        {shownSteps.map((step) => (
          <text key={step} x={x(step)} y={height - 5} fontSize={9} fill="#7f8bb0" textAnchor="middle" fontFamily="var(--mantine-font-family-monospace)">{stepText(step)}</text>
        ))}
        {ordered.map((item, order) => {
          const colour = ANALYSED_COLOURS[order % ANALYSED_COLOURS.length]!;
          const entry = overview.analysis_entries[item.entry];
          const last = item.points[item.points.length - 1]!;
          const path = item.points.map((point, at) => `${at ? "L" : "M"}${x(point.iteration).toFixed(1)},${y(point.value.mean).toFixed(1)}`).join(" ");
          return (
            <g key={item.entry} aria-label={`${entry ? entryText(entry) : "an analysis"} along training`}>
              <path d={path} fill="none" stroke={colour} strokeWidth={2} strokeDasharray={order ? "4 3" : undefined} />
              {item.points.map((point) => <circle key={point.iteration} cx={x(point.iteration)} cy={y(point.value.mean)} r={2.6} fill={colour} />)}
              <text x={x(last.iteration) + 6} y={y(last.value.mean) + 3} fontSize={9.5} fill={colour} fontWeight={700}
                fontFamily="var(--mantine-font-family-monospace)">{entry ? ownText(entry.settings) : ""}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/** The analyses of its checkpoints: each analysis configuration's value (at its latest checkpoint analysed, or best:
 * as the page asks), which analysis launches read which of these launches, over which checkpoints; open its mission. */
function Analyses({ overview, along, launchNumbers, analysable }: {
  overview: Overview; along: AnalysedAlong[]; launchNumbers: ReadonlyMap<string, number>; analysable: boolean;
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
          <div key={item.entry} className="mo-analysis-row" aria-label={`${entryText(entry)} ${entry.quantity}`}>
            <div style={{ minWidth: 0 }}>
              <div>
                <span className="mo-mono" style={{ fontWeight: 700, color: "#fff" }}>{entryText(entry)}</span>
                <span className="mo-mono" style={{ marginLeft: 14, color: "#f5b76b", fontWeight: asked ? 700 : 400 }}>
                  {entry.quantity} {value ? format(value.value) : "–"}
                </span>
              </div>
              <div className="mo-dim" style={{ fontSize: 11 }}>
                {mission ? readsText(mission, launchNumbers, item.launches) : item.launches.map((launch) => `#${numbers.get(launch) ?? "?"}`).join(", ")}
                {" · "}{spanText(item)}{value && checkpoint === "best" ? ` · best at ${stepText(value.iteration)}` : ""}
              </div>
            </div>
            {entry.file && (
              <button type="button" className="mo-button" aria-label={`Open ${fileShort(entry.file)}`}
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
