/** The safe settings as fields: how each is called, written and read. What
 * may be changed is the bridge's answer (`editable`); an entry it adds that
 * is not here is a field of JSON. */

export type FieldKind = "text" | "integer" | "gpus" | "lines" | "place" | "code" | "json" | { choices: string[] };

export interface Field {
  label: string;
  help?: string;
  kind: FieldKind;
}

const PLACE = { kind: "place" as const, help: "login_node, or a compute node's allocation, one per line: walltime: 01:00:00, cpus: 4, memory: 16G" };

const FIELDS: Record<string, Field> = {
  "scheduler.builtin.gpus": { label: "GPU pool", kind: "gpus", help: "all, a count (4), or indices in brackets ([0, 1])" },
  "scheduler.builtin.when_gpus_busy": { label: "When GPUs are busy", kind: { choices: ["wait", "use_anyway"] } },
  "scheduler.slurm.partitions.gpu_jobs": { label: "Partition for GPU jobs", kind: "text" },
  "scheduler.slurm.partitions.cpu_jobs": { label: "Partition for CPU jobs", kind: "text" },
  "scheduler.slurm.max_array_size": { label: "Largest job array", kind: "integer", help: "the cluster's MaxArraySize" },
  "scheduler.slurm.sbatch_options.account": { label: "Slurm account", kind: "text" },
  "scheduler.slurm.sbatch_options.qos": { label: "Slurm QOS", kind: "text" },
  "python_environment.venv.build_on": { label: "Build environments on", ...PLACE },
  "python_environment.conda.build_on": { label: "Build environments on", ...PLACE },
  data_preparation_runs_on: { label: "Prepare data on", ...PLACE },
  dataset_delivery: { label: "Dataset delivery", kind: "lines",
    help: "one per line: default or a dataset, then download_on_host, copy_from_here or already_on_host" },
  confirm_uploads_over: { label: "Confirm uploads over", kind: "text", help: "Ask for approval when pending data uploads exceed this total, such as 20G." },
  code_to_run: { label: "Code to run", kind: "code", help: "commit, or working_tree (a snapshot of it); options in JSON, such as {\"working_tree\": {\"untracked_limit\": \"50M\"}}" },
};

export function fieldOf(path: string): Field {
  return FIELDS[path] ?? { label: path, kind: "json" };
}

/** A value as its field's text ("" when it is not set). */
export function textOf(kind: FieldKind, value: unknown): string {
  if (value === null || value === undefined) return "";
  if (kind === "place" && typeof value === "object" && "compute_node" in value) {
    return textOf("lines", value.compute_node ?? {}) || "compute_node";
  }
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
  if (kind === "place") {
    if (trimmed === "login_node") return trimmed;
    return { compute_node: trimmed === "compute_node" ? {} : valueOf("lines", trimmed) };
  }
  if (kind === "code") {
    if (trimmed === "commit" || trimmed === "working_tree") return { [trimmed]: {} };
    return valueOf("json", trimmed);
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
