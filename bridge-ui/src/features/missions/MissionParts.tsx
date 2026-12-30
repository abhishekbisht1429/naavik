/** The builder's forms for the whole mission, beside its jobs' recipes:
 * its name and note, a job's name, resources and limits, the sessions a
 * recipe runs, and (Advanced) what the project file would otherwise say:
 * the code to run, how experiments find naavik and your code, the Python
 * packages, the engine options and the data sources. Each changes the
 * draft through `draft`'s pure functions; what is wrong with it is
 * preview's to say. */

import {
  Accordion, ActionIcon, Button, Fieldset, Group, MultiSelect, NumberInput, Select, Stack, TagsInput, Text, TextInput,
  Textarea, Tooltip,
} from "@mantine/core";
import { lazy, Suspense, useState } from "react";
import { parse, stringify } from "yaml";

import { useDomain } from "../../api/hooks";
import { AmountInput, CountInput, MEMORY_UNITS, WalltimeInput } from "../../ui/DurationInputs";
import { CODE, ENGINE_LABELS, engineError } from "../sessions/LaunchSession";
import {
  type CodeToRun,
  codeToRunOf,
  engineOptionOf,
  type Job,
  type Mission,
  type Recipe,
  RESOURCE_KEYS,
  recipeSessionsOf,
  valueOf,
  valueText,
  withJobKey,
  withJobRemoved,
  withJobRenamed,
  withMissionKey,
  withPerExperiment,
  withRecipeSessions,
  sectionOf,
  withCodeToRun,
  withEngineOption,
  withSectionKey,
} from "./draft";

const YamlEditor = lazy(() => import("../../ui/YamlEditor"));

export type Change = (change: (mission: Mission) => Mission) => void;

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

const DURATION_UNITS = { s: "seconds", m: "minutes", h: "hours" };

const textOf = (value: unknown) => (value === undefined || value === null ? null : String(value));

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
          Job resources
        </Text>
        <Text size="xs" c="dimmed" mt={-8}>
          Every experiment in this job gets these resources, each its own.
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

/** Where a blank field's value comes from. */
const AS_PROJECT = "as the project file says";

/** What most missions leave as their project file says, each part in words; a blank field takes
 * the project file's value (else naavik's default). */
export function AdvancedFields({ mission, change }: { mission: Mission; change: Change }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Accordion variant="contained" value={open} onChange={setOpen}>
      <Accordion.Item value="advanced">
        <Accordion.Control>Advanced</Accordion.Control>
        <Accordion.Panel>
          {open === "advanced" && (
            <Stack gap="md">
              <Text size="xs" c="dimmed">Left blank, each takes what the project file says, else naavik's default.</Text>
              <TextInput
                size="xs"
                label="Project file"
                description="where the blank settings below come from"
                placeholder="none"
                defaultValue={typeof mission.project_file === "string" ? mission.project_file : ""}
                onChange={(event) => {
                  const text = event.currentTarget.value;
                  change((current) => withMissionKey(current, "project_file", text === "" ? undefined : text));
                }}
              />
              <CodeToRunFields mission={mission} change={change} />
              <CodeFields mission={mission} change={change} />
              <PythonPackagesFields mission={mission} change={change} />
              <EngineOptionFields mission={mission} change={change} />
              <Fieldset legend="Data sources" variant="unstyled">
                <Text size="xs" c="dimmed" mb={4}>
                  Config values that are datasets: each names where in the experiments' configs it goes, and
                  how its data reaches the host (copied from here, already there, or prepared there).
                </Text>
                <YamlSection mission={mission} section="data_sources" change={change} />
              </Fieldset>
              {mission.code_transfer !== undefined && (
                <Stack gap={2}>
                  <Text size="xs" c="yellow.8">
                    code_transfer is an earlier name: Code to run says how a commit reaches the host. Clear it here.
                  </Text>
                  <YamlSection mission={mission} section="code_transfer" change={change} />
                </Stack>
              )}
            </Stack>
          )}
        </Accordion.Panel>
      </Accordion.Item>
    </Accordion>
  );
}

const TRANSFERS = [
  { value: "git_bundle", label: "a Git bundle (no Git credentials needed on the host)" },
  { value: "git_clone", label: "a clone the host makes from a URL" },
];

/** `code_to_run`: which code runs, as a launch is asked it, and how a commit reaches the host. */
function CodeToRunFields({ mission, change }: { mission: Mission; change: Change }) {
  const code = codeToRunOf(mission);
  const set = (parts: Partial<CodeToRun>) => change((current) => withCodeToRun(current, { ...codeToRunOf(current), ...parts }));
  return (
    <Fieldset legend="Code to run" variant="unstyled">
      <Stack gap="xs">
        <Select
          size="xs"
          label="Code"
          description="what runs on the host"
          placeholder={`${AS_PROJECT}, else ${CODE.commit}`}
          clearable
          data={Object.entries(CODE).map(([value, label]) => ({ value, label }))}
          value={code.runs}
          onChange={(value) => set({ runs: value as CodeToRun["runs"] })}
        />
        {code.runs === "commit" && (
          <>
            <TextInput
              size="xs"
              label="Commit"
              description="a branch, tag or commit, resolved here; the working tree must be clean"
              placeholder="HEAD"
              defaultValue={code.ref}
              onChange={(event) => {
                const ref = event.currentTarget.value.trim();
                set({ ref });
              }}
            />
            <Select
              size="xs"
              label="It reaches the host as"
              placeholder="a Git bundle (the default)"
              clearable
              data={TRANSFERS}
              value={code.transfer}
              onChange={(value) => set({ transfer: value as CodeToRun["transfer"] })}
            />
            {code.transfer === "git_clone" && (
              <TextInput
                size="xs"
                label="Clone URL"
                withAsterisk
                description="the host clones it itself, so it needs access to it"
                defaultValue={code.url}
                onChange={(event) => {
                  const url = event.currentTarget.value.trim();
                  set({ url });
                }}
              />
            )}
          </>
        )}
        {code.runs === "working_tree" && (
          <TextInput
            size="xs"
            label="Untracked files up to"
            description="the working tree is made into a commit on HEAD; with more untracked bytes than this the launch is refused, naming the largest"
            placeholder="50M"
            defaultValue={code.untrackedLimit}
            onChange={(event) => {
              const untrackedLimit = event.currentTarget.value.trim();
              set({ untrackedLimit });
            }}
          />
        )}
        <OtherKeys mission={mission} section="code_to_run" shown={["commit", "working_tree"]} change={change} />
      </Stack>
    </Fieldset>
  );
}

const FRAMEWORK_FROM = [
  { value: "installed", label: "installed in the host's Python environment" },
  { value: "this_repository", label: "this repository (it is naavik)" },
];

/** `code`: how experiments find naavik and your code. */
function CodeFields({ mission, change }: { mission: Mission; change: Change }) {
  const code = sectionOf(mission, "code");
  const set = (key: string, value: unknown) => change((current) => withSectionKey(current, "code", key, value));
  const paths = Array.isArray(code.python_paths) ? code.python_paths.map(String) : [];
  return (
    <Fieldset legend="naavik and your code" variant="unstyled">
      <Stack gap="xs">
        <Select
          size="xs"
          label="naavik comes from"
          description="installed: a managed environment pins it in its requirements file; an existing one has it already"
          placeholder={AS_PROJECT}
          clearable
          data={FRAMEWORK_FROM}
          value={typeof code.framework_from === "string" ? code.framework_from : null}
          onChange={(value) => set("framework_from", value ?? undefined)}
        />
        <TagsInput
          size="xs"
          label="Your code's folders"
          description="put on PYTHONPATH for the experiments (your code is never pip-installed), e.g. . or src"
          placeholder={paths.length ? undefined : AS_PROJECT}
          value={paths}
          onChange={(value) => set("python_paths", value.length ? value : undefined)}
        />
        <OtherKeys mission={mission} section="code" shown={["framework_from", "python_paths"]} change={change} />
      </Stack>
    </Fieldset>
  );
}

/** `python_packages`: what a host that builds its environment installs. */
function PythonPackagesFields({ mission, change }: { mission: Mission; change: Change }) {
  const packages = sectionOf(mission, "python_packages");
  const set = (key: string, value: unknown) => change((current) => withSectionKey(current, "python_packages", key, value));
  const text = (key: string) => (packages[key] === undefined ? "" : String(packages[key]));
  const conda = Array.isArray(packages.conda_packages) ? packages.conda_packages.map(String) : [];
  return (
    <Fieldset legend="Python packages" variant="unstyled">
      <Stack gap="xs">
        <Text size="xs" c="dimmed">What a host that builds its environment (venv or conda) installs; an existing environment is only checked against it.</Text>
        <Group grow align="start">
          <TextInput
            size="xs"
            label="Requirements file"
            description="fully pinned, in the repository (naavik update-requirements makes it)"
            placeholder={AS_PROJECT}
            defaultValue={text("requirements_file")}
            onChange={(event) => {
              const value = event.currentTarget.value.trim();
              set("requirements_file", value || undefined);
            }}
          />
          <TextInput
            size="xs"
            label="Python version"
            description="X.Y or X.Y.Z, given with the requirements file"
            placeholder={AS_PROJECT}
            defaultValue={text("python_version")}
            onChange={(event) => {
              const value = event.currentTarget.value.trim();
              set("python_version", value || undefined);
            }}
          />
        </Group>
        <TorchBuilds builds={packages.torch_builds} onChange={(value) => set("torch_builds", value)} />
        <TagsInput
          size="xs"
          label="Conda packages"
          description="for a host with a conda environment, e.g. cudatoolkit=11.8"
          placeholder={conda.length ? undefined : "none"}
          value={conda}
          onChange={(value) => set("conda_packages", value.length ? value : undefined)}
        />
        <OtherKeys mission={mission} section="python_packages" shown={["requirements_file", "python_version", "conda_packages", "torch_builds"]}
          change={change} />
      </Stack>
    </Fieldset>
  );
}

/** `python_packages.torch_builds`: the requirements file of the hosts that need each torch build. A row is part of the
 * mission once both its values are there. */
function TorchBuilds({ builds, onChange }: { builds: unknown; onChange: (value: Record<string, string> | undefined) => void }) {
  const [rows, setRows] = useState(() => Object.entries((builds ?? {}) as Record<string, unknown>)
    .map(([build, file]) => ({ build, file: String(file) })));
  const update = (next: typeof rows) => {
    setRows(next);
    const complete = next.filter(({ build, file }) => build.trim() && file.trim());
    onChange(complete.length ? Object.fromEntries(complete.map(({ build, file }) => [build.trim(), file.trim()])) : undefined);
  };
  return (
    <Stack gap={4} role="group" aria-label="Torch builds">
      {rows.map((row, index) => {
        const edit = (change: Partial<typeof row>) => update(rows.map((item, i) => i === index ? { ...item, ...change } : item));
        return (
          <Group key={index} grow preventGrowOverflow={false} align="end">
            <TextInput size="xs" label="Torch build" aria-label={`Torch build ${index + 1}`} placeholder="cu126" value={row.build}
              onChange={(event) => edit({ build: event.currentTarget.value })} />
            <TextInput size="xs" label="Its requirements file" aria-label={`Requirements file of torch build ${index + 1}`}
              placeholder="requirements/missions-cu126.txt" value={row.file} onChange={(event) => edit({ file: event.currentTarget.value })} />
            <Button size="xs" variant="subtle" color="gray" style={{ flexGrow: 0 }} aria-label={`Remove torch build ${index + 1}`}
              onClick={() => update(rows.filter((_, i) => i !== index))}>Remove</Button>
          </Group>
        );
      })}
      <Group gap="xs">
        <Button size="compact-xs" variant="subtle" onClick={() => setRows([...rows, { build: "", file: "" }])}>Add torch build</Button>
        <Text size="xs" c="dimmed">for hosts whose GPUs need another build of torch, such as a V100</Text>
      </Group>
    </Stack>
  );
}

/** `base.engine_options`: each option the engine takes, as the launch dialog asks it. */
function EngineOptionFields({ mission, change }: { mission: Mission; change: Change }) {
  return (
    <Fieldset legend="Engine options" variant="unstyled">
      <Text size="xs" c="dimmed" mb={4}>Passed to every experiment; blank: the engine's default.</Text>
      <Group grow align="start">
        {Object.entries(ENGINE_LABELS).map(([option, label]) => {
          const value = engineOptionOf(mission, option);
          return (
            <NumberInput
              key={option}
              size="xs"
              label={label}
              description="seconds"
              placeholder="engine default"
              clampBehavior="none"
              value={value}
              error={engineError(option, value)}
              onChange={(next) => change((current) => withEngineOption(current, option, String(next)))}
            />
          );
        })}
      </Group>
    </Fieldset>
  );
}

/** What a section sets beyond the fields shown (an earlier name, say): the section as YAML, so
 * nothing in the file is hidden. */
function OtherKeys({ mission, section, shown, change }: { mission: Mission; section: string; shown: string[]; change: Change }) {
  const others = Object.keys(sectionOf(mission, section)).filter((key) => !shown.includes(key));
  if (!others.length) return null;
  return (
    <Stack gap={2}>
      <Text size="xs" c="yellow.8">{section} also sets {others.join(", ")}, which these fields do not show:</Text>
      <YamlSection mission={mission} section={section} change={change} />
    </Stack>
  );
}
