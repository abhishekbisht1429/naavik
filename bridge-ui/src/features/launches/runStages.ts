/** Where a run is among its stages, for a run drawn by stage and not by iteration (an analysis: one pass, so its
 * iterations are no axis). A run's plan is the core's (`session.plan`: the components of its setup, of an iteration
 * and of its teardown, in order, and how many iterations it runs); what it runs now is its progress's `phase` and
 * `component`. The strip has three parts: setup, the iterations, wrap-up. One iteration: each of its hooks and steps
 * is a milestone, evenly spaced (no duration is known ahead). Several (a pass over a data manager's batches): the
 * iterations are one part, filled by iteration, and the iteration's own chain is said beside it. */

import type { RunState } from "./runProgress";

/** The stages a run goes through (`session.plan`, the core's `session_plan`). */
export interface RunPlan {
  /** How many iterations it runs (null: not said). */
  iterations: number | null;
  /** The epochs of its data those are (null: not counted in epochs, no data manager's pass). */
  epochs: number | null;
  setup: string[];
  pre_iteration: string[];
  steps: string[];
  post_iteration: string[];
  teardown: string[];
}

/** What a run runs now, as its progress says it (phase "": not said). */
export interface StageNow {
  phase: string;
  component: string;
  /** The iteration it is at (null: not said). */
  iteration: number | null;
}

export type MilestoneKind = "setup" | "hook" | "step" | "pass" | "wrap-up";

/** A part of the strip: from `from` to `to` (fractions of it), named at its start. */
export interface Milestone {
  kind: MilestoneKind;
  label: string;
  from: number;
  to: number;
  /** The components whose work it is, in order (a step or hook: itself). */
  members: string[];
}

/** A run's strip: its parts in order; `chain`: what one iteration runs, in order (hooks before the steps, the
 * steps, hooks after them); `pass`: its iterations are one part (it runs several). */
export interface RunStrip {
  milestones: Milestone[];
  chain: string[];
  pass: boolean;
  iterations: number;
  /** What an iteration of it is called: a batch of its data manager's pass, else an iteration. */
  unit: "batch" | "iteration";
}

/** The share of the strip its setup and its wrap-up each take when its iterations are one part. */
const PASS_EDGE = 0.1;

const SETUP_PHASES = new Set(["setup", "pre_session"]);
const ITERATION_PHASES = new Set(["pre_iteration", "step", "post_iteration"]);
const WRAP_UP_PHASES = new Set(["post_session", "teardown"]);

/** The strip of `plan`. */
export function runStrip(plan: RunPlan): RunStrip {
  const chain = [...plan.pre_iteration, ...plan.steps, ...plan.post_iteration];
  const iterations = Math.max(1, plan.iterations ?? 1);
  const unit = plan.epochs != null ? "batch" : "iteration";
  if (iterations > 1) {
    return {
      chain, pass: true, iterations, unit,
      milestones: [
        { kind: "setup", label: "setup", from: 0, to: PASS_EDGE, members: plan.setup },
        { kind: "pass", label: unit === "batch" ? "pass over the data" : "iterations", from: PASS_EDGE, to: 1 - PASS_EDGE, members: chain },
        { kind: "wrap-up", label: "wrap-up", from: 1 - PASS_EDGE, to: 1, members: plan.teardown },
      ],
    };
  }
  const before = plan.pre_iteration.length;
  const parts: Omit<Milestone, "from" | "to">[] = [
    { kind: "setup", label: "setup", members: plan.setup },
    // A hook on both sides of the steps is two milestones of its name: before them, after them.
    ...chain.map((name, index): Omit<Milestone, "from" | "to"> => ({
      kind: index >= before && index < before + plan.steps.length ? "step" : "hook", label: name, members: [name],
    })),
    { kind: "wrap-up", label: "wrap-up", members: plan.teardown },
  ];
  return {
    chain, pass: false, iterations, unit,
    milestones: parts.map((part, index) => ({ ...part, from: index / parts.length, to: (index + 1) / parts.length })),
  };
}

/** Where a run stands on its strip. */
export interface StagePlace {
  /** How far along the strip (0 to 1). */
  position: number;
  /** The milestone it is in (its index; null: none, it has not started). */
  milestone: number | null;
  /** Its place in the iteration's chain (its index; null: not in an iteration, or not said). */
  chainAt: number | null;
  /** What it runs, in words ("setup: trained_model", "batch 57 of 157 · forward"). */
  said: string;
}

/** How far through `members` the one named is: its middle, as a share; the middle of them all when it is not one. */
function within(members: string[], component: string): number {
  const at = members.indexOf(component);
  return at < 0 || members.length === 0 ? 0.5 : (at + 0.5) / members.length;
}

/** The index in the iteration's chain of `component` run in `phase` (null: not one of it). A hook is looked for
 * on its side of the steps. */
function chainIndex(plan: RunPlan, phase: string, component: string): number | null {
  const before = plan.pre_iteration.length;
  const steps = plan.steps.length;
  if (phase === "pre_iteration") {
    const at = plan.pre_iteration.indexOf(component);
    return at < 0 ? null : at;
  }
  if (phase === "step") {
    const at = plan.steps.indexOf(component);
    return at < 0 ? null : before + at;
  }
  const at = plan.post_iteration.indexOf(component);
  return at < 0 ? null : before + steps + at;
}

/** Where a run of `plan` stands, running what `now` says; `done`: it ran to its end. A stage that is none of the
 * plan's (a component's own heartbeat, a run from before stages were said) is placed by its iteration alone. */
export function stagePlace(plan: RunPlan, now: StageNow | null, done = false): StagePlace {
  const strip = runStrip(plan);
  const last = strip.milestones.length - 1;
  if (done) return { position: 1, milestone: last, chainAt: null, said: "done" };
  if (!now) return { position: 0, milestone: null, chainAt: null, said: "not started" };
  const setup = strip.milestones[0]!;
  const wrapUp = strip.milestones[last]!;
  const iteration = Math.max(0, now.iteration ?? 0);
  if (SETUP_PHASES.has(now.phase) || (!ITERATION_PHASES.has(now.phase) && !WRAP_UP_PHASES.has(now.phase) && iteration === 0)) {
    const named = SETUP_PHASES.has(now.phase) && now.component;
    return {
      position: setup.from + (setup.to - setup.from) * (named ? within(plan.setup, now.component) : 0.5),
      milestone: 0, chainAt: null, said: named ? `setup: ${now.component}` : "setup",
    };
  }
  if (WRAP_UP_PHASES.has(now.phase)) {
    return {
      position: wrapUp.from + (wrapUp.to - wrapUp.from) * within(plan.teardown, now.component),
      milestone: last, chainAt: null, said: now.component ? `wrap-up: ${now.component}` : "wrap-up",
    };
  }
  // In an iteration: its place in the chain where the stage says it, else the iteration alone.
  const chainAt = ITERATION_PHASES.has(now.phase) ? chainIndex(plan, now.phase, now.component) : null;
  const inChain = strip.chain.length === 0 || chainAt === null ? 0.5 : (chainAt + 0.5) / strip.chain.length;
  const running = ITERATION_PHASES.has(now.phase) && now.component ? now.component : null;
  if (strip.pass) {
    const pass = strip.milestones[1]!;
    const at = Math.min(strip.iterations, Math.max(1, iteration));
    return {
      position: pass.from + (pass.to - pass.from) * Math.min(1, (at - 1 + inChain) / strip.iterations),
      milestone: 1, chainAt,
      said: `${strip.unit} ${at} of ${strip.iterations}${running ? ` · ${running}` : ""}`,
    };
  }
  // One iteration: the milestone of what it runs (after the setup's), else the middle of the iteration.
  if (chainAt !== null) {
    const milestone = strip.milestones[1 + chainAt]!;
    return { position: (milestone.from + milestone.to) / 2, milestone: 1 + chainAt, chainAt, said: now.component };
  }
  return { position: (setup.to + wrapUp.from) / 2, milestone: null, chainAt: null, said: running ?? "its iteration" };
}

/** Whether two plans are the same strip (runs of one session file: one axis for all of them). */
export function samePlan(a: RunPlan, b: RunPlan): boolean {
  const lists = (plan: RunPlan) => [plan.setup, plan.pre_iteration, plan.steps, plan.post_iteration, plan.teardown];
  return (Math.max(1, a.iterations ?? 1) > 1) === (Math.max(1, b.iterations ?? 1) > 1) && (a.epochs != null) === (b.epochs != null)
    && lists(a).every((list, index) => list.join("\u0000") === lists(b)[index]!.join("\u0000"));
}

const names = (raw: unknown): string[] => (Array.isArray(raw) ? raw.filter((each): each is string => typeof each === "string") : []);
const count = (raw: unknown): number | null => (typeof raw === "number" && Number.isFinite(raw) ? raw : null);

/** A plan as the bridge sends it (`session.plan`'s data, `launch.run_progress`'s `plan`); null: none. */
export function planOf(raw: unknown): RunPlan | null {
  if (raw === null || typeof raw !== "object") return null;
  const said = raw as Record<string, unknown>;
  return {
    iterations: count(said.iterations), epochs: count(said.epochs), setup: names(said.setup), pre_iteration: names(said.pre_iteration),
    steps: names(said.steps), post_iteration: names(said.post_iteration), teardown: names(said.teardown),
  };
}

/** What a run's row says of where it stands: its state, and where it is or where it stopped (`place`; null: it
 * said nothing of where it is). */
export function stageSaid(state: RunState, place: StagePlace | null): string {
  switch (state) {
    case "queued": return "queued";
    case "completed": return "done";
    case "running": return place ? place.said : "starting";
    case "stopping": return place ? `stopping · ${place.said}` : "stopping";
    case "failed": return place ? `failed in ${place.said}` : "failed";
    case "cancelled": return place ? `cancelled in ${place.said}` : "cancelled";
  }
}

/** Where a run without a plan stands (one from before runs said their stages): by its iteration of its total. */
export function placeWithoutPlan(iteration: number | null, total: number | null, done: boolean): StagePlace {
  if (done) return { position: 1, milestone: 0, chainAt: null, said: "done" };
  if (iteration === null) return { position: 0, milestone: null, chainAt: null, said: "not started" };
  if (iteration === 0) return { position: 0, milestone: 0, chainAt: null, said: "setup" };
  return {
    position: total ? Math.min(1, iteration / total) : 0, milestone: 0, chainAt: null,
    said: `iteration ${iteration}${total ? ` of ${total}` : ""}`,
  };
}
