/** A mission file's jobs and recipes said in words, for its page: how many experiments each makes and
 * what each job's experiments are given. Said of the file alone, nothing compiled. */

import type { Model } from "../../api/models";
import type { Job } from "./draft";

/** How many experiments a recipe makes, as the bridge counts them. */
export type RecipeExperiments = Model<"RecipeExperimentsView">;

/** The experiments of all these recipes, or null when one of them analyses checkpoints: one per checkpoint,
 * which only compiling it knows. */
export function totalExperiments(recipes: RecipeExperiments[]): number | null {
  return recipes.reduce<number | null>((total, { experiments }) => (total === null || experiments === null ? null : total + experiments), 0);
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** What each experiment of `job` is given (`per_experiment`), as "1 GPU, 8 CPUs, 32G memory, up to 2h";
 * null when it says nothing. */
export function resourcesText(job: Job): string | null {
  const given = job.per_experiment;
  if (!given || typeof given !== "object") return null;
  const { gpus, cpus, memory, walltime } = given as Record<string, unknown>;
  const parts = [
    typeof gpus === "number" ? plural(gpus, "GPU") : gpus !== undefined ? `GPUs ${String(gpus)}` : null,
    typeof cpus === "number" ? plural(cpus, "CPU") : cpus !== undefined ? `CPUs ${String(cpus)}` : null,
    memory !== undefined ? `${String(memory)} memory` : null,
    walltime !== undefined ? `up to ${String(walltime)}` : null,
  ].filter((part): part is string => part !== null);
  return parts.length ? parts.join(", ") : null;
}
