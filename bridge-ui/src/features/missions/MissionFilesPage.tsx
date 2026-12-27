/** The sweep builder: a mission file made from a session file, or one of
 * the repository's opened, as forms (its jobs' resources, each recipe's
 * overrides and vary rows, their addresses picked from the session's
 * places); the experiments it would launch and its problems previewed as
 * typing settles; saved with the file's comments kept; launched once it is
 * committed (the bridge never commits), or as a snapshot of the working
 * tree (`code_from: working_tree`, as `naavik launch --code-from` does). */

import { ActionIcon, Alert, Badge, Button, Code, Divider, Group, MultiSelect, Paper, Select, Stack, Switch, Text, TextInput, Title, Tooltip } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useMemo, useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { useDomain, useDomainChange, useDomainPost, usePaged } from "../../api/hooks";
import type { Model } from "../../api/models";
import { DataTable, LONG_LIST_HEIGHT, columnsOf } from "../../ui/DataTable";
import { useDebounced } from "../../ui/debounce";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { AnchorLink, BackLink, ButtonLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { LoadOlder, PinnedFirst, useRecent } from "../../ui/recent";
import { PinFile, usePinnedFiles } from "../configs/pinnedFiles";
import { RenameFileDialog } from "../configs/RenameFile";
import { fileName } from "../components/SharedFile";
import type { Schema } from "../configs/session";
import { ChooseCheckpoint, ReferenceNote } from "../checkpoints/CheckpointPicker";
import { isCheckpointField } from "../checkpoints/references";
import { campaignOf, newAnalysisMissionPath, newMissionPath } from "../campaigns/campaigns";
import { useFileTimes } from "../configs/fileTimes";
import { plural } from "./describe";
import { HostChoice, useLaunchChoices } from "./LaunchChoices";
import { LaunchesInShort, useLaunchedFiles } from "./launchedFiles";
import { MissionCard, missionNameOf } from "./MissionCard";
import { AdvancedFields, JobFields, MissionFields, RecipeSessions, ResourceFields } from "./MissionParts";
import {
  type AgainRecipe, withAgainRecipe,
  addressKey,
  addressLabel,
  addressOfRow,
  afterOf,
  baseFileOf,
  type CheckpointRule,
  checkpointText,
  jobsOf,
  launchOnly,
  type Mission,
  type MissionAddress,
  type Problem,
  problemsAt,
  type Recipe,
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
  unanswered,
  withRowAddress,
  withRowFor,
  withRowRemoved,
  withRowValue,
  type Picks,
  withAfter,
  withJobAdded,
} from "./draft";
import { launchPage, sessionPage } from "../home/pages";
import { SessionLink } from "./JobTree";

/** How long typing settles before the draft is previewed again. */
export const PREVIEW_AFTER_MS = 400;

type Experiment = Model<"PreviewedExperiment">;
type Change = (change: (mission: Mission) => Mission) => void;

/** The keys of the Advanced part, whose problems are shown under it. */
const YAML_PROBLEM_KEYS = ["project_file", "base", "code_to_run", "code", "code_transfer", "python_packages", "data_sources"];

export function Problems({ problems }: { problems: Problem[] }) {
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

/** What the session's places hold, as their schemas say (`PlaceAddress.field_schema`), by `addressKey`; and the
 * campaign the mission is in (its launches offered first where a checkpoint is chosen). */
interface PlaceKinds {
  schemas: Map<string, Schema>;
  campaign: string | null;
  /** The places the session file leaves to its launch (`ask_at_launch`): each recipe gives them. */
  asked: MissionAddress[];
}

/** A row's value (a vary row's values) as typed; a checkpoint place's chosen too (`ChooseCheckpoint`: a vary
 * row's several, an experiment each). */
function RowValue({ field, row, label, kinds, onValue }: {
  field: RowField; row: Record<string, unknown>; label: string; kinds: PlaceKinds; onValue: (value: unknown) => void;
}) {
  // Drawn again with what was chosen: the box keeps what is typed in it, not what the row holds.
  const [chosen, setChosen] = useState(0);
  const address = addressOfRow(row);
  const checkpoint = address !== null && isCheckpointField(kinds.schemas.get(addressKey(address)));
  const text = field === "vary" ? valuesText(row.values) : valueText(row.value);
  return (
    <>
      <TextInput
        key={chosen}
        size="xs"
        aria-label={label}
        placeholder={field === "vary" ? "1, 2, 3" : "value"}
        defaultValue={text}
        onChange={(event) => {
          const typed = event.currentTarget.value;
          onValue(field === "vary" ? valuesOf(typed) : valueOf(typed));
        }}
      />
      {checkpoint && (
        <ChooseCheckpoint address={label} current={field === "vary" ? "" : text} several={field === "vary"} campaign={kinds.campaign}
          onPick={(texts) => {
            onValue(field === "vary" ? texts : texts[0]);
            setChosen((count) => count + 1);
          }} />
      )}
    </>
  );
}

function Rows({ job, index, field, rows, places, kinds, problems, change }: {
  job: string;
  index: number;
  field: RowField;
  rows: Record<string, unknown>[];
  places: MissionAddress[];
  kinds: PlaceKinds;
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
              <RowValue field={field} row={row} kinds={kinds}
                label={`${what} ${at + 1} of recipe ${index + 1} in ${job}: ${field === "vary" ? "values" : "value"}`}
                onValue={(value) => change((mission) => withRowValue(mission, job, index, field, at, value))} />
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
            {field === "overrides" && typeof row.value === "string" && <ReferenceNote text={row.value} />}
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

function OptionalRows({ job, index, field, rows, places, kinds, problems, change }: {
  job: string;
  index: number;
  field: RowField;
  rows: Record<string, unknown>[];
  places: MissionAddress[];
  kinds: PlaceKinds;
  problems: Problem[];
  change: Change;
}) {
  const [open, setOpen] = useState(rows.length > 0);
  // Its first row added from outside (a place asked at launch answered): shown.
  const any = rows.length > 0;
  useEffect(() => {
    if (any) setOpen(true);
  }, [any]);
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{field === "vary" ? "Vary" : "Overrides"} ({rows.length} configured)</summary>
      <Text size="xs" c="dimmed">
        {field === "vary" ? "An experiment per combination of these values" : "Set in each experiment"}
      </Text>
      <Rows job={job} index={index} field={field} rows={rows} places={places} kinds={kinds} problems={problems} change={change} />
    </details>
  );
}

/** What the session file asks at launch and a recipe does not give yet: each with the two ways to give it,
 * which add its row (a checkpoint place's row has its picker). Nothing when all are given. */
function AskedPlaces({ job, index, recipe, asked, change }: {
  job: string; index: number; recipe: Recipe; asked: MissionAddress[]; change: Change;
}) {
  const left = unanswered(recipe, asked);
  if (left.length === 0) return null;
  return (
    <Alert color="cyan" p="xs" title="Asked at launch by the session file" aria-label={`Asked at launch in recipe ${index + 1} of ${job}`}>
      <Stack gap={4}>
        {left.map((address) => (
          <Group key={addressKey(address)} gap="xs" wrap="nowrap">
            <Text size="xs" ff="monospace" style={{ flex: 1 }}>{addressLabel(address)}</Text>
            {(["overrides", "vary"] as const).map((field) => (
              <Button key={field} size="compact-xs" variant="light" tt="none"
                aria-label={`${field === "vary" ? "Vary" : "Override"} ${addressLabel(address)} in recipe ${index + 1} of ${job}`}
                onClick={() => change((mission) => withRowFor(mission, job, index, field, address))}>
                {field === "vary" ? "Vary it" : "Override it"}
              </Button>
            ))}
          </Group>
        ))}
      </Stack>
    </Alert>
  );
}

function JobForm({ name, mission, slurm, places, kinds, problems, change }: {
  name: string;
  slurm: boolean | null;
  mission: Mission;
  places: MissionAddress[];
  kinds: PlaceKinds;
  problems: Problem[];
  change: Change;
}) {
  const job = jobsOf(mission).find(([found]) => found === name)?.[1] ?? {};
  return (
    <Paper withBorder p="sm" aria-label={`Job ${name}`} data-tone="violet">
      <Stack gap="sm">
        <JobFields name={name} change={change} />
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
              <AskedPlaces job={name} index={index} recipe={recipe} asked={kinds.asked} change={change} />
              <OptionalRows job={name} index={index} field="overrides" rows={rowsOf(recipe, "overrides")} places={places} kinds={kinds} problems={problems} change={change} />
              <OptionalRows job={name} index={index} field="vary" rows={rowsOf(recipe, "vary")} places={places} kinds={kinds} problems={problems} change={change} />
              <Problems problems={problemsAt(problems, ["jobs", name, "recipes", index])} />
            </Stack>
          </Paper>
        ))}
        <Group>
          <Button size="xs" variant="light" tt="none" onClick={() => change((current) => withRecipeAdded(current, name))}>
            Add a recipe to {name}
          </Button>
        </Group>
        {/* What it runs first, then what each experiment of it gets. */}
        <Divider variant="dashed" />
        <ResourceFields name={name} job={job} slurm={slurm} change={change} />
        <Problems problems={problemsAt(problems, ["jobs", name, "per_experiment"], true)} />
      </Stack>
    </Paper>
  );
}

export function experimentColumns() {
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

function Builder({ initial, path: openedPath, sha256, suggestedHost = null, newPathFor, back = null }: {
  initial: Mission;
  /** A new file's way back to the page it was opened from (none: the missions). */
  back?: ReactNode;
  /** The file it was read from; null: a new one. */
  path: string | null;
  /** Where a new one named `name` is saved unless its path is typed (default `missions/<name>.yaml`): the path
   * follows the mission's name until then. */
  newPathFor?: (name: string) => string;
  sha256: string | null;
  /** The host to preview for until one is picked, when the hosts file
   * lists it (an analysis: the host its checkpoints are on). */
  suggestedHost?: string | null;
}) {
  const [mission, setMission] = useState<Mission>(initial);
  // The path typed (an opened file's, its own); none typed: a new file's path follows its name until it is saved.
  const [typedPath, setPath] = useState<string | null>(openedPath);
  const [saved, setSaved] = useState<{ path: string; sha256: string; mission: Mission } | null>(
    openedPath && sha256 ? { path: openedPath, sha256, mission: initial } : null,
  );
  const named = String(mission.name ?? "").trim() || "mission";
  const path = typedPath ?? saved?.path ?? (newPathFor ? newPathFor(named) : `missions/${named}.yaml`);
  const change: Change = (step) => setMission((current) => step(current));
  const choices = useLaunchChoices({ file: openedPath, path, canRemember: saved?.path === path, suggestedHost });
  const { host, hosts, suggestionListed } = choices;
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
  // The same listing the builder's page reads: asked once.
  const campaigns = useDomain("/api/v1/campaigns", {}, { refetchOnWindowFocus: false });
  const kinds = useMemo<PlaceKinds>(() => ({
    schemas: new Map((addresses.data?.places ?? []).filter((place) => place.field_schema)
      .map((place) => [addressKey(place.address), place.field_schema as Schema])),
    campaign: campaignOf(campaigns.data ?? [], path)?.name ?? null,
    asked: (addresses.data?.places ?? []).filter((place) => place.asked).map((place) => place.address),
  }), [addresses.data, campaigns.data, path]);
  const [showMigration, setShowMigration] = useState(false);
  const draft = useMemo(
    () => ({
      // Checked with the files as they are: what is not committed yet matters only to a launch.
      path, mission, host, code_from: "working_tree" as const,
      ...(showMigration ? { preview_data_migration: true } : {}),
    }),
    [path, mission, host, showMigration],
  );
  const settled = useDebounced(draft, PREVIEW_AFTER_MS);
  const preview = useDomainPost("/api/v1/mission-files/preview", settled);
  // What blocks only launching it (its commit) is the mission page's to say.
  const problems = (preview.data?.problems ?? []).filter((problem) => !launchOnly(problem));
  const save = useDomainChange("/api/v1/mission-files");
  // A saved file still named after the mission's earlier name, or after its base session (a draft from a session is
  // saved under that session's name): renaming it to the mission's name is offered (`renameTo`), till declined.
  const [renameTo, setRenameTo] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [keptName, setKeptName] = useState<string | null>(null);
  const unsaved = !saved || saved.path !== path || JSON.stringify(saved.mission) !== JSON.stringify(mission);
  const unplaced = problems.filter((problem) => !problem.location?.path?.length);
  const navigate = useNavigate();
  const onSave = () =>
    save.mutate(
      { path, mission, expected_sha256: saved && saved.path === path ? saved.sha256 : null },
      {
        onSuccess: (written) => {
          // Created: its mission page, where it is launched, in the form's place (back from it: where the form
          // was opened from). An opened file saved stays in the form.
          if (openedPath === null && saved === null) {
            void navigate({ to: "/missions/$", params: { _splat: written.path }, replace: true });
            return;
          }
          setSaved({ path: written.path, sha256: written.sha256, mission });
          const nameNow = String(mission.name ?? "").trim();
          const before = String(saved?.mission.name ?? "").trim();
          const stem = fileName(written.path);
          const afterOldName = before !== nameNow && stem === before;
          const afterSession = baseFile !== null && stem === fileName(baseFile);
          setRenameTo(nameNow && stem !== nameNow && keptName !== written.path && (afterOldName || afterSession) ? nameNow : null);
        },
      },
    );
  return (
    <Stack>
      {/* Back: an opened file to its mission page; a new one to where it was opened from. */}
      <Group>
        {(saved?.path ?? openedPath) ? (
          <ButtonLink to="/missions/$" params={{ _splat: (saved?.path ?? openedPath)! }} variant="subtle" size="xs"
            leftSection={<ActionGlyph action="back" />}>
            Back to its mission page
          </ButtonLink>
        ) : back ?? <BackLink to="/missions" parentNamed>Back to missions</BackLink>}
      </Group>
      <Title order={3}>{openedPath ? <>Mission · <Code fz="inherit">{openedPath}</Code></> : "New mission"}</Title>
      {baseFile && (
        <Text size="sm" c="dimmed">
          from the session file <SessionLink path={baseFile} />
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
        <JobForm key={name} name={name} mission={mission} slurm={slurm} places={places} kinds={kinds} problems={problems} change={change} />
      ))}
      <AdvancedFields mission={mission} change={change} />
      <Problems problems={YAML_PROBLEM_KEYS.flatMap((key) => problemsAt(problems, [key], true))} />
      <Group justify="flex-end" aria-label="Mission form actions">
        <Button leftSection={<ActionGlyph action="save" />} onClick={onSave} loading={save.isPending} disabled={!unsaved}>
          {!saved ? "Create mission" : saved.path !== path ? "Save mission as" : "Save mission"}
        </Button>
      </Group>
      {saved && <SavedMissionYaml path={saved.path} sha256={saved.sha256} />}
      {saved && !unsaved && (
        <Text size="sm" aria-label="Where it is launched">
          Saved as <Code>{saved.path}</Code>. Launch it from{" "}
          <AnchorLink to="/missions/$" params={{ _splat: saved.path }} size="sm">its mission page</AnchorLink>,
          {" "}with the host and the code it runs.
        </Text>
      )}
      {saved && !unsaved && renameTo && (
        <Alert color="blue" variant="light" title="Its file has another name" aria-label="Rename its file">
          <Text size="sm">
            The mission is called <Code>{renameTo}</Code>, its file <Code>{fileName(saved.path)}</Code>
            {baseFile !== null && fileName(saved.path) === fileName(baseFile) ? " (its base session's name)" : " (its earlier name)"}.
            Rename the file to match?
          </Text>
          <Group gap="xs" mt="xs">
            <Button size="xs" onClick={() => setRenaming(true)}>Rename the file…</Button>
            <Button size="xs" variant="default" onClick={() => { setKeptName(saved.path); setRenameTo(null); }}>Keep its name</Button>
          </Group>
        </Alert>
      )}
      {saved && renameTo && (
        <RenameFileDialog path={saved.path} name={renameTo} opened={renaming} onClose={() => setRenaming(false)}
          onRenamed={(renamed) => {
            setRenameTo(null);
            void navigate({ to: "/missions/$", params: { _splat: renamed }, search: { edit: true }, replace: true });
          }} />
      )}
      {/* What the mission makes, apart from the form that says it. */}
      <Paper component="section" withBorder p="md" radius="md" aria-label="Preview" data-tone="primary">
        <Stack gap="sm">
          <Stack gap="xs">
            <Title order={4} data-toned>Preview</Title>
            <Text size="sm" c="dimmed">
              Checked as a launch on this host would check it, with your files as they are (what is not committed included).
            </Text>
            <HostChoice choices={choices} label="Preview host" />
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
            {suggestedHost !== null && hosts.data && !suggestionListed && !choices.hostPicked && (
              <Text size="xs" c="yellow.8">
                Its checkpoints were written on host <Code>{suggestedHost}</Code>, which the hosts file no longer lists.
              </Text>
            )}
          </Stack>
          <Title order={5}>
            Experiments preview{" "}
            <Badge variant="light" tt="none">
              {plural(preview.data?.experiments.length ?? 0, "experiment")}
            </Badge>
          </Title>
          {preview.error && <ErrorPanel error={preview.error} title="Preview failed" />}
          <Problems problems={unplaced} />
          <DataTable rows={preview.data?.experiments ?? []} columns={experimentColumns()} rowKey={(row) => row.name} label="Experiments" empty="No experiments to preview" maxHeight={LONG_LIST_HEIGHT} />
        </Stack>
      </Paper>
    </Stack>
  );
}

/** A new mission file that starts as the session file `from` runs alone,
 * or (`analyse`, `picks`) analyses those checkpoints of that mission, or
 * (`analyse`, `rule`, `experiments`) those a rule chooses, the rule kept. */
/** Where a new mission's builder was opened from, when not a launch's run tree: the session file
 * `from` (its page), its campaign (building one of the campaign's sessions), or its generated mission's page. */
export type OpenedFrom = "session" | "campaign" | "mission";

export function NewMissionFilePage({ from, analyse, picks, rule, experiments, afterIt, host, openedFrom }: {
  from: string; analyse?: string; picks?: Picks | null; rule?: CheckpointRule | null; experiments?: string[];
  afterIt?: boolean; host?: string; openedFrom?: OpenedFrom;
}) {
  if (analyse !== undefined && afterIt) return <NewAnalysisAfterPage from={from} mission={analyse} host={host ?? null} />;
  if (analyse !== undefined && rule !== undefined) {
    return <NewAnalysisByRulePage from={from} mission={analyse} rule={rule} experiments={experiments ?? []} host={host ?? null} />;
  }
  if (analyse !== undefined) return <NewAnalysisPage from={from} mission={analyse} picks={picks ?? null} host={host ?? null} />;
  return <NewDraftPage from={from} openedFrom={openedFrom ?? "session"} />;
}

/** The way back from a new mission's builder to the page it was opened from: the page of the launch it
 * analyses (`analysed`; its run tree), else as `openedFrom` says. */
function OpenedFromLink({ analysed, from, openedFrom, campaigns }: {
  analysed: string | null; from: string; openedFrom: OpenedFrom; campaigns: Model<"CampaignView">[];
}) {
  if (analysed !== null) {
    return <BackLink {...launchPage(analysed)}>Back to launch {analysed}</BackLink>;
  }
  const campaign = campaignOf(campaigns, from);
  if (openedFrom === "campaign" && campaign) {
    return <BackLink to="/campaigns/$campaign" params={{ campaign: campaign.name }}>Back to campaign {campaign.name}</BackLink>;
  }
  if (openedFrom === "mission") {
    return <BackLink to="/missions/$" params={{ _splat: from }}>Back to its generated mission</BackLink>;
  }
  return <BackLink {...sessionPage(from)}>Back to session {from.replace(/^.*\//, "").replace(/\.ya?ml$/, "")}</BackLink>;
}

/** The builder on a new mission file drafted from the session file `from`,
 * saved by default in the missions folder of that session's campaign (a
 * campaign's session runs only from its own campaign's mission files); an
 * analysis of the launch `analysed`, in its `launch-analysis/` folder, a file
 * of its own named by when it was opened. */
function NewFileBuilder({ initial, from, suggestedHost = null, analysed = null, openedFrom = "session" }: {
  initial: Mission; from: string; suggestedHost?: string | null; analysed?: string | null; openedFrom?: OpenedFrom;
}) {
  const campaigns = useDomain("/api/v1/campaigns", {}, { refetchOnWindowFocus: false });
  const [openedAt] = useState(() => new Date());
  return (
    <Loading query={campaigns}>
      {(known) => (
        <Builder initial={initial} path={null} sha256={null} suggestedHost={suggestedHost}
          back={<OpenedFromLink analysed={analysed} from={from} openedFrom={openedFrom} campaigns={known} />}
          newPathFor={(name) => analysed === null ? newMissionPath(known, from, name)
            : newAnalysisMissionPath(known, from, name, analysed, openedAt)} />
      )}
    </Loading>
  );
}

/** A new mission file from the session `from`, running it alone. */
function NewDraftPage({ from, openedFrom }: { from: string; openedFrom: OpenedFrom }) {
  const draft = useDomain("/api/v1/mission-draft/{path}", { params: { path: { path: from } } }, { refetchOnWindowFocus: false });
  return <Loading query={draft}>{(data) => <NewFileBuilder initial={data} from={from} openedFrom={openedFrom} />}</Loading>;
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
    <Loading query={draft}>{(data) => <NewFileBuilder initial={data} from={from} suggestedHost={host} analysed={mission} />}</Loading>
  );
}

/** A new analysis of the checkpoints of `mission` that `rule` chooses (of
 * `experiments`; none: every one), the rule kept in its `from_mission`. */
function NewAnalysisByRulePage({ from, mission, rule, experiments, host }: {
  from: string; mission: string; rule: CheckpointRule | null; experiments: string[]; host: string | null;
}) {
  const draft = useDomainPost("/api/v1/mission-draft/analysis-by-rule",
    rule ? { session_file: from, mission, rule: { ...rule }, experiments } : null);
  if (!rule) {
    return (
      <Alert color="red" title="Could not read the rule">
        Give the rule again on <AnchorLink {...launchPage(mission)}>the launch's page</AnchorLink>.
      </Alert>
    );
  }
  return (
    <Loading query={draft}>{(data) => <NewFileBuilder initial={data} from={from} suggestedHost={host} analysed={mission} />}</Loading>
  );
}

function NewAnalysisPage({ from, mission, picks, host }: { from: string; mission: string; picks: Picks | null; host: string | null }) {
  const draft = useDomainPost("/api/v1/mission-draft/analysis", picks ? { session_file: from, mission, picks } : null);
  if (!picks) {
    return (
      <Alert color="red" title="Could not read the selected checkpoints">
        Select them again on <AnchorLink {...launchPage(mission)}>the launch's page</AnchorLink>.
      </Alert>
    );
  }
  return (
    <Loading query={draft}>{(data) => <NewFileBuilder initial={data} from={from} suggestedHost={host} analysed={mission} />}</Loading>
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
      <AnchorLink {...launchPage(String(id))} ff="monospace" size="xs">
        {String(id)}
      </AnchorLink>
      <Text size="xs">
        {Array.isArray(experiments) && experiments.length ? experiments.join(", ") : "every experiment"} · checkpoint{" "}
        {checkpointText(checkpoint)}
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

/** The builder on the mission file at `path`; `again`: with that recipe added (not saved until the reader saves). */
export function MissionFilePage({ path, again }: { path: string; again?: AgainRecipe }) {
  const file = useDomain("/api/v1/mission-files/{path}", { params: { path: { path } } }, { refetchOnWindowFocus: false });
  return (
    <Loading query={file}>
      {(data) => data.generated_from
        ? <GeneratedNotEdited session={data.generated_from} />
        : <Builder key={path} initial={again ? withAgainRecipe(data.mission, again) : data.mission} path={data.path} sha256={data.sha256} />}
    </Loading>
  );
}

/** A generated mission file is not edited: naavik generates it from its session file at each launch. */
function GeneratedNotEdited({ session }: { session: string }) {
  return (
    <Alert color="violet" title="A generated mission file is not edited" aria-label="Generated mission file">
      <Stack gap="xs">
        <Text size="sm">
          naavik generates it from the session file <SessionLink path={session} /> each time it is launched by itself. Edit
          the session file, or save it as a mission file of its own to add recipes, overrides and the values to vary.
        </Text>
        <Group gap="xs">
          <ButtonLink to="/configs/$" params={{ _splat: session }} size="xs" variant="light">Edit session file</ButtonLink>
          <ButtonLink to="/missions/new" search={{ from: session, openedFrom: "mission" }} size="xs">Save as a mission file</ButtonLink>
          <ButtonLink to="/missions/$" params={{ _splat: session }} size="xs" variant="subtle" leftSection={<ActionGlyph action="back" />}>
            Back to its mission page
          </ButtonLink>
        </Group>
      </Stack>
    </Alert>
  );
}

/** Paths, a week at a time, pinned ones first (a line below them), each shown by `item` with its pin. */
function RecentPaths({ paths, label, item }: { paths: string[]; label: string; item: (path: string, pin: React.ReactNode) => React.ReactNode }) {
  const times = useFileTimes();
  const pins = usePinnedFiles();
  const { shown, pinned, older, showOlder } = useRecent(paths, times, pins.isPinned);
  return (
    <Stack gap="xs" aria-label={label}>
      <PinnedFirst items={shown} pinned={pinned}>{(path) => item(path, <PinFile path={path} pins={pins} />)}</PinnedFirst>
      {pins.error && <Text size="xs" c="red">This browser could not save the pinned files.</Text>}
      <LoadOlder older={older} onClick={showOlder} />
    </Stack>
  );
}

/** Files launched from that are no longer the repository's mission files (regular or generated):
 * each with its launches in short. */
function GoneLaunchedFiles({ missionFiles }: { missionFiles: string[] }) {
  const launched = useLaunchedFiles();
  const known = new Set(missionFiles);
  const gone = launched.items.filter((item) => !known.has(item.path));
  if (gone.length === 0) return null;
  const title = "Launched from files no longer in the repository";
  return (
    <Stack gap={4} aria-label={title}>
      <Title order={5}>{title}</Title>
      {gone.map((item) => (
        <Group key={item.path} gap="xs" wrap="nowrap">
          <Code fz="sm">{item.path}</Code>
          <LaunchesInShort launched={item} />
        </Group>
      ))}
    </Stack>
  );
}

export function MissionFilesPage() {
  const files = useDomain("/api/v1/mission-files", {});
  const sessions = useDomain("/api/v1/configs", {});
  const graph = useDomain("/api/v1/config-graph", {});
  const launched = useLaunchedFiles();
  return (
    <Stack>
      <Title order={3}>Missions</Title>
      <Text size="sm" c="dimmed">
        A mission is a mission file and every launch of it: open one to see what it runs and its launches, or start
        one from a session file and add recipes, overrides and the values to vary.
      </Text>
      <Loading query={files}>
        {(data) => {
          // Regular and generated mission files, one list: a generated one is named by its session file.
          const generated = new Set(data.generated_mission_files);
          const all = [...data.items, ...data.generated_mission_files];
          return all.length === 0 ? (
            <Text size="sm" c="dimmed" aria-label="Missions">
              No mission files in the repository
            </Text>
          ) : (
            <RecentPaths paths={all} label="Missions" item={(path, pin) => (
              <MissionCard key={path} path={path} name={missionNameOf(path, graph.data?.files ?? [])}
                generated={generated.has(path)} pin={pin}
                runs={[...new Set((graph.data?.references ?? []).filter((item) => item.source === path && item.relation === "runs")
                  .map((item) => item.target))].sort()}
                modified={graph.data?.files.find((file) => file.path === path)?.modified}
                launched={launched.byPath.get(path)} />
            )} />
          );
        }}
      </Loading>
      {files.data && <GoneLaunchedFiles missionFiles={[...files.data.items, ...files.data.generated_mission_files]} />}
      <Title order={5}>New from a session file</Title>
      <Loading query={sessions}>
        {(data) => (
          <RecentPaths paths={data.map((file) => file.path)} label="Start from a session file" item={(path, pin) => (
            <Group key={path} gap={4} wrap="nowrap">
              {pin}
              <AnchorLink to="/missions/new" search={{ from: path }} ff="monospace" size="sm">{path}</AnchorLink>
            </Group>
          )} />
        )}
      </Loading>
    </Stack>
  );
}
