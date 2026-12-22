/** A small mission overview for tests: two session files (train.yaml, attn.yaml, told apart by `frozen`), each run
 * as written and with lr changed, over two launches; attn.yaml with lr 3e-4 (B1) the best. */

import type { Overview, OverviewExperiment, OverviewValue } from "./overview";

const value = (written: unknown, kind = "session", file: string | null = null): OverviewValue => ({
  value: written, present: true, default: false, origin: { kind, file, at: null, as_written: null },
});

const spread = (mean: number) => ({ mean, std: 0.002, n: 2 });

export const FIRST = "sweep-20261201T090000Z-000000000001";
export const SECOND = "sweep-20261205T090000Z-000000000002";

function runs(launch: string, configuration: number, name: string, mean: number): OverviewExperiment[] {
  return [1, 2].map((seed, index) => ({
    experiment: `experiment:${launch}/${name}/00${index}`, launch, name: `${name}/00${index}`, configuration, seed,
    state: "finished", value: mean + (index ? 0.001 : -0.001), last_step: 1950,
  }));
}

export function overviewAnswer(change: Partial<Overview> = {}): Overview {
  const experiments = [
    ...runs(FIRST, 0, "probes/base", 0.7), ...runs(FIRST, 1, "probes/lr", 0.73),
    ...runs(SECOND, 2, "probes/attn", 0.71), ...runs(SECOND, 3, "probes/attn-lr", 0.75),
  ];
  const of = (configuration: number) => experiments.filter((experiment) => experiment.configuration === configuration);
  const configuration = (index: number, start: number, level: number, mean: number, launch: string) => ({
    experiments: of(index).map((experiment) => experiment.experiment), launches: [launch], start, level,
    changes: level > 1 ? [0] : [], parent: level > 1 ? index - 1 : null, score: spread(mean), so_far: null, failed: 0, unread: 0,
  });
  const link = (a: number, b: number, kind: "setting" | "file", difference: number) => ({
    a, b, settings: kind === "setting" ? [0] : [], file: kind === "file" ? [1] : [], steps: 1, kind,
    verdict: "better", difference, noise: 0.002, step: null, better: difference > 0 ? b : a,
  });
  return {
    warnings: [],
    file: "campaigns/vit/missions/sweep.yaml",
    launches: [
      { launch: FIRST, created: "2026-12-01T09:00:00Z", commit: "c1", commit_changed: false, mission_file_version: "v1", state: "done",
        experiment_states: { done: 4 }, host: "cluster", here: true, experiments: of(0).concat(of(1)).map((e) => e.experiment), varied: [0], problems: [] },
      { launch: SECOND, created: "2026-12-05T09:00:00Z", commit: "c2", commit_changed: true, mission_file_version: "v2", state: "done",
        experiment_states: { done: 4 }, host: "cluster", here: true, experiments: of(2).concat(of(3)).map((e) => e.experiment), varied: [0], problems: [] },
    ],
    experiments,
    facts: [
      { component: "optimizer", path: ["optimizer", "kwargs", "lr"], address: "optimizer: optimizer.kwargs.lr", common: true,
        values: [value(0.001), value(0.0003, "vary"), value(0.001), value(0.0003, "vary")] },
      { component: "fine_tuned_model", path: ["frozen"], address: "fine_tuned_model: frozen", common: false,
        values: [value([]), value([]), value(["head.*"]), value(["head.*"])] },
    ],
    shared: [{ component: null, path: ["session_config", "max_iterations"], address: "session_config.max_iterations", value: 10,
      present: true, default: false, origin: null }],
    starts: [
      { session_file: "configs/train.yaml", commit: "c1", version: 1, configuration: 0, written: [value(0.001), value([])] },
      { session_file: "configs/attn.yaml", commit: "c2", version: 1, configuration: 2, written: [value(0.001), value(["head.*"])] },
    ],
    configurations: [
      configuration(0, 0, 1, 0.7, FIRST), configuration(1, 0, 2, 0.73, FIRST),
      configuration(2, 1, 1, 0.71, SECOND), configuration(3, 1, 2, 0.75, SECOND),
    ],
    links: [link(0, 1, "setting", 0.03), link(0, 2, "file", 0.01), link(1, 3, "file", 0.02), link(2, 3, "setting", 0.04)],
    tags: ["val/acc", "train/loss"],
    outcome: { tag: "val/acc", reading: "mean_last_n", higher_is_better: true, last_n: 5 },
    best: 3,
    path: [2, 3],
    path_links: [3],
    path_improves: true,
    path_note: null,
    defaults_filled: true,
    problems: [],
    analyses: [],
    analysis_entries: [],
    analysed: [],
    analysis: null,
    training_scores: [spread(0.7), spread(0.73), spread(0.71), spread(0.75)],
    ...change,
  };
}

export const PROBE_1 = "probe-20261210T090000Z-000000000003";
export const PROBE_2 = "probe-20261212T090000Z-000000000004";

/** The overview with its checkpoints analysed by `campaigns/vit/missions/probes.yaml` (#1 read FIRST, #2 SECOND):
 * `probe/acc` at depth 1 (every configuration but A0) and depth 2 (B1 alone); A1 best by the probe, B1 by the runs. */
export function analysedAnswer(change: Partial<Overview> = {}): Overview {
  const along = (configuration: number, entry: number, values: number[]) => ({
    configuration, entry, analyses: [`experiment:${PROBE_1}/eval/probe/00${configuration}`], launches: [configuration < 2 ? PROBE_1 : PROBE_2],
    points: values.map((mean, index) => ({ iteration: (index + 1) * 10000, value: { mean, std: null, n: 2 } })),
  });
  const entry = (settings: Record<string, unknown>, configurations: number) => ({
    file: "campaigns/vit/missions/probes.yaml", quantity: "probe/acc", kind: "scalar", entries: [], role: "sample",
    fields: ["mean", "min", "max"], settings, configurations,
  });
  return overviewAnswer({
    analyses: [{ file: "campaigns/vit/missions/probes.yaml", launches: [PROBE_1, PROBE_2], here: [PROBE_1, PROBE_2],
      reads: { [PROBE_1]: [FIRST], [PROBE_2]: [SECOND] }, quantity: "probe/acc", problems: [] }],
    analysis_entries: [entry({ "probe.depth": 1 }, 3), entry({ "probe.depth": 2 }, 1)],
    analysed: [along(1, 0, [0.5, 0.66]), along(2, 0, [0.52, 0.6]), along(3, 0, [0.55, 0.62]), along(3, 1, [0.4, 0.45])],
    ...change,
  });
}
