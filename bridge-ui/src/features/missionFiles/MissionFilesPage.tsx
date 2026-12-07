/** The sweep builder: a mission file made from a session file, or one of
 * the repository's opened, as forms (its jobs' resources, each recipe's
 * overrides and vary rows, their addresses picked from the session's
 * places); the experiments it would launch and its problems previewed as
 * typing settles; saved with the file's comments kept; launched once it is
 * committed (the bridge never commits), or as a snapshot of the working
 * tree (`code_from: working_tree`, as `naavik launch --code-from` does). */

import { ActionIcon, Alert, Badge, Button, Checkbox, Code, Group, MultiSelect, Paper, Select, Stack, Switch, Text, TextInput, Title, Tooltip } from "@mantine/core";
import { useMemo, useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { useDomain, useDomainChange, useDomainPost, usePaged } from "../../api/hooks";
import type { Model } from "../../api/models";
import { DataTable, columnsOf } from "../../ui/DataTable";
import { useDebounced } from "../../ui/debounce";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { AnchorLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { LoadOlder, useRecent } from "../../ui/recent";
import { PinFile, usePinnedFiles } from "../configs/pinnedFiles";
import { newMissionPath } from "../campaigns/campaigns";
import { useFileTimes } from "../configs/fileTimes";
import { OperationAction } from "../operations/OperationAction";
import { CODE } from "../sessions/LaunchSession";
import { keepMissionChoices, readMissionChoices } from "../sessions/launchChoices";
import { AdvancedFields, JobFields, MissionFields, RecipeSessions, ResourceFields, SavedCodeSettings } from "./MissionParts";
import {
  addressKey,
  addressLabel,
  addressOfRow,
  afterOf,
  baseFileOf,
  jobsOf,
  launchOnly,
  type Mission,
  type MissionAddress,
  type Problem,
  problemsAt,
  recipesOf,
  type RowField,
  rowPlace,
  rowsOf,
  valueOf,
  valuesOf,
  valuesText,
  valueText,
  withRecipeAdded,
  withRecipeKey,
  withRecipeRemoved,
  withRowAdded,
  withRowAddress,
  withRowRemoved,
  withRowValue,
  type Picks,
  withAfter,
  withJobAdded,
} from "./draft";

/** How long typing settles before the draft is previewed again. */
export const PREVIEW_AFTER_MS = 400;

type Experiment = Model<"PreviewedExperiment">;
type Change = (change: (mission: Mission) => Mission) => void;

/** The keys of the Advanced part, whose problems are shown under it. */
const YAML_PROBLEM_KEYS = ["project_file", "base", "code", "code_transfer", "python_packages", "data_sources"];

function Problems({ problems }: { problems: Problem[] }) {
  return problems.map((problem) => (
    <Text key={`${problem.kind}:${problem.message}`} size="xs" c={launchOnly(problem) ? "yellow.8" : "red"}>
      {problem.message}
    </Text>
  ));
}

/** The missions it runs after (`after`): picked from those launched from
 * here, each with its host (a mission runs after missions on its own host;
 * launching checks it). What it names stays offered, listed or not. */
function AfterField({ mission, problems, change }: { mission: Mission; problems: Problem[]; change: Change }) {
  const missions = usePaged("/api/v1/missions", {});
  const named = afterOf(mission);
  const hosts = new Map(missions.items.map((item) => [item.mission, item.host?.name]));
  const data = [...new Set([...named, ...missions.items.map((item) => item.mission)])].map((id) => ({
    value: id,
    label: hosts.get(id) ? `${id} (on ${hosts.get(id)})` : id,
  }));
  return (
    <Stack gap={4}>
      <MultiSelect
        label="After"
        description="start only once these missions' jobs succeeded (on the same host)"
        placeholder={named.length ? undefined : "runs at once"}
        data={data}
        value={named}
        onChange={(picked) => change((current) => withAfter(current, picked))}
        searchable
        clearable
        maw={720}
      />
      <Problems problems={problemsAt(problems, ["after"], true)} />
    </Stack>
  );
}

/** An address picked from the session's places (the row's own kept as an
 * option when the session has no such place: the preview says why). */
function AddressPicker({ places, address, label, onPick }: {
  places: MissionAddress[];
  address: MissionAddress | null;
  label: string;
  onPick: (address: MissionAddress) => void;
}) {
  const options = useMemo(() => {
    const listed = places.map((place) => ({ value: addressKey(place), label: addressLabel(place) }));
    if (address && !listed.some((option) => option.value === addressKey(address))) {
      listed.unshift({ value: addressKey(address), label: addressLabel(address) });
    }
    return listed;
  }, [places, address]);
  const byKey = useMemo(() => new Map([...places, ...(address ? [address] : [])].map((place) => [addressKey(place), place])), [places, address]);
  return (
    <Select
      size="xs"
      searchable
      aria-label={label}
      placeholder="pick a value of the session"
      data={options}
      value={address ? addressKey(address) : null}
      onChange={(key) => {
        const picked = key ? byKey.get(key) : undefined;
        if (picked) onPick(picked);
      }}
      miw={260}
    />
  );
}

function Rows({ job, index, field, rows, places, problems, change }: {
  job: string;
  index: number;
  field: RowField;
  rows: Record<string, unknown>[];
  places: MissionAddress[];
  problems: Problem[];
  change: Change;
}) {
  const what = field === "vary" ? "Vary" : "Override";
  return (
    <Stack gap={4}>
      {rows.map((row, at) => {
        // Keyed by place and count: a row removed remounts those after it,
        // so a typed value never stays on another row.
        const name = `${at}:${rows.length}`;
        return (
          <Stack key={name} gap={2}>
            <Group gap="xs" wrap="nowrap">
              <AddressPicker
                places={places}
                address={addressOfRow(row)}
                label={`${what} ${at + 1} of recipe ${index + 1} in ${job}: address`}
                onPick={(address) => change((mission) => withRowAddress(mission, job, index, field, at, address))}
              />
              <TextInput
                size="xs"
                aria-label={`${what} ${at + 1} of recipe ${index + 1} in ${job}: ${field === "vary" ? "values" : "value"}`}
                placeholder={field === "vary" ? "1, 2, 3" : "value"}
                defaultValue={field === "vary" ? valuesText(row.values) : valueText(row.value)}
                onChange={(event) => {
                  const text = event.currentTarget.value;
                  change((mission) => withRowValue(mission, job, index, field, at, field === "vary" ? valuesOf(text) : valueOf(text)));
                }}
              />
              <ActionIcon
                size="sm"
                variant="subtle"
                color="gray"
                aria-label={`Remove ${what.toLowerCase()} ${at + 1} of recipe ${index + 1} in ${job}`}
                onClick={() => change((mission) => withRowRemoved(mission, job, index, field, at))}
              >
                ×
              </ActionIcon>
            </Group>
            <Problems problems={problemsAt(problems, rowPlace(job, index, field, at), true)} />
          </Stack>
        );
      })}
      <Group>
        <Button size="compact-xs" variant="subtle" tt="none" onClick={() => change((mission) => withRowAdded(mission, job, index, field))}>
          Add {field === "vary" ? "a vary row" : "an override"} to recipe {index + 1} in {job}
        </Button>
      </Group>
    </Stack>
  );
}

function OptionalRows({ job, index, field, rows, places, problems, change }: {
  job: string;
  index: number;
  field: RowField;
  rows: Record<string, unknown>[];
  places: MissionAddress[];
  problems: Problem[];
  change: Change;
}) {
  const [open, setOpen] = useState(rows.length > 0);
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{field === "vary" ? "Vary" : "Overrides"} ({rows.length} configured)</summary>
      <Text size="xs" c="dimmed">
        {field === "vary" ? "An experiment per combination of these values" : "Set in each experiment"}
      </Text>
      <Rows job={job} index={index} field={field} rows={rows} places={places} problems={problems} change={change} />
    </details>
  );
}

function JobForm({ name, mission, slurm, places, problems, change }: {
  name: string;
  slurm: boolean | null;
  mission: Mission;
  places: MissionAddress[];
  problems: Problem[];
  change: Change;
}) {
  const job = jobsOf(mission).find(([found]) => found === name)?.[1] ?? {};
  return (
    <Paper withBorder p="sm" aria-label={`Job ${name}`}>
      <Stack gap="sm">
        <JobFields name={name} change={change} />
        <ResourceFields name={name} job={job} slurm={slurm} change={change} />
        <Problems problems={problemsAt(problems, ["jobs", name, "per_experiment"], true)} />
        {recipesOf(job).map((recipe, index, recipes) => (
          <Paper key={`${index}:${recipes.length}`} withBorder p="xs" aria-label={`Recipe ${index + 1} in ${name}`}>
            <Stack gap="xs">
              <Group justify="space-between" align="flex-start" wrap="nowrap">
                <TextInput
                  size="xs"
                  label="recipe"
                  defaultValue={String(recipe.name ?? "")}
                  onChange={(event) => {
                    const text = event.currentTarget.value;
                    change((current) => withRecipeKey(current, name, index, "name", text));
                  }}
                />
                <Tooltip label={`Remove recipe ${index + 1} in ${name}`}>
                  <ActionIcon variant="subtle" color="red" aria-label={`Remove recipe ${index + 1} in ${name}`}
                    onClick={() => change((current) => withRecipeRemoved(current, name, index))}>
                    ×
                  </ActionIcon>
                </Tooltip>
              </Group>
              {recipe.from_mission !== undefined && (
                <FromMission
                  origin={recipe.from_mission}
                  runsAfter={afterOf(mission)}
                  onRunsAfter={(missions) => change((current) => withAfter(current, missions))}
                  onRemove={() => change((current) => withRecipeKey(current, name, index, "from_mission", undefined))}
                />
              )}
              <Problems problems={problemsAt(problems, ["jobs", name, "recipes", index, "from_mission"], true)} />
              <RecipeSessions job={name} index={index} recipe={recipe} baseFile={baseFileOf(mission)} change={change} />
              <OptionalRows job={name} index={index} field="overrides" rows={rowsOf(recipe, "overrides")} places={places} problems={problems} change={change} />
              <OptionalRows job={name} index={index} field="vary" rows={rowsOf(recipe, "vary")} places={places} problems={problems} change={change} />
              <Problems problems={problemsAt(problems, ["jobs", name, "recipes", index])} />
            </Stack>
          </Paper>
        ))}
        <Group>
          <Button size="xs" variant="light" tt="none" onClick={() => change((current) => withRecipeAdded(current, name))}>
            Add a recipe to {name}
          </Button>
        </Group>
      </Stack>
    </Paper>
  );
}

function experimentColumns() {
  const column = columnsOf<Experiment>();
  return [
    column.accessor("name", { header: "Experiment", cell: (cell) => <Code>{cell.getValue()}</Code> }),
    column.accessor(
      (experiment) => experiment.variant.map((entry) => `${addressLabel(entry.address as MissionAddress)}=${valueText(entry.value)}`).join(", "),
      { id: "variant", header: "Varies" },
    ),
    // The checkpoint it analyses (a recipe with from_mission).
    column.accessor(
      (experiment) => (experiment.source ? `${String(experiment.source.experiment)} @ ${sourceCheckpointText(experiment.source)}` : ""),
      { id: "source", header: "Analyses" },
    ),
  ];
}

function MissionYaml({ path }: { path: string }) {
  const file = useDomain("/api/v1/mission-files/{path}", { params: { path: { path } } }, { refetchOnWindowFocus: false });
  return <Loading query={file}>{(saved) => <Code block>{saved.text}</Code>}</Loading>;
}

function SavedMissionYaml({ path, sha256 }: { path: string; sha256: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Mission YAML</summary>
      {open && <MissionYaml key={`${path}:${sha256}`} path={path} />}
    </details>
  );
}

function DataMigration({ migration }: { migration: Model<"DatasetMigrationPreview"> }) {
  return (
    <Stack gap="xs" mt="xs">
      <Text size="sm">Host <Code>{migration.host}</Code></Text>
      {migration.warnings.map((warning) => <Alert key={warning} color="yellow">{warning}</Alert>)}
      {migration.deliveries.length > 0 && (
        <Text size="sm">
          Update the session fields below and remove the corresponding legacy entries from
          <Code ml={4}>{migration.data_sources_file}</Code> where applicable.
        </Text>
      )}
      {migration.deliveries.map((item, index) => (
        <Paper withBorder p="sm" key={index}>
          <Text size="sm" fw={600}>{item.address}</Text>
          <Text size="sm">Current destination <Code>{item.old_destination}</Code></Text>
          {item.new_destination && <Text size="sm">Proposed destination <Code>{item.new_destination}</Code></Text>}
          {item.review && <Alert color="yellow" mt="xs">{item.review}</Alert>}
          <Text size="sm" mt="xs">Session value <Code>{item.session_value}</Code></Text>
          <Text size="sm" mt="xs">Hosts file</Text>
          <Code block>{JSON.stringify({ datasets: item.datasets }, null, 2)}</Code>
          {Object.keys(item.dataset_preparations).length > 0 && <>
            <Text size="sm" mt="xs">Project file</Text>
            <Code block>{JSON.stringify({ dataset_preparations: item.dataset_preparations }, null, 2)}</Code>
          </>}
        </Paper>
      ))}
    </Stack>
  );
}

function Builder({ initial, path: openedPath, sha256, suggestedHost = null, newPath }: {
  initial: Mission;
  /** The file it was read from; null: a new one. */
  path: string | null;
  /** Where a new one is saved unless changed (default `missions/<name>.yaml`). */
  newPath?: string;
  sha256: string | null;
  /** The host to preview for until one is picked, when the hosts file
   * lists it (an analysis: the host its checkpoints are on). */
  suggestedHost?: string | null;
}) {
  const [mission, setMission] = useState<Mission>(initial);
  const [path, setPath] = useState(openedPath ?? newPath ?? `missions/${String(initial.name ?? "mission")}.yaml`);
  const [saved, setSaved] = useState<{ path: string; sha256: string; mission: Mission } | null>(
    openedPath && sha256 ? { path: openedPath, sha256, mission: initial } : null,
  );
  // undefined: none picked yet (the suggested host when listed, else the default).
  const [picked, setHost] = useState<string | null | undefined>(undefined);
  const [pickedCode, setCodeFrom] = useState<keyof typeof CODE | null | undefined>(undefined);
  const [remembered, setRemembered] = useState<{ key: string; value: boolean } | null>(null);
  const [rememberFailed, setRememberFailed] = useState(false);
  const repository = useDomain("/api/v1/meta", {}, { staleTime: Infinity }).data?.repository;
  const kept = useMemo(() => repository && openedPath ? readMissionChoices(repository, openedPath) : null, [repository, openedPath]);
  const rememberKey = JSON.stringify([repository, openedPath]);
  const remember = remembered?.key === rememberKey ? remembered.value : kept !== null;
  const change: Change = (step) => setMission((current) => step(current));
  const hosts = useDomain("/api/v1/hosts", {});
  const hostNames = (hosts.data?.items ?? []).map((item) => item.name);
  const suggestionListed = suggestedHost !== null && hostNames.includes(suggestedHost);
  const rememberedHost = kept?.host && hostNames.includes(kept.host) ? kept.host : null;
  const host = picked !== undefined ? picked : rememberedHost ?? (suggestionListed ? suggestedHost : null);
  const codeFrom = pickedCode !== undefined ? pickedCode : kept?.code_from ?? null;
  const canRemember = Boolean(repository && saved?.path === path);
  const storeChoices = (choices: { host: string | null; code_from: keyof typeof CODE | null } | null) => {
    if (!repository || !canRemember) return false;
    try {
      keepMissionChoices(repository, path, choices);
      setRememberFailed(false);
      return true;
    } catch {
      setRememberFailed(true);
      return false;
    }
  };
  const baseFile = baseFileOf(mission);
  const addresses = useDomain(
    "/api/v1/session-addresses/{path}",
    { params: { path: { path: baseFile ?? "" } } },
    { enabled: baseFile !== null },
  );
  // The default host is not in the list by role; what a launch would use says it.
  const defaults = useDomain(
    "/api/v1/launch-defaults/{path}",
    { params: { path: { path: baseFile ?? "" } } },
    { enabled: baseFile !== null && host === null },
  );
  const scheduler = host === null ? defaults.data?.scheduler : hosts.data?.items.find((item) => item.name === host)?.scheduler;
  const slurm = scheduler ? scheduler === "slurm" : null;
  const places = useMemo(() => (addresses.data?.places ?? []).map((place) => place.address), [addresses.data]);
  const [showMigration, setShowMigration] = useState(false);
  const draft = useMemo(
    () => ({
      path, mission, host, ...(codeFrom ? { code_from: codeFrom } : {}),
      ...(showMigration ? { preview_data_migration: true } : {}),
    }),
    [path, mission, host, codeFrom, showMigration],
  );
  const settled = useDebounced(draft, PREVIEW_AFTER_MS);
  const preview = useDomainPost("/api/v1/mission-files/preview", settled);
  const problems = preview.data?.problems ?? [];
  const save = useDomainChange("/api/v1/mission-files");
  const unsaved = !saved || saved.path !== path || JSON.stringify(saved.mission) !== JSON.stringify(mission);
  const runs = preview.data?.code_from;
  const unplaced = problems.filter((problem) => !problem.location?.path?.length);
  const onSave = () =>
    save.mutate(
      { path, mission, expected_sha256: saved && saved.path === path ? saved.sha256 : null },
      { onSuccess: (written) => setSaved({ path: written.path, sha256: written.sha256, mission }) },
    );
  return (
    <Stack>
      <Group justify="space-between">
        <Title order={3}>{openedPath ? <>Mission config · <Code fz="inherit">{openedPath}</Code></> : "New mission config"}</Title>
        <AnchorLink to="/mission-files" size="sm">
          All mission configs
        </AnchorLink>
      </Group>
      {baseFile && (
        <Text size="sm" c="dimmed">
          from the session file <Code>{baseFile}</Code>
        </Text>
      )}
      <TextInput label="Mission file" maw={360} value={path} onChange={(event) => setPath(event.currentTarget.value)} />
      {save.error && <ErrorPanel error={save.error} title="Not saved" />}
      <MissionFields mission={mission} change={change} />
      <Problems problems={[...problemsAt(problems, ["name"], true), ...problemsAt(problems, ["note"], true)]} />
      <AfterField mission={mission} problems={problems} change={change} />
      <Group justify="space-between" align="center">
        <Title order={4}>Jobs</Title>
        <Button size="xs" variant="light" leftSection={<ActionGlyph action="insert" />} onClick={() => change((current) => withJobAdded(current))}>
          {jobsOf(mission).length ? "Add another job" : "Add a job"}
        </Button>
      </Group>
      {jobsOf(mission).map(([name]) => (
        <JobForm key={name} name={name} mission={mission} slurm={slurm} places={places} problems={problems} change={change} />
      ))}
      <SavedCodeSettings mission={mission} change={change} />
      <Problems problems={problemsAt(problems, ["code_to_run"], true)} />
      <AdvancedFields mission={mission} change={change} />
      <Problems problems={YAML_PROBLEM_KEYS.flatMap((key) => problemsAt(problems, [key], true))} />
      <Group justify="flex-end" aria-label="Mission form actions">
        <Button leftSection={<ActionGlyph action="save" />} onClick={onSave} loading={save.isPending} disabled={!unsaved}>
          {saved && saved.path !== path ? "Save mission as" : "Save mission"}
        </Button>
      </Group>
      {saved && <SavedMissionYaml path={saved.path} sha256={saved.sha256} />}
      <Stack gap="xs">
        <Title order={5}>Launch options</Title>
        <Text size="sm" c="dimmed">These choices apply to this preview and the next launch from this page.</Text>
        <Group align="end">
          <Select
            label="Launch host"
            placeholder="the default host"
            clearable
            data={hostNames}
            value={host}
            onChange={(value) => {
              setHost(value);
              if (remember) storeChoices({ host: value, code_from: codeFrom });
            }}
          />
          <Select
            label="Code override for this launch"
            placeholder={runs ? `${CODE[runs]} (code_to_run)` : "Use the saved preference or default"}
            clearable
            w={285}
            data={Object.entries(CODE).map(([value, label]) => ({ value, label }))}
            value={codeFrom}
            onChange={(value) => {
              const code = value as keyof typeof CODE | null;
              setCodeFrom(code);
              if (remember) storeChoices({ host, code_from: code });
            }}
          />
          <Checkbox label="Remember these choices" checked={remember} disabled={!canRemember} onChange={(event) => {
            const checked = event.currentTarget.checked;
            if (storeChoices(checked ? { host, code_from: codeFrom } : null))
              setRemembered({ key: rememberKey, value: checked });
          }} />
        </Group>
        {rememberFailed && <Text role="status" size="sm" c="red">This browser could not save the choices.</Text>}
        <details onToggle={(event) => setShowMigration(event.currentTarget.open)}>
          <summary>Preview dataset migration</summary>
          {showMigration && settled.preview_data_migration && (
            <Loading query={preview}>
              {(data) => data.data_migration ? <DataMigration migration={data.data_migration} />
                : <Text size="sm">{data.experiments.length
                    ? "This mission has no legacy data rules to migrate on the selected host."
                    : "Resolve the preview problems to see the migration."}</Text>}
            </Loading>
          )}
        </details>
        {suggestedHost !== null && hosts.data && !suggestionListed && picked === undefined && (
          <Text size="xs" c="yellow.8">
            Its checkpoints were written on host <Code>{suggestedHost}</Code>, which the hosts file no longer lists.
          </Text>
        )}
        {saved && !unsaved && problems.some(launchOnly) && (
          <Alert color="yellow" title="Commit it to launch it, or run the working tree">
            <Text size="sm">
              Saved as <Code>{saved.path}</Code>. Commit the file and your planned changes before launching,
              or select <b>the working tree</b> in <b>Code override for this launch</b> to launch a snapshot of your current files.
              The snapshot is kept as <Code>refs/naavik/snapshots/MISSION</Code>.
            </Text>
          </Alert>
        )}
        {saved && !unsaved && runs === "working_tree" && (
          <Text size="sm" c="dimmed" aria-label="How it runs the code">
            A launch runs the working tree as it is ({codeFrom ? "picked here" : <Code>code_to_run</Code>}):{" "}
            {preview.data?.snapshot ?? "nothing uncommitted, so HEAD itself"}
          </Text>
        )}
      </Stack>
      <Title order={5}>
        Launch preview{" "}
        <Badge variant="light" tt="none">
          {preview.data?.experiments.length ?? 0} experiments
        </Badge>
      </Title>
      {preview.error && <ErrorPanel error={preview.error} title="It cannot be previewed" />}
      <Problems problems={unplaced} />
      <DataTable rows={preview.data?.experiments ?? []} columns={experimentColumns()} rowKey={(row) => row.name} label="Experiments" empty="No experiments to preview" />
      {saved && (
        <Group justify="flex-end">
          <OperationAction
            kind="launch"
            label="Launch"
            variant="filled"
            request={{ mission_file: saved.path, host, ...(codeFrom ? { code_from: codeFrom } : {}) }}
            disabled={unsaved || settled !== draft || !preview.isSuccess || preview.isPlaceholderData || problems.length > 0}
          />
        </Group>
      )}
    </Stack>
  );
}

/** A new mission file that starts as the session file `from` runs alone,
 * or (`analyse`, `picks`) analyses those checkpoints of that mission. */
export function NewMissionFilePage({ from, analyse, picks, afterIt, host }: {
  from: string; analyse?: string; picks?: Picks | null; afterIt?: boolean; host?: string;
}) {
  if (analyse !== undefined && afterIt) return <NewAnalysisAfterPage from={from} mission={analyse} host={host ?? null} />;
  if (analyse !== undefined) return <NewAnalysisPage from={from} mission={analyse} picks={picks ?? null} host={host ?? null} />;
  return <NewDraftPage from={from} />;
}

/** The builder on a new mission file drafted from the session file `from`,
 * saved by default in the missions folder of that session's campaign (a
 * campaign's session runs only from its own campaign's mission files). */
function NewFileBuilder({ initial, from, suggestedHost = null }: {
  initial: Mission; from: string; suggestedHost?: string | null;
}) {
  const campaigns = useDomain("/api/v1/campaigns", {}, { refetchOnWindowFocus: false });
  return (
    <Loading query={campaigns}>
      {(known) => (
        <Builder initial={initial} path={null} sha256={null} suggestedHost={suggestedHost}
          newPath={newMissionPath(known, from, String(initial.name ?? "mission"))} />
      )}
    </Loading>
  );
}

/** A new mission file from the session `from`, running it alone. */
function NewDraftPage({ from }: { from: string }) {
  const draft = useDomain("/api/v1/mission-draft/{path}", { params: { path: { path: from } } }, { refetchOnWindowFocus: false });
  return <Loading query={draft}>{(data) => <NewFileBuilder initial={data} from={from} />}</Loading>;
}

/** Which checkpoint of its source an experiment analyses: its iteration, or
 * -- chosen when its task starts -- the newest, or the iteration listed. */
export function sourceCheckpointText(source: Record<string, unknown>): string {
  const iteration = source.iteration == null ? null : String(source.iteration);
  if (source.checkpoint != null || !("chosen_at_start" in source)) return iteration ?? "?";
  return iteration === null ? "newest, when it starts" : `${iteration}, when it starts`;
}

/** A new analysis of `mission` when it ends (run after it, its checkpoints
 * chosen as each task starts). */
function NewAnalysisAfterPage({ from, mission, host }: { from: string; mission: string; host: string | null }) {
  const draft = useDomainPost("/api/v1/mission-draft/analysis-after", { session_file: from, mission });
  return (
    <Loading query={draft}>{(data) => <NewFileBuilder initial={data} from={from} suggestedHost={host} />}</Loading>
  );
}

function NewAnalysisPage({ from, mission, picks, host }: { from: string; mission: string; picks: Picks | null; host: string | null }) {
  const draft = useDomainPost("/api/v1/mission-draft/analysis", picks ? { session_file: from, mission, picks } : null);
  if (!picks) {
    return (
      <Alert color="red" title="The picked checkpoints cannot be read">
        Pick them again on the mission's page.
      </Alert>
    );
  }
  return (
    <Loading query={draft}>{(data) => <NewFileBuilder initial={data} from={from} suggestedHost={host} />}</Loading>
  );
}

/** A recipe's `from_mission`, as the file says it (its experiments are made
 * from that mission's checkpoints when it is compiled -- or, when the
 * mission runs after it (`runsAfter`), chosen as each task starts). */
function FromMission({ origin, runsAfter, onRunsAfter, onRemove }: {
  origin: unknown;
  runsAfter: string[];
  onRunsAfter: (missions: string[]) => void;
  onRemove: () => void;
}) {
  if (typeof origin !== "object" || origin === null) return null;
  const { id, experiments, checkpoint, into } = origin as Record<string, unknown>;
  const after = runsAfter.includes(String(id));
  return (
    <Group gap="xs" aria-label="Checkpoints analysed">
      <Badge variant="light" tt="none">
        from mission
      </Badge>
      <AnchorLink to="/missions/$mission" params={{ mission: String(id) }} ff="monospace" size="xs">
        {String(id)}
      </AnchorLink>
      <Text size="xs">
        {Array.isArray(experiments) && experiments.length ? experiments.join(", ") : "every experiment"} · checkpoint{" "}
        {Array.isArray(checkpoint) ? checkpoint.join(", ") : String(checkpoint ?? "latest")}
        {into ? ` · into ${addressLabel(into as MissionAddress)}` : ""}
        {after ? " · chosen when each task starts" : ""}
      </Text>
      <Switch size="xs" label="Run after it" checked={after}
        title="Wait for it to succeed, and take the checkpoints it has then (else: those it has now)"
        onChange={(event) => onRunsAfter(event.currentTarget.checked
          ? [...runsAfter, String(id)] : runsAfter.filter((item) => item !== String(id)))} />
      <Button size="compact-xs" variant="subtle" color="red" onClick={onRemove}>
        Remove
      </Button>
    </Group>
  );
}

export function MissionFilePage({ path }: { path: string }) {
  const file = useDomain("/api/v1/mission-files/{path}", { params: { path: { path } } }, { refetchOnWindowFocus: false });
  return (
    <Loading query={file}>
      {(data) => <Builder key={path} initial={data.mission} path={data.path} sha256={data.sha256} />}
    </Loading>
  );
}

/** Paths, a week at a time, each a link. */
function RecentPaths({ paths, label, link }: { paths: string[]; label: string; link: (path: string) => React.ReactNode }) {
  const times = useFileTimes();
  const pins = usePinnedFiles();
  const { shown, older, showOlder } = useRecent(paths, times, pins.isPinned);
  return (
    <Stack gap={4} aria-label={label}>
      {shown.map((path) => <Group key={path} gap={4} wrap="nowrap"><PinFile path={path} pins={pins} />{link(path)}</Group>)}
      {pins.error && <Text size="xs" c="red">This browser could not save the pinned files.</Text>}
      <LoadOlder older={older} onClick={showOlder} />
    </Stack>
  );
}

export function MissionFilesPage() {
  const files = useDomain("/api/v1/mission-files", {});
  const sessions = useDomain("/api/v1/configs", {});
  return (
    <Stack>
      <Title order={3}>Mission configs</Title>
      <Text size="sm" c="dimmed">
        A mission file says which experiments to run: open one to change it, or start one from a session file and add
        recipes, overrides and the values to vary.
      </Text>
      <Loading query={files}>
        {(data) => (
          data.items.length === 0 ? (
            <Text size="sm" c="dimmed" aria-label="Mission configs">
              No mission configs in the repository
            </Text>
          ) : (
            <RecentPaths paths={data.items} label="Mission configs" link={(path) => (
              <AnchorLink key={path} to="/mission-files/$" params={{ _splat: path }} ff="monospace" size="sm">
                {path}
              </AnchorLink>
            )} />
          )
        )}
      </Loading>
      <Title order={5}>New from a session file</Title>
      <Loading query={sessions}>
        {(data) => (
          <RecentPaths paths={data.map((file) => file.path)} label="Start from a session file" link={(path) => (
            <AnchorLink key={path} to="/mission-files/new" search={{ from: path }} ff="monospace" size="sm">
              {path}
            </AnchorLink>
          )} />
        )}
      </Loading>
    </Stack>
  );
}
