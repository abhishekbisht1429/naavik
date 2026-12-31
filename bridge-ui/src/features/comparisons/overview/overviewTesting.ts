/** A small mission overview for tests: two session files (train.yaml, attn.yaml, told apart by `frozen`), each run
 * as written and with lr changed, over two launches; attn.yaml with lr 3e-4 (B1) the best. */

import type { Overview, OverviewExperiment, OverviewValue, Verdict } from "./overview";

const value = (written: unknown, kind = "session", file: string | null = null): OverviewValue => ({
  value: written, present: true, default: false, origin: { kind, file, at: null, as_written: null }, source: null,
});

const spread = (mean: number) => ({ mean, std: 0.002, n: 2 });

export const FIRST = "sweep-20261201T090000Z-000000000001";
export const SECOND = "sweep-20261205T090000Z-000000000002";

function runs(launch: string, configuration: number, name: string, mean: number): OverviewExperiment[] {
  return [1, 2].map((seed, index) => ({
    experiment: `experiment:${launch}/${name}/00${index}`, launch, name: `${name}/00${index}`, configuration, seed,
    // The step each value was read at not said (as by a bridge before it said it): no step axis.
    state: "finished", status: "done", value: mean + (index ? 0.001 : -0.001), last_step: 1950, value_step: null, source: null, started_from: [],
  }));
}

/** What a setting does, as the core says it: over two pairs that differ in it alone (`pairs`, links), each of its
 * values with its configurations and whether it is the one ahead in both, by `gain` at the median. */
const effect = (fact: number | null, pairs: number[], values: [unknown, number[], boolean][], gain: number) => ({
  fact, pairs, winner: values.findIndex(([, , ahead]) => ahead),
  values: values.map(([value, configurations, ahead]) => ({
    value, configurations, of: 2, wins: ahead ? 2 : 0, clear: ahead ? 2 : 0, gain: ahead ? gain : -gain,
  })),
});

export function overviewAnswer(change: Partial<Overview> = {}): Overview {
  const experiments = [
    ...runs(FIRST, 0, "probes/base", 0.7), ...runs(FIRST, 1, "probes/lr", 0.73),
    ...runs(SECOND, 2, "probes/attn", 0.71), ...runs(SECOND, 3, "probes/attn-lr", 0.75),
  ];
  const of = (configuration: number) => experiments.filter((experiment) => experiment.configuration === configuration);
  const configuration = (index: number, start: number, level: number, mean: number, launch: string) => ({
    experiments: of(index).map((experiment) => experiment.experiment), launches: [launch], start, level,
    changes: level > 1 ? [0] : [], parent: level > 1 ? index - 1 : null, score: spread(mean), so_far: null, failed: 0, unread: 0,
    // Their places by score (0.7, 0.73, 0.71, 0.75; higher better), as the core ranks them.
    rank: [4, 2, 3, 1][index]!,
    key: `train-${index}`, along: [], commits: [launch === FIRST ? "c1" : "c2"],
  });
  const link = (a: number, b: number, kind: "setting" | "file", difference: number) => ({
    a, b, settings: kind === "setting" ? [0] : [], file: kind === "file" ? [1] : [], steps: 1, kind,
    verdict: "better", difference, noise: 0.002, step: null, better: difference > 0 ? b : a, margin: 0.0049,
    // The session files' configurations ran in two launches, each at its own commit.
    cautions: kind === "file" ? ["code"] : [],
  });

  return {
    warnings: [],
    file: "campaigns/vit/missions/sweep.yaml", targets: [],
    launches: [
      { launch: FIRST, number: 1, file: null, version_number: 1, created: "2026-12-01T09:00:00Z", commit: "c1", commit_changed: false, mission_file_version: "v1", state: "done",
        experiment_states: { done: 4 }, host: "cluster", here: true, experiments: of(0).concat(of(1)).map((e) => e.experiment), varied: [0], problems: [],
        best_so_far: { configuration: 1, value: 0.73, gain: null } },
      { launch: SECOND, number: 2, file: null, version_number: 2, created: "2026-12-05T09:00:00Z", commit: "c2", commit_changed: true, mission_file_version: "v2", state: "done",
        experiment_states: { done: 4 }, host: "cluster", here: true, experiments: of(2).concat(of(3)).map((e) => e.experiment), varied: [0], problems: [],
        best_so_far: { configuration: 3, value: 0.75, gain: 0.02 } },
    ],
    experiments,
    facts: [
      { component: "optimizer", path: ["optimizer", "kwargs", "lr"], address: "optimizer: optimizer.kwargs.lr", common: true,
        values: [value(0.001), value(0.0003, "vary"), value(0.001), value(0.0003, "vary")], source: false },
      { component: "fine_tuned_model", path: ["frozen"], address: "fine_tuned_model: frozen", common: false,
        values: [value([]), value([]), value(["head.*"]), value(["head.*"])], source: false },
    ],
    shared: [{ component: null, path: ["session_config", "max_iterations"], address: "session_config.max_iterations", value: 10,
      present: true, default: false, origin: null, source: false }],
    within: [], components: [],
    starts: [
      { session_file: "configs/train.yaml", commit: "c1", version: 1, configuration: 0, written: [value(0.001), value([])],
        source_file: null, source_version: null },
      { session_file: "configs/attn.yaml", commit: "c2", version: 1, configuration: 2, written: [value(0.001), value(["head.*"])],
        source_file: null, source_version: null },
    ],
    configurations: [
      configuration(0, 0, 1, 0.7, FIRST), configuration(1, 0, 2, 0.73, FIRST),
      configuration(2, 1, 1, 0.71, SECOND), configuration(3, 1, 2, 0.75, SECOND),
    ],
    links: [link(0, 1, "setting", 0.03), link(0, 2, "file", 0.01), link(1, 3, "file", 0.02), link(2, 3, "setting", 0.04)],
    tags: ["val/acc", "train/loss"],
    lower_is_better: ["train/loss"],
    outcome: { tag: "val/acc", reading: "mean_last_n", higher_is_better: true, last_n: 5 },
    best: 3,
    path: [2, 3],
    path_links: [3],
    path_improves: true,
    path_scored: true,
    path_note: null,
    rivals: [],
    seed_spread: { std: 0.002, freedom: 4 },
    effects: [
      effect(null, [1, 2], [[0, [0, 1], false], [1, [2, 3], true]], 0.015),
      effect(0, [0, 3], [[0.0003, [1, 3], true], [0.001, [0, 2], false]], 0.035),
    ],
    defaults_filled: true,
    problems: [],
    analyses: [],
    analysis_entries: [],
    analysed: [],
    analysis: null,
    training_scores: [spread(0.7), spread(0.73), spread(0.71), spread(0.75)],
    training_ranks: [4, 2, 3, 1],
    kind: "training",
    quantities: [],
    trained: [], training_read: null,
    outcome_field: null,
    outcome_part: null,
    ...change,
  };
}

/** The verdict from B1 to A0 (not linked), as the bridge gives it. */
export const VERDICT: Verdict = { verdict: "better", difference: -0.05, noise: 0.002, step: 1950, better: 3, margin: 0.0049, cautions: [] };

export const PROBE_1 = "probe-20261210T090000Z-000000000003";
export const PROBE_2 = "probe-20261212T090000Z-000000000004";

/** The overview with its checkpoints analysed by `campaigns/vit/missions/probes.yaml` (#1 read FIRST, #2 SECOND):
 * `probe/acc` at depth 1 (every configuration but A0) and depth 2 (B1 alone); A1 best by the probe, B1 by the runs. */
export function analysedAnswer(change: Partial<Overview> = {}): Overview {
  const along = (configuration: number, entry: number, values: number[], rank: number) => ({
    configuration, entry, analyses: [`experiment:${PROBE_1}/eval/probe/00${configuration}`], launches: [configuration < 2 ? PROBE_1 : PROBE_2],
    points: values.map((mean, index) => ({ iteration: (index + 1) * 10000, value: { mean, std: null, n: 2 } })),
    // At its latest checkpoint.
    score: { mean: values[values.length - 1]!, std: null, n: 1 }, rank, iteration: values.length * 10000,
  });
  const entry = (settings: Record<string, unknown>, configurations: number) => ({
    file: "campaigns/vit/missions/probes.yaml", quantity: "probe/acc", kind: "scalar", entries: [], role: "sample",
    fields: ["mean", "sum", "min", "max", "last"], combine: "mean", settings, configurations, higher_is_better: true, named: settings, version: null,
  });
  return overviewAnswer({
    analyses: [{ file: "campaigns/vit/missions/probes.yaml", launches: [PROBE_1, PROBE_2], here: [PROBE_1, PROBE_2],
      reads: { [PROBE_1]: [FIRST], [PROBE_2]: [SECOND] }, quantity: "probe/acc", problems: [], versions: [], files: [PROBE_SESSION_FILE], numbers: [1, 2] }],
    analysis_entries: [entry({ "probe.depth": 1 }, 3), entry({ "probe.depth": 2 }, 1)],
    analysed: [along(1, 0, [0.5, 0.66], 1), along(2, 0, [0.52, 0.6], 3), along(3, 0, [0.55, 0.62], 2), along(3, 1, [0.4, 0.45], 1)],
    ...change,
  });
}

export const PROBES_FILE = "campaigns/vit/missions/probes.yaml";
/** The analysis session file the probes ran. */
export const PROBE_SESSION_FILE = "configs/probe.yaml";

/** An analysis mission's overview (`probes.yaml`, #1 PROBE_1 read FIRST, #2 PROBE_2 read SECOND): its configurations
 * on the training's, `source lr` and its own `depth`; A0 as written (0.60), A1 lr 3e-4 (0.64), A2 depth 12 (0.66),
 * A3 both (0.70, the best); each analysed at checkpoints 10k and 20k of two training runs. */
export function analysisMissionAnswer(change: Partial<Overview> = {}): Overview {
  const plan = [
    { configuration: 0, launch: PROBE_1, trained: FIRST, run: "probes/base", mean: 0.6 },
    { configuration: 1, launch: PROBE_1, trained: FIRST, run: "probes/lr", mean: 0.64 },
    { configuration: 2, launch: PROBE_2, trained: SECOND, run: "probes/base", mean: 0.66 },
    { configuration: 3, launch: PROBE_2, trained: SECOND, run: "probes/lr", mean: 0.7 },
  ];
  let number = 0;
  const experiments: OverviewExperiment[] = plan.flatMap((item) => [0, 1].flatMap((seed) => [10000, 20000].map((iteration) => {
    const name = `eval/probe/${String(number++).padStart(3, "0")}`;
    const run = `${item.run}/00${seed}`;
    return {
      experiment: `experiment:${item.launch}/${name}`, launch: item.launch, name, configuration: item.configuration, seed: 0,
      state: "finished", status: "done", value: item.mean - (iteration === 10000 ? 0.05 : 0) + seed * 0.002, last_step: iteration,
      value_step: iteration,
      source: { experiment: `experiment:${item.trained}/${run}`, launch: item.trained, name: run, iteration }, started_from: [],
    };
  })));
  const of = (configuration: number) => experiments.filter((experiment) => experiment.configuration === configuration);
  const configuration = (index: number, level: number, changes: number[], parent: number | null, mean: number) => ({
    experiments: of(index).map((experiment) => experiment.experiment), launches: [plan[index]!.launch], start: 0, level, changes, parent,
    score: { mean, std: 0.001, n: 2 }, so_far: null, failed: 0, unread: 0,
    // Their places by score (0.6, 0.64, 0.66, 0.7; higher better), as the core ranks them.
    rank: [4, 3, 2, 1][index]!,
    key: `probe-${index}`, commits: ["c3"],
    // Each checkpoint over its two training runs.
    along: [10000, 20000].map((iteration) => ({ iteration, value: { mean: mean + 0.001 - (iteration === 10000 ? 0.05 : 0), std: 0.0014, n: 2 } })),
  });
  return overviewAnswer({
    file: PROBES_FILE, kind: "analysis",
    launches: [
      { launch: PROBE_1, number: 1, file: null, version_number: 1, created: "2026-12-10T09:00:00Z", commit: "c3", commit_changed: false, mission_file_version: "v1", state: "done",
        experiment_states: { done: 8 }, host: "cluster", here: true, experiments: of(0).concat(of(1)).map((e) => e.experiment), varied: [0], problems: [],
        best_so_far: { configuration: 1, value: 0.64, gain: null } },
      { launch: PROBE_2, number: 2, file: null, version_number: 1, created: "2026-12-12T09:00:00Z", commit: "c3", commit_changed: false, mission_file_version: "v1", state: "done",
        experiment_states: { done: 8 }, host: "cluster", here: true, experiments: of(2).concat(of(3)).map((e) => e.experiment), varied: [0, 1], problems: [],
        best_so_far: { configuration: 3, value: 0.7, gain: 0.06 } },
    ],
    experiments,
    facts: [
      { component: "optimizer", path: ["optimizer", "kwargs", "lr"], address: "optimizer: optimizer.kwargs.lr", common: true, source: true,
        values: [value(0.001), value(0.0003, "vary"), value(0.001), value(0.0003, "vary")] },
      { component: null, path: ["probe", "depth"], address: "probe.depth", common: true, source: false,
        values: [value(6), value(6), value(12, "vary"), value(12, "vary")] },
    ],
    starts: [{ session_file: "configs/probe.yaml", commit: "c3", version: 1, configuration: 0, written: [value(0.001), value(6)],
      source_file: "configs/train.yaml", source_version: 1 }],
    configurations: [configuration(0, 1, [], null, 0.6), configuration(1, 2, [0], 0, 0.64), configuration(2, 2, [1], 0, 0.66),
      configuration(3, 3, [0, 1], 1, 0.7)],
    links: [
      { a: 0, b: 1, settings: [0], file: [], steps: 1, kind: "setting", verdict: "better", difference: 0.04, noise: 0.002, step: null, better: 1, margin: 0.0049, cautions: [] },
      { a: 0, b: 2, settings: [1], file: [], steps: 1, kind: "setting", verdict: "better", difference: 0.06, noise: 0.002, step: null, better: 2, margin: 0.0049, cautions: [] },
      { a: 1, b: 3, settings: [1], file: [], steps: 1, kind: "setting", verdict: "better", difference: 0.06, noise: 0.002, step: null, better: 3, margin: 0.0049, cautions: [] },
      { a: 2, b: 3, settings: [0], file: [], steps: 1, kind: "setting", verdict: "better", difference: 0.04, noise: 0.002, step: null, better: 3, margin: 0.0049, cautions: [] },
    ],
    effects: [
      effect(0, [0, 3], [[0.0003, [1, 3], true], [0.001, [0, 2], false]], 0.04),
      effect(1, [1, 2], [[6, [0, 1], false], [12, [2, 3], true]], 0.06),
    ],
    tags: ["probe/acc", "probe/loss"],
    lower_is_better: ["probe/loss"],
    quantities: [
      { name: "probe/acc", kind: "scalar", entries: [], role: "sample", fields: ["mean", "sum", "min", "max", "last"], combine: "mean" },
      { name: "probe/loss", kind: "scalar", entries: [], role: "progress", fields: ["mean", "sum", "min", "max", "last"], combine: "last" },
    ],
    outcome: { tag: "probe/acc", reading: "last", higher_is_better: true, last_n: 5 },
    outcome_field: "mean", outcome_part: null,
    best: 3, path: [0, 1, 3], path_links: [0, 2],
    trained: [{ launch: FIRST, file: "campaigns/vit/missions/sweep.yaml", number: 1 }, { launch: SECOND, file: "campaigns/vit/missions/sweep.yaml", number: 2 }],
    training_scores: [null, null, null, null], training_read: [4, 6],
    ...change,
  });
}

/** Runs told apart by lr, a flag and a checkpoint: the older ones (`flag` undefined) ran before the flag was added. */
export function withAFlagAdded() {
  const base = overviewAnswer();
  const rows: [number, boolean | undefined, string][] = [[1e-4, undefined, "a.pt"], [1e-4, undefined, "b.pt"], [1e-3, true, "a.pt"], [1e-3, false, "b.pt"]];
  const fact = (name: string, at: number) => ({ ...base.facts[0]!, component: "model", path: [name], address: `model: ${name}`,
    values: rows.map((row) => ({ ...base.facts[0]!.values[0]!, present: row[at] !== undefined, value: row[at] ?? null })) });
  return overviewAnswer({
    facts: [fact("lr", 0), fact("flag", 1), fact("checkpoint", 2)],
    starts: [base.starts[0]!],
    configurations: base.configurations.map((configuration) => ({ ...configuration, start: 0, changes: [] })),
  });
}
