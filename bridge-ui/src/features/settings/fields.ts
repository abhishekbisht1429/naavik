/** The safe settings as fields: how each is called, written and read. What
 * may be changed is the bridge's answer (`editable`); an entry it adds that
 * is not here is a field of JSON. */

export type FieldKind = "text" | "integer" | "gpus" | "lines" | "place" | "delivery" | "size" | "code" | "json" | { choices: string[] };

export interface Field {
  label: string;
  help?: string;
  kind: FieldKind;
}

export const DELIVERY_MODES = [
  { value: "download_on_host", label: "Download on host" },
  { value: "copy_from_here", label: "Copy from here" },
  { value: "already_on_host", label: "Already on host" },
];

export interface DeliveryDraft {
  default: string | null;
  datasets: { name: string; mode: string }[];
}

export function mappingOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function deliveryDraftOf(text: string): DeliveryDraft | null {
  if (!text) return { default: null, datasets: [] };
  try {
    const value = mappingOf(JSON.parse(text));
    if (!value || (value.default !== null && typeof value.default !== "string") || !Array.isArray(value.datasets)) return null;
    const datasets = value.datasets.map(mappingOf);
    if (!datasets.every((row) => row && typeof row.name === "string" && typeof row.mode === "string")) return null;
    return value as unknown as DeliveryDraft;
  } catch {
    return null;
  }
}

const FIELDS: Record<string, Field> = {
  "scheduler.builtin.gpus": { label: "GPU pool", kind: "gpus", help: "all, a count (4), or indices in brackets ([0, 1])" },
  "scheduler.builtin.when_gpus_busy": { label: "When GPUs are busy", kind: { choices: ["wait", "use_anyway"] } },
  "scheduler.slurm.partitions.gpu_jobs": { label: "Partition for GPU jobs", kind: "text" },
  "scheduler.slurm.partitions.cpu_jobs": { label: "Partition for CPU jobs", kind: "text" },
  "scheduler.slurm.max_array_size": { label: "Largest job array", kind: "integer", help: "the cluster's MaxArraySize" },
  "scheduler.slurm.sbatch_options.account": { label: "Slurm account", kind: "text" },
  "scheduler.slurm.sbatch_options.qos": { label: "Slurm QOS", kind: "text" },
  "python_environment.venv.build_on": { label: "Build environments on", kind: "place" },
  "python_environment.conda.build_on": { label: "Build environments on", kind: "place" },
  data_preparation_runs_on: { label: "Prepare data on", kind: "place" },
  dataset_delivery: { label: "Dataset delivery", kind: "delivery" },
  checkpoint_copies_directory: {
    label: "Checkpoint copies folder", kind: "text",
    help: "Where this host keeps checkpoints copied from other machines for analyses (an absolute path). Unset: the checkpoint-copies folder in its missions directory.",
  },
  confirm_uploads_over: { label: "Confirm uploads over", kind: "size", help: "Ask for approval when pending data uploads exceed this total." },
  upload_streams: { label: "Upload streams", kind: "integer", help: "How many rsyncs at once a data upload runs, each over its own SSH connection (1: one at a time)." },
  code_to_run: { label: "Code to run", kind: "code", help: "commit, or working_tree (a snapshot of it); options in JSON, such as {\"working_tree\": {\"untracked_limit\": \"50M\"}}" },
};

export function fieldOf(path: string): Field {
  return FIELDS[path] ?? { label: path, kind: "json" };
}

/** A value as its field's text ("" when it is not set). */
export function textOf(kind: FieldKind, value: unknown): string {
  if (value === null || value === undefined) return "";
  if (kind === "delivery") {
    const mapping = mappingOf(value);
    if (mapping) {
      const { default: fallback, ...onlyNamed } = mapping;
      return JSON.stringify({
        default: fallback === undefined ? null : String(fallback),
        datasets: Object.entries(onlyNamed).map(([name, mode]) => ({ name, mode: String(mode) })),
      });
    }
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
    if (trimmed === "compute_node") return { compute_node: {} };
    const mapping = mappingOf(valueOf("json", trimmed));
    if (!mapping || Object.keys(mapping).length !== 1 ||
        !(mapping.compute_node === null || mappingOf(mapping.compute_node))) {
      throw new Error("choose a login node or a compute node allocation");
    }
    return mapping;
  }
  if (kind === "delivery") {
    const draft = deliveryDraftOf(trimmed);
    if (!draft) throw new Error("the dataset delivery policy is invalid");
    const names = draft.datasets.map(({ name }) => name);
    if (names.some((name) => !/^[A-Za-z0-9_-]+$/.test(name) || name === "default")) {
      throw new Error("enter a dataset name using letters, digits, _ or -, or remove the row");
    }
    if (new Set(names).size !== names.length) throw new Error("each dataset can only have one delivery rule");
    const modes = new Set(DELIVERY_MODES.map(({ value }) => value));
    if (draft.datasets.some(({ mode }) => !modes.has(mode)) || (draft.default && !modes.has(draft.default))) {
      throw new Error("choose a delivery method for each dataset");
    }
    return Object.fromEntries([
      ...(draft.default ? [["default", draft.default]] : []),
      ...draft.datasets.map(({ name, mode }) => [name, mode]),
    ]);
  }
  if (kind === "size" && !/^\d+[KMGT]?$/.test(trimmed)) {
    throw new Error("enter a whole amount in bytes, KiB, MiB, GiB or TiB");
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
