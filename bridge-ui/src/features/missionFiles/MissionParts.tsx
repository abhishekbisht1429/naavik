/** The builder's forms for the whole mission, beside its jobs' recipes:
 * its name and note, a job's name, resources and limits, the sessions a
 * recipe runs, and (Advanced) the engine options and the sections said as
 * YAML (`code`, `code_transfer`, ...). Each changes the draft through
 * `draft`'s pure functions; what is wrong with it is preview's to say. */

import { Accordion, ActionIcon, Button, Group, MultiSelect, NumberInput, Select, Stack, Text, TextInput, Textarea } from "@mantine/core";
import { lazy, Suspense, useState } from "react";
import { parse, stringify } from "yaml";

import { useDomain } from "../../api/hooks";
import {
  engineOptionsOf,
  type Job,
  type Mission,
  type Recipe,
  RESOURCE_KEYS,
  recipeSessionsOf,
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
export const YAML_SECTIONS = ["code", "code_to_run", "code_transfer", "python_packages", "data_sources"] as const;

export function MissionFields({ mission, change }: { mission: Mission; change: Change }) {
  return (
    <Group align="start" grow aria-label="The mission">
      <TextInput
        label="Name"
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

/** A job's name, resources and limits; removing it. */
export function JobFields({ name, job, change }: { name: string; job: Job; change: Change }) {
  const resources = job.per_experiment ?? {};
  const missing = RESOURCE_KEYS.filter((key) => !(key in resources));
  const [renamed, setRenamed] = useState(name);
  return (
    <Stack gap="xs">
      <Group gap="xs" align="end">
        <TextInput
          size="xs"
          label="job"
          value={renamed}
          onChange={(event) => setRenamed(event.currentTarget.value)}
          onBlur={() => change((current) => withJobRenamed(current, name, renamed.trim()))}
        />
        <NumberInput
          size="xs"
          w={170}
          label="At most at once"
          placeholder="no limit"
          min={1}
          allowDecimal={false}
          value={typeof job.max_parallel_experiments === "number" ? job.max_parallel_experiments : ""}
          onChange={(value) => change((current) => withJobKey(current, name, "max_parallel_experiments", value === "" ? undefined : Number(value)))}
        />
        <TextInput
          size="xs"
          w={150}
          label="Stop grace period"
          placeholder="120s"
          defaultValue={typeof job.stop_grace_period === "string" ? job.stop_grace_period : ""}
          onChange={(event) => {
            const text = event.currentTarget.value;
            change((current) => withJobKey(current, name, "stop_grace_period", text === "" ? undefined : text));
          }}
        />
        <Button size="compact-xs" variant="subtle" color="red" tt="none" onClick={() => change((current) => withJobRemoved(current, name))}>
          Remove job {name}
        </Button>
      </Group>
      {missing.length > 0 && (
        <Select
          size="xs"
          w={200}
          aria-label={`Give each experiment of ${name}`}
          placeholder="+ a resource"
          data={[...missing]}
          value={null}
          onChange={(key) => key && change((current) => withPerExperiment(current, name, key, ""))}
        />
      )}
    </Stack>
  );
}

/** Taking a resource away from a job's experiments. */
export function RemoveResource({ job, resource, change }: { job: string; resource: string; change: Change }) {
  return (
    <ActionIcon
      size="xs"
      variant="subtle"
      color="gray"
      aria-label={`Remove ${resource} from ${job}`}
      onClick={() => change((current) => withPerExperiment(current, job, resource, undefined))}
    >
      ×
    </ActionIcon>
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
