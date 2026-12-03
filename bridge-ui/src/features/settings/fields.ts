/** The safe settings as fields: how each is called, written and read. What
 * may be changed is the bridge's answer (`editable`); an entry it adds that
 * is not here is a field of JSON. */

export type FieldKind = "text" | "integer" | "gpus" | "lines" | "json" | { choices: string[] };

export interface Field {
  label: string;
  help?: string;
  kind: FieldKind;
}

const SETUP = { choices: ["compute_node", "login_node"] };
const ALLOCATION = { kind: "lines" as const, help: "one per line: walltime: 01:00:00, cpus: 4, memory: 16G" };

const FIELDS: Record<string, Field> = {
  run_code_from: { label: "Run code from", kind: { choices: ["commit", "working_tree"] } },
  "scheduler.gpus": { label: "GPU pool", kind: "gpus", help: "all, a count (4), or indices in brackets ([0, 1])" },
  "scheduler.when_gpus_busy": { label: "When GPUs are busy", kind: { choices: ["wait", "use_anyway"] } },
  "scheduler.partitions.gpu_jobs": { label: "Partition for GPU jobs", kind: "text" },
  "scheduler.partitions.cpu_jobs": { label: "Partition for CPU jobs", kind: "text" },
  "scheduler.max_array_size": { label: "Largest job array", kind: "integer", help: "the cluster's MaxArraySize" },
  "scheduler.sbatch_options.account": { label: "Slurm account", kind: "text" },
  "scheduler.sbatch_options.qos": { label: "Slurm QOS", kind: "text" },
  "environment_build.on": { label: "Build environments on", kind: SETUP },
  "environment_build.allocation": { label: "Environment build's allocation", ...ALLOCATION },
  "data_preparation.on": { label: "Prepare data on", kind: SETUP },
  "data_preparation.allocation": { label: "Data preparation's allocation", ...ALLOCATION },
  dataset_delivery: { label: "Dataset delivery", kind: "lines",
    help: "one per line: default or a dataset, then download_on_host, copy_from_here or already_on_host" },
  confirm_uploads_over: { label: "Confirm uploads over", kind: "text", help: "a size, such as 20G" },
  working_tree_untracked_limit: { label: "Untracked files limit", kind: "text", help: "a size, such as 50M" },
  "quick_run_defaults.host": { label: "Host", kind: "text", help: "a host of the hosts file" },
  "quick_run_defaults.max_parallel_experiments": { label: "Most experiments at once", kind: "integer" },
  "quick_run_defaults.per_experiment.gpus": { label: "GPUs per experiment", kind: "integer" },
  "quick_run_defaults.per_experiment.cpus": { label: "CPUs per experiment", kind: "integer" },
  "quick_run_defaults.per_experiment.memory": { label: "Memory per experiment", kind: "text", help: "a size, such as 64G" },
  "quick_run_defaults.per_experiment.walltime": { label: "Walltime per experiment", kind: "text", help: "such as 02:00:00" },
};

export function fieldOf(path: string): Field {
  return FIELDS[path] ?? { label: path, kind: "json" };
}

/** A value as its field's text ("" when it is not set). */
export function textOf(kind: FieldKind, value: unknown): string {
  if (value === null || value === undefined) return "";
  if (kind === "lines" && typeof value === "object" && !Array.isArray(value)) {
    return Object.entries(value).map(([key, item]) => `${key}: ${String(item)}`).join("\n");
  }
  if (kind === "gpus" && Array.isArray(value)) return `[${value.join(", ")}]`;
  if (kind === "json") return JSON.stringify(value);
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

const WHOLE = /^\d+$/;

/** The value a field's text means; throws what is wrong with it. The bridge
 * checks the value itself. */
export function valueOf(kind: FieldKind, text: string): unknown {
  const trimmed = text.trim();
  if (kind === "integer") {
    if (!WHOLE.test(trimmed)) throw new Error("a whole number is needed");
    return Number(trimmed);
  }
  if (kind === "gpus") {
    if (WHOLE.test(trimmed)) return Number(trimmed);
    const listed = /^\[(.*)\]$/.exec(trimmed);
    if (!listed) return trimmed;
    const items = listed[1]!.split(",").map((item) => item.trim()).filter((item) => item !== "");
    if (!items.every((item) => WHOLE.test(item))) throw new Error("GPU indices are whole numbers");
    return items.map(Number);
  }
  if (kind === "lines") {
    const pairs = trimmed.split("\n").map((line) => line.trim()).filter((line) => line !== "").map((line): [string, unknown] => {
      const at = line.indexOf(":");
      const [key, value] = [line.slice(0, at).trim(), line.slice(at + 1).trim()];
      if (at < 1 || value === "") throw new Error(`"${line}" is not "name: value"`);
      return [key, WHOLE.test(value) ? Number(value) : value];
    });
    if (new Set(pairs.map(([key]) => key)).size < pairs.length) throw new Error("a name is written twice");
    return Object.fromEntries(pairs);
  }
  if (kind === "json") {
    try {
      return JSON.parse(trimmed);
    } catch {
      throw new Error("this is not JSON");
    }
  }
  return trimmed;
}
