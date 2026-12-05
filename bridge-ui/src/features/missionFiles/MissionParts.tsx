/** The builder's forms for the whole mission, beside its jobs' recipes:
 * its name and note, a job's name, resources and limits, the sessions a
 * recipe runs, and (Advanced) the engine options and the sections said as
 * YAML (`code`, `code_transfer`, ...). Each changes the draft through
 * `draft`'s pure functions; what is wrong with it is preview's to say. */

import { Accordion, ActionIcon, Code, Group, MultiSelect, NumberInput, Stack, Text, TextInput, Textarea, Tooltip } from "@mantine/core";
import { lazy, Suspense, useState } from "react";
import { parse, stringify } from "yaml";

import { useDomain } from "../../api/hooks";
import { AmountInput, WalltimeInput } from "../../ui/DurationInputs";
import {
  engineOptionsOf,
  type Job,
  type Mission,
  type Recipe,
  RESOURCE_KEYS,
  recipeSessionsOf,
  valueOf,
  valueText,
  withBaseKey,
  withJobKey,
  withJobRemoved,
  withJobRenamed,
  withMissionKey,
  withPerExperiment,
  withRecipeSessions,
} from "./draft";

const YamlEditor = lazy(() => import("../../ui/YamlEditor"));

export type Change = (change: (mission: Mission) => Mission) => void;

/** The sections said as YAML, in the Advanced part. */
const YAML_SECTIONS = ["code", "code_transfer", "python_packages", "data_sources"] as const;

export function MissionFields({ mission, change }: { mission: Mission; change: Change }) {
  return (
    <Group align="start" grow aria-label="The mission">
      <TextInput
        label="Name"
        withAsterisk
        description="mission ids are <name>-<time>-<commit>"
        defaultValue={String(mission.name ?? "")}
        onChange={(event) => {
          const text = event.currentTarget.value;
          change((current) => withMissionKey(current, "name", text));
        }}
      />
      <Textarea
        label="Note"
        description="why it runs: kept with every experiment"
        rows={2}
        defaultValue={typeof mission.note === "string" ? mission.note : ""}
        onChange={(event) => {
          const text = event.currentTarget.value;
          change((current) => withMissionKey(current, "note", text === "" ? undefined : text));
        }}
      />
    </Group>
  );
}

/** A job's name and limits; removing it. */
export function JobFields({ name, change }: { name: string; change: Change }) {
  const [renamed, setRenamed] = useState(name);
  return (
    <Group justify="space-between" align="flex-start" wrap="nowrap">
      <TextInput
        size="xs"
        label="Job name"
        description="experiments are named job/recipe/000"
        withAsterisk
        value={renamed}
        onChange={(event) => setRenamed(event.currentTarget.value)}
        onBlur={() => change((current) => withJobRenamed(current, name, renamed.trim()))}
      />
      <Tooltip label={`Remove job ${name}`}>
        <ActionIcon variant="subtle" color="red" aria-label={`Remove job ${name}`} onClick={() => change((current) => withJobRemoved(current, name))}>
          ×
        </ActionIcon>
      </Tooltip>
    </Group>
  );
}

const MEMORY_UNITS = { M: "MiB", G: "GiB", T: "TiB" };
const DURATION_UNITS = { s: "seconds", m: "minutes", h: "hours" };

const textOf = (value: unknown) => (value === undefined || value === null ? null : String(value));

/** A count, as a number; one written some other way is shown as its text. */
function CountInput({ label, description, required, error, placeholder, min, value, onChange }: {
  label: string;
  description: string;
  required?: boolean;
  error?: string;
  placeholder: string;
  min: number;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const shared = { size: "xs", label, description, withAsterisk: required, error } as const;
  if (value !== undefined && typeof value !== "number") {
    return <TextInput {...shared} value={textOf(value) ?? ""} onChange={(event) => onChange(event.currentTarget.value || undefined)} />;
  }
  return (
    <NumberInput
      {...shared}
      placeholder={placeholder}
      min={min}
      allowDecimal={false}
      allowNegative={false}
      value={value ?? ""}
      onChange={(next) => onChange(typeof next === "number" ? next : undefined)}
    />
  );
}

/** What each of a job's experiments gets, those its host requires marked;
 * then the job's own limits. `slurm`: whether its host is a Slurm one (null:
 * not known yet). */
export function ResourceFields({ name, job, slurm, change }: { name: string; job: Job; slurm: boolean | null; change: Change }) {
  const resources = job.per_experiment ?? {};
  const set = (key: string) => (value: unknown) => change((current) => withPerExperiment(current, name, key, value));
  const limit = (key: string) => (value: unknown) => change((current) => withJobKey(current, name, key, value));
  const required = slurm === true;
  const error = (key: string) => (required && resources[key] === undefined ? "required on a Slurm host" : undefined);
  const otherwise = slurm === false ? "no limit" : undefined;
  const optional = slurm === false ? " Optional on this host." : slurm === null ? " Required on Slurm hosts." : "";
  const others = Object.keys(resources).filter((key) => !(RESOURCE_KEYS as readonly string[]).includes(key));
  return (
    <Stack gap="sm">
      <Stack gap="sm" role="group" aria-label={`Each experiment of ${name} gets`}>
        <Text size="sm" fw={600}>
          Each experiment gets
        </Text>
        <WalltimeInput
          label="Time limit"
          description={`The longest an experiment may run; it is told to stop and save a checkpoint shortly before. A shorter one often starts sooner on Slurm, and a run that hits it can be resumed.${optional}`}
          required={required}
          error={error("walltime")}
          unlimited={otherwise}
          value={textOf(resources.walltime)}
          onChange={set("walltime")}
        />
        <Group align="start" gap="md">
          <Stack w={230} gap={0}>
            <CountInput
              label="CPU cores"
              description={`For all of its processes, data loader workers included.${optional}`}
              required={required}
              error={error("cpus")}
              placeholder={otherwise ?? "e.g. 8"}
              min={1}
              value={resources.cpus}
              onChange={set("cpus")}
            />
          </Stack>
          <Stack w={230} gap={0}>
            <AmountInput
              label="Memory"
              description={`Main memory on its node, not GPU memory.${optional}`}
              required={required}
              error={error("memory")}
              placeholder={otherwise ?? "e.g. 32"}
              units={MEMORY_UNITS}
              initialUnit="G"
              value={textOf(resources.memory)}
              onChange={set("memory")}
            />
          </Stack>
          <Stack w={230} gap={0}>
            <CountInput
              label="GPUs"
              description="On one node. Must equal the session's ddp.world_size with the nccl backend; 0 runs on CPUs."
              placeholder="0"
              min={0}
              value={resources.gpus}
              onChange={set("gpus")}
            />
          </Stack>
          {others.map((key) => (
            <TextInput
              key={key}
              size="xs"
              label={key}
              value={valueText(resources[key])}
              onChange={(event) => set(key)(event.currentTarget.value === "" ? undefined : valueOf(event.currentTarget.value))}
            />
          ))}
        </Group>
      </Stack>
      <Stack gap="xs" role="group" aria-label={`Limits of ${name}`}>
        <Text size="sm" fw={600}>
          Optional
        </Text>
        <Group align="start" gap="md">
          <Stack w={230} gap={0}>
            <CountInput
              label="At most at once"
              description="How many of its experiments run at the same time."
              placeholder="no limit"
              min={1}
              value={job.max_parallel_experiments}
              onChange={limit("max_parallel_experiments")}
            />
          </Stack>
          <Stack w={260} gap={0}>
            <AmountInput
              label="Stop grace period"
              description="How long before its time limit an experiment is told to stop, to save a checkpoint."
              placeholder="120"
              units={DURATION_UNITS}
              initialUnit="s"
              value={textOf(job.stop_grace_period)}
              onChange={limit("stop_grace_period")}
            />
          </Stack>
        </Group>
      </Stack>
    </Stack>
  );
}

/** The session files a recipe runs (none: the mission's base). */
export function RecipeSessions({ job, index, recipe, baseFile, change }: {
  job: string;
  index: number;
  recipe: Recipe;
  baseFile: string | null;
  change: Change;
}) {
  const graph = useDomain("/api/v1/config-graph", {}, { staleTime: 60_000 });
  const sessions = (graph.data?.files ?? []).filter((file) => file.kind === "session").map((file) => file.path);
  const chosen = recipeSessionsOf(recipe);
  return (
    <MultiSelect
      size="xs"
      label="sessions"
      description="two or more: one more axis, each with every vary combination"
      placeholder={chosen.length ? undefined : `the base: ${baseFile ?? "none"}`}
      data={[...new Set([...sessions, ...chosen])]}
      value={chosen}
      searchable
      onChange={(files) => change((current) => withRecipeSessions(current, job, index, files))}
    />
  );
}

function YamlSection({ mission, section, change }: { mission: Mission; section: string; change: Change }) {
  const [initial] = useState(() => (mission[section] === undefined ? "" : stringify(mission[section])));
  const [problem, setProblem] = useState<string | null>(null);
  const onChange = (text: string) => {
    try {
      const value = text.trim() === "" ? undefined : parse(text);
      setProblem(null);
      change((current) => withMissionKey(current, section, value ?? undefined));
    } catch (error) {
      setProblem(error instanceof Error ? error.message.split("\n")[0]! : String(error));
    }
  };
  return (
    <Stack gap={4}>
      <Suspense fallback={<Text size="xs">…</Text>}>
        <YamlEditor value={initial} label={`${section} as YAML`} onChange={onChange} />
      </Suspense>
      {problem && (
        <Text size="xs" c="red">
          not YAML yet: {problem}
        </Text>
      )}
    </Stack>
  );
}

export function SavedCodeSettings({ mission, change }: { mission: Mission; change: Change }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Saved code to run</summary>
      <Stack gap="xs" mt="xs">
        <Text size="sm" c="dimmed">
          Save mission writes <Code>code_to_run</Code> to this config. Leave it blank to use the project setting or default.
        </Text>
        {open && <YamlSection mission={mission} section="code_to_run" change={change} />}
      </Stack>
    </details>
  );
}

/** What most missions leave as their project file says. */
export function AdvancedFields({ mission, change }: { mission: Mission; change: Change }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Accordion variant="contained" value={open} onChange={setOpen}>
      <Accordion.Item value="advanced">
        <Accordion.Control>Advanced</Accordion.Control>
        <Accordion.Panel>
          {open === "advanced" && (
            <Stack gap="sm">
              <TextInput
                size="xs"
                label="Project file"
                placeholder="none"
                defaultValue={typeof mission.project_file === "string" ? mission.project_file : ""}
                onChange={(event) => {
                  const text = event.currentTarget.value;
                  change((current) => withMissionKey(current, "project_file", text === "" ? undefined : text));
                }}
              />
              <Textarea
                size="xs"
                label="Engine options"
                description="one per line, passed to every experiment (--heartbeat-timeout=600, ...)"
                rows={2}
                defaultValue={engineOptionsOf(mission).join("\n")}
                onChange={(event) => {
                  const options = event.currentTarget.value.split("\n").map((line) => line.trim()).filter(Boolean);
                  change((current) => withBaseKey(current, "engine_options", options.length ? options : undefined));
                }}
              />
              {YAML_SECTIONS.map((section) => (
                <Stack key={section} gap={2}>
                  <Text size="xs" fw={600} ff="monospace">
                    {section}
                  </Text>
                  <YamlSection mission={mission} section={section} change={change} />
                </Stack>
              ))}
            </Stack>
          )}
        </Accordion.Panel>
      </Accordion.Item>
    </Accordion>
  );
}
