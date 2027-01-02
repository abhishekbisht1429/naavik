/** How a run stands, as the overview tells it: in Home's state colours (`stateTone` of `ui/StateBadge`, in neon:
 * `TONE_COLOURS`), each state named as Home groups them (done, running, waiting, stopped, failed). */

import { TONE_COLOURS } from "../../../ui/graphs";
import { stateLabel, stateTone } from "../../../ui/StateBadge";

/** The overview's states of a run (`comparison.overview.run_state`). */
export type RunState = "finished" | "running" | "queued" | "stopped" | "failed";

/** Whether a run goes on, or is to: what is told of it may change by itself. */
export const goesOn = (run: { state?: string | null }): boolean => run.state === "running" || run.state === "queued";

/** In the order they are told: what is going on first, what is done last. */
export const RUN_STATES: readonly RunState[] = ["running", "queued", "stopped", "failed", "finished"];

const NAMES: Record<RunState, string> = { finished: "done", running: "running", queued: "waiting", stopped: "stopped", failed: "failed" };
/** A launch's state each stands for, whose tone it takes. */
const AS: Record<RunState, string> = { finished: "done", running: "running", queued: "queued", stopped: "interrupted", failed: "failed" };

const known = (state: string | null | undefined): state is RunState => !!state && state in NAMES;

/** Its colour; a state not known: grey. */
export function runStateColour(state: string | null | undefined): string {
  return TONE_COLOURS[known(state) ? stateTone(AS[state]) : "gray"];
}

/** Its name, with its launch's own word for it where that says more: `stopped (cancelled)`, `failed (timeout)`. */
export function runStateText(state: string | null | undefined, status?: string | null): string {
  if (!known(state)) return "state not known";
  const name = NAMES[state];
  const own = status ? stateLabel(status) : null;
  return own && own !== name && own !== AS[state] ? `${name} (${own})` : name;
}

/** How many of `runs` are in each state, in `RUN_STATES`' order; states with none left out. */
export function runStateCounts(runs: readonly { state?: string | null }[]): { state: RunState; count: number }[] {
  return RUN_STATES.flatMap((state) => {
    const count = runs.filter((run) => run.state === state).length;
    return count ? [{ state, count }] : [];
  });
}

/** `experiments` by the configuration each ran (its index). */
export function runsOfConfigurations<T extends { configuration: number }>(experiments: readonly T[]): Map<number, T[]> {
  const runs = new Map<number, T[]>();
  for (const experiment of experiments) runs.set(experiment.configuration, [...(runs.get(experiment.configuration) ?? []), experiment]);
  return runs;
}

/** What a configuration with no run yet is, among the states it may be hidden by. */
export const NOT_RUN = "not run";
/** The states shown or hidden: a run's (by its name: done, running, …), or `NOT_RUN`. */
export const SHOWN_STATES: readonly string[] = [...RUN_STATES.map((state) => NAMES[state]), NOT_RUN];

/** Each state's name, colour and how many it counts (runs; configurations with none, for `NOT_RUN`), those with
 * none left out. */
export function shownStateCounts(configurations: number, experiments: readonly { configuration: number; state?: string | null }[]):
  { name: string; colour: string; count: number }[] {
  const runs = runsOfConfigurations(experiments);
  const notRun = Array.from({ length: configurations }, (_, index) => index).filter((index) => !runs.get(index)?.length).length;
  return [...runStateCounts(experiments).map(({ state, count }) => ({ name: NAMES[state], colour: runStateColour(state), count })),
    ...(notRun ? [{ name: NOT_RUN, colour: "#5f6a8c", count: notRun }] : [])];
}

/** Runs counted by state, as said: `1 running, 2 done`; none: "". */
export function runStatesText(runs: readonly { state?: string | null }[]): string {
  return runStateCounts(runs).map(({ state, count }) => `${count} ${NAMES[state]}`).join(", ");
}

/** What is shown of a mission's runs while some states are hidden: hiding a state hides its runs. */
export interface ShownRuns<T> {
  /** A configuration's runs shown (by its index); none of a configuration with no run, or with every run hidden. */
  of: (configuration: number) => readonly T[];
  /** Its runs hidden. */
  hiddenOf: (configuration: number) => readonly T[];
  /** The configurations hidden: those none of whose runs is shown (one with no run: when `NOT_RUN` is hidden). */
  hidden: ReadonlySet<number>;
}

const NO_RUNS: readonly never[] = [];

/** What the states `hidden` (by name) leave shown of `experiments`, the runs of `configurations` configurations:
 * the one place that decides which runs are shown, for everything drawn or said of them. */
export function shownRuns<T extends { configuration: number; state?: string | null }>(configurations: number, experiments: readonly T[],
  hidden: readonly string[]): ShownRuns<T> {
  const isShown = (run: T) => !hidden.includes(known(run.state) ? NAMES[run.state] : "state not known");
  const shown = runsOfConfigurations(hidden.length ? experiments.filter(isShown) : experiments);
  const away = runsOfConfigurations(hidden.length ? experiments.filter((run) => !isShown(run)) : NO_RUNS as readonly T[]);
  return {
    of: (configuration) => shown.get(configuration) ?? NO_RUNS,
    hiddenOf: (configuration) => away.get(configuration) ?? NO_RUNS,
    hidden: new Set(hidden.length ? Array.from({ length: configurations }, (_, index) => index)
      .filter((index) => (shown.has(index) ? false : away.has(index) || hidden.includes(NOT_RUN))) : []),
  };
}

/** A configuration's hidden runs, in words: `3 hidden (1 stopped, 2 failed)`; none hidden: "". */
export function hiddenRunsText(runs: readonly { state?: string | null }[]): string {
  return runs.length ? `${runs.length} hidden (${runStatesText(runs)})` : "";
}

/** The configurations hidden when the states `hidden` are (by name): those none of whose runs is in a state shown
 * (one with no run: when `NOT_RUN` is hidden). */
export function hiddenConfigurations(configurations: number, experiments: readonly { configuration: number; state?: string | null }[],
  hidden: readonly string[]): Set<number> {
  return new Set(shownRuns(configurations, experiments, hidden).hidden);
}
