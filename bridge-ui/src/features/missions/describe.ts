/** A mission file's jobs and recipes said in words, for its page: how many experiments each makes and
 * what each job's experiments are given. Read from the file alone, nothing compiled. */

import { type Job, type Recipe, recipeSessionsOf, recipesOf, rowsOf } from "./draft";

/** How many experiments `recipe` makes: each of its session files (one at least) with every combination
 * of its `vary` values. null when it analyses checkpoints (`from_mission`): one per checkpoint, which
 * only compiling it knows. */
export function experimentCount(recipe: Recipe): number | null {
  if (recipe.from_mission !== undefined && recipe.from_mission !== null) return null;
  const combinations = rowsOf(recipe, "vary").reduce((product, row) => {
    const values = row.values;
    return product * (Array.isArray(values) ? values.length : 1);
  }, 1);
  return Math.max(1, recipeSessionsOf(recipe).length) * combinations;
}

/** The experiments of every recipe of `jobs`, or null when one of them analyses checkpoints. */
export function totalExperiments(jobs: Job[]): number | null {
  let total = 0;
  for (const recipe of jobs.flatMap(recipesOf)) {
    const count = experimentCount(recipe);
    if (count === null) return null;
    total += count;
  }
  return total;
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
