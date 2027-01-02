/** Launch a session, in one box: what it runs with (host, GPUs, walltime,
 * the code, a note), then, previewed, what launching that would do, and
 * Launch, which runs it as shown and is followed there. An analysis session
 * launched on a launch's checkpoints (`LaunchAnalysis`) is the same box:
 * what it analyses is one more choice of that launch of its mission, and
 * so are its overrides and the values it varies (an experiment per
 * combination of them, of each checkpoint). */

import { ActionIcon, Alert, Button, Checkbox, Divider, Group, Modal, NumberInput, Select, Stack, Text, TextInput, Tooltip } from "@mantine/core";
import { type ReactNode, useEffect, useMemo, useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { type OperationRequest, useDomain, useDomainPost } from "../../api/hooks";
import type { Model } from "../../api/models";
import { useDebounced } from "../../ui/debounce";
import { WalltimeInput } from "../../ui/DurationInputs";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { Loading } from "../../ui/Loading";
import { addressOf, nodeOf, scalarOf, type Schema, segmentsOf, stillAsked, yamlOf } from "../configs/session";
import { kindOfField } from "../configs/typedValue";
import { ValueField } from "../configs/ValueField";
import { addressLabel, addressOfRow, DEFAULT_CHECKPOINT_INTO, type Mission, type MissionAddress, placeKey, type Recipe, recipesOf, jobsOf, rowsOf, isGiven, selectionRulesOf, unanswered } from "../missions/draft";
import { Combinations } from "../missions/Combinations";
import { OptionalRows, placeKinds } from "../missions/RecipeRows";
import { OperationPanel } from "../operations/OperationPanel";
import { PreparedConfirm, PreparedPlan, usePrepared } from "../operations/prepared";
import { keepChoices, type KeptLaunchChoices, type LaunchChoices, NO_CHOICES, readChoices } from "./launchChoices";

type Edit = OperationRequest<"launch">["edit"];
/** What a launch of the box runs: the edit, and whatever else of the launch's request says what its experiments
 * are (its overrides, the values it varies and which combinations of them run, what it analyses). One description, sent as it is both to the check
 * made before (`/session-edits/launch-check`) and to the launch itself: what is checked is what is launched. */
type Launched = Pick<OperationRequest<"launch">, "edit" | "analysed" | "overrides" | "vary" | "selection_rules">;
/** What a launch of an analysis session analyses: checkpoints of a launch. */
export type Analysed = NonNullable<OperationRequest<"launch">["analysed"]>;

/** What makes the box an analysis's. */
interface OfAnalysis {
  analysed: Analysed;
  /** The host suggested where none is remembered (the analysed launch's); null: none. */
  suggestedHost: string | null;
  /** What to do instead on a host that takes no session by itself. */
  whenRefused: ReactNode;
}

type Defaults = Model<"LaunchDefaults">;

/** The code a launch can run, as `--code-from` names it. */
export const CODE = { commit: "the commit", working_tree: "the working tree, as a snapshot" } as const;
/** The engine options a launch (and a mission) may set, by their names in words. */
export const ENGINE_LABELS: Record<string, string> = {
  "--heartbeat-timeout": "Heartbeat timeout",
  "--stop-sync-grace-period": "Stop sync grace period",
  "--stop-sync-poll-interval": "Stop sync poll interval",
  "--process_timeout_on_join": "Process join timeout",
};

export function engineError(option: string, value: string | number): string | undefined {
  if (value === "") return;
  if (!Number.isFinite(Number(value)) || Number(value) < 0) return "Enter a finite, non-negative number.";
  if (option === "--stop-sync-poll-interval" && Number(value) === 0) return "Enter a number greater than zero.";
}

const HOST_FROM = { chosen: "", project: "the project file's earlier quick_run_defaults", hosts_file: "the hosts file's default" } as const;

/** The GPUs where no number is chosen: the project's earlier one, or the
 * host's whole pool. */
function gpusOf(defaults: Defaults): string {
  return defaults.gpus !== null ? String(defaults.gpus) : `the host's pool (${defaults.gpu_pool ?? "none"})`;
}

/** How long the GPUs or host chosen rest before the session is checked against them. */
const CHECK_AFTER_MS = 300;

/** Where a value comes from, under its field: chosen here (and what it
 * would be otherwise), else who says it. */
function source(chosen: boolean, otherwise: string, from: string): string {
  return chosen ? `chosen here; otherwise ${otherwise}` : from;
}

/** What a launch runs with, and Preview, which asks what launching with them would do (`onPreview`); `previewed`:
 * asked before, so it asks again; `onChanged`: a choice was changed. */
function Choices({ repository, session, launched, analysis, missing = [], unfinished = [], onPreview, previewed, onChanged }: {
  repository: string;
  session: string;
  /** What is launched: what its GPUs are checked against. */
  launched: Launched;
  analysis?: OfAnalysis;
  /** The places asked at launch with no value yet: nothing is previewed until each has one. */
  missing?: string[];
  /** The places rows of it name and give no value yet. */
  unfinished?: string[];
  onPreview: (choices: LaunchChoices, note: string | null, engineOptions: string[]) => void;
  previewed: boolean;
  onChanged: () => void;
}) {
  const hosts = useDomain("/api/v1/hosts", {});
  const [kept] = useState(() => readChoices(repository));
  const { engine: keptEngine, ...keptChoices } = kept ?? NO_CHOICES;
  const [choices, setChoices] = useState<LaunchChoices>(
    kept === null && analysis?.suggestedHost ? { ...keptChoices, host: analysis.suggestedHost } : keptChoices);
  const [remember, setRemember] = useState(kept !== null);
  const [note, setNote] = useState("");
  const [engine, setEngine] = useState<Record<string, string | number>>(keptEngine);
  const change = (part: Partial<LaunchChoices>) => {
    setChoices((current) => ({ ...current, ...part }));
    onChanged();
  };
  const names = hosts.data?.items.map((item) => item.name);
  // A host kept from before that the hosts file no longer lists.
  const gone = names && choices.host !== null && !names.includes(choices.host) ? choices.host : null;
  const chosen = { ...choices, host: gone ? null : choices.host };
  // What this launch runs with where nothing is chosen, on the host chosen.
  const found = useDomain("/api/v1/launch-defaults/{path}",
    { params: { path: { path: session }, query: chosen.host ? { host: chosen.host } : {} } }, { enabled: !hosts.isPending });
  const defaults = found.data;
  // What is launched against the GPUs it would get there, as the launch checks it: asked once what is launched
  // (by what it says: a row is typed a letter at a time) and where have rested.
  const { edit } = launched;
  const said = JSON.stringify(launched);
  const [checkedSaid, checkedHost, checkedGpus] = [
    useDebounced(said, CHECK_AFTER_MS), useDebounced(chosen.host, CHECK_AFTER_MS), useDebounced(chosen.gpus, CHECK_AFTER_MS)];
  const checkedLaunched = useMemo(() => JSON.parse(checkedSaid) as Launched, [checkedSaid]);
  const checked = useDomainPost("/api/v1/session-edits/launch-check",
    edit && !hosts.isPending ? { ...checkedLaunched, host: checkedHost, gpus: checkedGpus } : null);
  const unsettled = checkedSaid !== said || checkedHost !== chosen.host || checkedGpus !== chosen.gpus
    || checked.isPlaceholderData || checked.isFetching;
  // A check that failed refuses nothing (the launch checks again); an earlier answer is not this one's.
  const gpuProblems = checked.error ? [] : checked.data?.problems ?? [];
  const needed = checked.error ? 0 : checked.data?.gpus_needed ?? 0;
  // An analysis runs an experiment per checkpoint: where nothing says its GPUs (they would each hold the host's
  // whole pool, one after another), each is given what the session needs, so they run side by side. Chosen here
  // once, as any choice: it is shown, and changed like one.
  const [gpusSuggested, setGpusSuggested] = useState(false);
  useEffect(() => {
    if (!analysis || gpusSuggested || kept !== null || needed <= 0 || defaults?.gpus !== null) return;
    setGpusSuggested(true);
    setChoices((current) => (current.gpus === null ? { ...current, gpus: needed } : current));
  }, [analysis, gpusSuggested, kept, needed, defaults]);
  const engineFields = Object.entries(defaults?.engine_options ?? {});
  const invalidEngine = Object.entries(engine).some(([option, value]) => engineError(option, value));
  const pending = found.error ? "not known" : "reading…";
  const gpus = defaults ? gpusOf(defaults) : pending;
  const walltime = defaults ? defaults.walltime ?? "no limit" : pending;
  const code = defaults ? CODE[defaults.code_from] : pending;
  const projects = (set: boolean) => (set ? "the project file's earlier quick_run_defaults" : "naavik sets none");
  return (
    <Stack gap="sm">
      {hosts.error && <ErrorPanel error={hosts.error} title="Could not read hosts" />}
      {found.error && <ErrorPanel error={found.error} title="Could not read launch defaults" />}
      {gone && (
        <Alert color="yellow" p="xs">The remembered host {gone} is no longer in the hosts file; the default host is used unless you pick one.</Alert>
      )}
      {defaults?.refused && (
        <Alert color="yellow" title="This host needs a mission file">
          <Text size="sm" style={{ whiteSpace: "pre-wrap" }}>{defaults.refused}</Text>
          {analysis ? analysis.whenRefused : <Text size="sm">Use New mission from it to create one.</Text>}
        </Alert>
      )}
      <Select label="Host" placeholder={defaults?.host ?? pending} clearable searchable
        description={chosen.host ? undefined : defaults && HOST_FROM[defaults.host_from]} inputWrapperOrder={["label", "input", "description"]} data={names ?? (choices.host ? [choices.host] : [])}
        value={chosen.host} onChange={(host) => change({ host })} />
      <NumberInput label="GPUs" placeholder={gpus}
          description={defaults && `${source(chosen.gpus !== null, gpus, defaults.gpus === null ? "all of it is held until the session ends" : projects(true))}${
            needed > 0 ? `. The session needs ${needed} GPU${needed === 1 ? "" : "s"}: its device, and one per process of an nccl ddp.` : ""}`}
          error={gpuProblems.length > 0 && <Stack gap={2}>{gpuProblems.map((problem) => <Text key={problem} size="xs" inherit>{problem}</Text>)}</Stack>}
          inputWrapperOrder={["label", "input", "description", "error"]} min={0} allowDecimal={false} allowNegative={false}
          value={chosen.gpus ?? ""} onChange={(value) => change({ gpus: typeof value === "number" ? value : null })} />
      <WalltimeInput label="Time limit" unlimited={walltime}
        description={defaults && `The longest it may run. ${source(chosen.walltime !== null, walltime, projects(defaults.walltime !== null))}`}
        value={chosen.walltime} onChange={(value) => change({ walltime: value ?? null })} />
      <Select label="Code" placeholder={code} clearable value={chosen.code_from}
        description={defaults && source(chosen.code_from !== null, code, "code_to_run of the project, unless the host still says it")} inputWrapperOrder={["label", "input", "description"]}
        data={Object.entries(CODE).map(([value, label]) => ({ value, label }))}
        onChange={(value) => change({ code_from: value as LaunchChoices["code_from"] })} />
      {defaults && (
        <Text size="xs" c="dimmed">
          Also: {defaults.cpus === null ? "CPUs no limit" : `${defaults.cpus} CPUs`}, {defaults.memory === null ? "memory no limit" : `${defaults.memory} memory`}
        </Text>
      )}
      {engineFields.length > 0 && <details>
        <summary>Engine parameters</summary>
        <Stack gap="xs" mt="xs">
          {engineFields.map(([option, fallback]) => (
            <NumberInput key={option} label={ENGINE_LABELS[option] ?? option} description="Seconds"
              placeholder={String(fallback)} value={engine[option] ?? ""} clampBehavior="none"
              error={engineError(option, engine[option] ?? "")}
              onChange={(value) => {
                setEngine((current) => ({ ...current, [option]: value }));
                onChanged();
              }} />
          ))}
        </Stack>
      </details>}
      {checked.error && (
        <Text size="xs" c="dimmed">The GPUs could not be checked against the session ({checked.error.message}); the launch checks them.</Text>
      )}
      <TextInput label="Note" placeholder="what this launch is for" value={note} onChange={(event) => {
        setNote(event.currentTarget.value);
        onChanged();
      }} />
      <Checkbox label="Build a fresh environment" checked={chosen.fresh_env} onChange={(event) => change({ fresh_env: event.currentTarget.checked })} />
      <Checkbox label="Remember these choices" description="for the next launch, in this browser (engine parameters too; not the note)" checked={remember}
        onChange={(event) => setRemember(event.currentTarget.checked)} />
      <Group justify="flex-end">
        {missing.length > 0 ? <Text size="xs" c="dimmed" role="status">Give {missing.join(", ")} first: the session asks {missing.length === 1 ? "it" : "them"} at launch</Text>
          : unfinished.length > 0 && <Text size="xs" c="dimmed" role="status">Give {unfinished.join(", ")} a value first, or remove the row</Text>}
        {/* A remembered host is checked against the hosts file first. */}
        {/* GPUs that do not fit the session are refused here, as the launch would refuse them. */}
        <Button variant={previewed ? "default" : "filled"} disabled={missing.length > 0 || unfinished.length > 0 || hosts.isPending || Boolean(defaults?.refused) || invalidEngine || gpuProblems.length > 0 || (edit !== null && edit !== undefined && unsettled)}
          onClick={() => {
          // Only the options the framework lists: one it no longer takes is neither sent nor kept.
          const chosenEngine = Object.fromEntries(engineFields.flatMap(([option]) =>
            engine[option] === undefined || engine[option] === "" ? [] : [[option, Number(engine[option])]]));
          const kept: KeptLaunchChoices = { ...chosen, engine: chosenEngine };
          keepChoices(repository, remember ? kept : null);
          const engineOptions = Object.entries(chosenEngine).map(([option, value]) => `${option}=${value}`);
          onPreview(chosen, note.trim() || null, engineOptions);
        }}>
          {previewed ? "Preview again" : "Preview"}
        </Button>
      </Group>
    </Stack>
  );
}

/** A place the session leaves to its launch: its override path, and the schema of the value there. */
interface AskedPlace {
  path: string;
  schema: Schema | undefined;
}

/** The job of the mission generated from a session file, whose one recipe a launch's rows are of. */
const ROWS_JOB = "run";
/** That mission with no row yet: only what the rows' forms change of it (`RecipeRows`). */
const NO_ROWS: Mission = { jobs: { [ROWS_JOB]: { recipes: [{}] } } };
const recipeOf = (rows: Mission): Recipe => recipesOf(jobsOf(rows)[0]?.[1] ?? {})[0] ?? {};
/** The rows of `field` that name a place (one with no address picked yet says nothing). */
const said = (rows: Mission, field: "overrides" | "vary") => rowsOf(recipeOf(rows), field).filter((row) => addressOfRow(row) !== null);

/** An analysis's overrides and the values it varies, as a mission file's recipe has them: the same rows as the
 * mission builder's, of the session's places. */
function AnalysisRows({ session, rows, onRows }: { session: string; rows: Mission; onRows: (change: (rows: Mission) => Mission) => void }) {
  const addresses = useDomain("/api/v1/session-addresses/{path}", { params: { path: { path: session } } }, { enabled: session !== "" });
  const places = useMemo(() => (addresses.data?.places ?? []).map((place) => place.address), [addresses.data]);
  const kinds = useMemo(() => placeKinds(addresses.data?.places ?? [], null), [addresses.data]);
  return (
    <Stack gap={4} aria-label="Overrides and values to vary">
      {(["overrides", "vary"] as const).map((field) => (
        <OptionalRows key={field} job={ROWS_JOB} index={0} field={field} rows={rowsOf(recipeOf(rows), field)} places={places} kinds={kinds}
          problems={[]} change={onRows} plain />
      ))}
      <Combinations job={ROWS_JOB} index={0} recipe={recipeOf(rows)} change={onRows} plain />
    </Stack>
  );
}

/** The places of the session `edit` makes that are still left to the launch (`ask_at_launch`): those its file
 * asks and the edit does not give, and those the edit itself leaves asked. An analysis is given where its
 * checkpoint goes by what it analyses, and a place one of its `rows` names (an override, a vary) by that row. */
function useAsked(edit: Edit, analysis: boolean, rows: Mission): AskedPlace[] {
  const base = edit?.base_file ?? "";
  const addresses = useDomain("/api/v1/session-addresses/{path}", { params: { path: { path: base } } }, { enabled: base !== "" });
  return useMemo(() => {
    const overrides = edit?.overrides ?? [];
    const places = addresses.data?.places ?? [];
    const schemas = new Map(places.map((place) => [addressOf(place.at), place.field_schema as Schema | undefined]));
    const left = new Set(unanswered(recipeOf(rows), places.map((place) => place.address as MissionAddress)).map(placeKey));
    const written = places
      .filter((place) => place.asked && left.has(placeKey(place.address))
        && !(analysis && placeKey(place.address) === placeKey(DEFAULT_CHECKPOINT_INTO)))
      .map((place) => addressOf(place.at));
    return [...new Set(stillAsked(written, overrides))].map((path) => ({ path, schema: schemas.get(path) }));
  }, [edit, analysis, rows, addresses.data]);
}

/** A value for each place asked at launch, entered as its field is in the session's form. */
function AskedValues({ asked, values, onValue }: {
  asked: AskedPlace[]; values: Record<string, unknown>; onValue: (path: string, value: unknown) => void;
}) {
  if (asked.length === 0) return null;
  return (
    <Stack gap="xs" aria-label="Asked at launch">
      <Text size="sm" fw={600}>Asked at launch by the session</Text>
      {asked.map(({ path, schema }) => (
        <Stack key={path} gap={2}>
          <Text size="sm" ff="monospace">{path}</Text>
          {/* Its own fields say what it means themselves. */}
          {schema?.description && !kindOfField(schema).fields && <Text size="xs" c="dimmed">{schema.description}</Text>}
          <ValueField label={path} name={String(segmentsOf(path).at(-1) ?? "")} schema={schema} value={values[path]}
            onValue={(value) => onValue(path, value)} />
        </Stack>
      ))}
    </Stack>
  );
}

/** `edit` with each asked place given the value entered for it. */
function answered(edit: Edit, asked: AskedPlace[], values: Record<string, unknown>): Edit {
  if (!edit || asked.length === 0) return edit;
  const paths = new Set(asked.map((place) => place.path));
  const answers = asked.filter(({ path }) => values[path] !== undefined).map(({ path, schema }) => {
    const scalar = scalarOf(values[path]);
    if (!scalar) return { path, value_yaml: yamlOf(nodeOf(values[path])) };
    // `3` (and `.inf`) of a field of numbers is one of its kind.
    const number = kindOfField(schema).tag === "float" && scalar.tag !== "null";
    return { path, value: number ? { ...scalar, tag: "float" as const } : scalar };
  });
  return { ...edit, overrides: [...(edit.overrides ?? []).filter((override) => !paths.has(override.path)), ...answers] };
}

/** The box's content: the choices; once previewed, what launching with them would do; Launch, which runs it as
 * shown; then the launch as it goes, in the same place. A choice changed since the preview holds Launch back until
 * it is previewed again. */
function Launching({ repository, edit, analysis, onClose }: { repository: string; edit: Edit; analysis?: OfAnalysis; onClose: () => void }) {
  const plan = usePrepared("launch");
  // What was last previewed, and whether a choice changed since.
  const [request, setRequest] = useState<OperationRequest<"launch"> | null>(null);
  const [stale, setStale] = useState(false);
  // What it started: the launch, or first the download of data this machine lacks.
  const [started, setStarted] = useState<{ operation: string; fetched: boolean } | null>(null);
  // What the session leaves to its launch, given here: part of what is launched.
  // An analysis's overrides and the values it varies: rows of its launch's one recipe.
  const [rows, setRows] = useState<Mission>(NO_ROWS);
  const asked = useAsked(edit, analysis !== undefined, rows);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const launched = useMemo<Launched>(() => {
    const given = (field: "overrides" | "vary") => said(rows, field).filter((row) => isGiven(row, field));
    const [overrides, vary, rules] = [given("overrides"), given("vary"), selectionRulesOf(recipeOf(rows))];
    return { edit: answered(edit, asked, values), ...(analysis ? { analysed: analysis.analysed } : {}),
      ...(overrides.length ? { overrides } : {}), ...(vary.length ? { vary } : {}),
      ...(rules ? { selection_rules: rules } : {}) };
  }, [edit, asked, values, analysis, rows]);
  const missing = asked.filter(({ path }) => values[path] === undefined).map(({ path }) => path);
  const unfinished = (["overrides", "vary"] as const).flatMap((field) => said(rows, field).filter((row) => !isGiven(row, field)))
    .map((row) => addressLabel(addressOfRow(row)!)).filter((label) => !missing.includes(label));
  const close = <Button variant="default" onClick={onClose}>Close</Button>;
  if (started && !started.fetched) {
    return (
      <Stack gap="sm">
        <OperationPanel operation={started.operation} />
        <Group justify="flex-end">{close}</Group>
      </Stack>
    );
  }
  const waiting = request === null ? "Preview first" : plan.preparing ? "Working out what it would do…" : "It cannot be launched as it is";
  return (
    <Stack gap="sm">
      <AskedValues asked={asked} values={values} onValue={(path, value) => {
        setValues((current) => ({ ...current, [path]: value }));
        setStale(true);
      }} />
      {analysis && (
        <AnalysisRows session={edit?.base_file ?? ""} rows={rows} onRows={(change) => {
          setRows(change);
          setStale(true);
        }} />
      )}
      <Choices repository={repository} session={edit?.base_file ?? ""} launched={launched} analysis={analysis} previewed={request !== null} onChanged={() => setStale(true)}
        missing={missing} unfinished={unfinished}
        onPreview={(choices, note, engineOptions) => {
          const asked = { ...launched, ...choices, note, ...(engineOptions.length ? { engine_options: engineOptions } : {}) };
          setRequest(asked);
          setStale(false);
          setStarted(null);
          plan.ask(asked);
        }} />
      {request !== null && (
        <>
          <Divider />
          <Stack gap="xs" aria-label="Launch plan" style={stale ? { opacity: 0.5 } : undefined}>
            {started ? (
              // The download, followed here; done, what launching would do is worked out again.
              <OperationPanel operation={started.operation} onSucceeded={() => {
                setStarted(null);
                plan.ask(request);
              }} />
            ) : (
              <>
                {plan.preparing && <Text size="sm" c="dimmed">Working out what it would do…</Text>}
                <PreparedPlan state={plan} />
              </>
            )}
          </Stack>
        </>
      )}
      <Group justify="flex-end">
        {close}
        {!started && (
          <PreparedConfirm state={plan} label="Launch" waiting={waiting} held={stale && request !== null ? "The choices changed: preview again" : undefined}
            onStarted={(operation, fetched) => setStarted({ operation, fetched })} />
        )}
      </Group>
    </Stack>
  );
}

export function LaunchSession({ edit, disabled = false, iconOnly = false }: { edit: Edit; disabled?: boolean; iconOnly?: boolean }) {
  const meta = useDomain("/api/v1/meta", {}, { staleTime: Infinity });
  const [asking, setAsking] = useState(false);
  return (
    <>
      {iconOnly ? (
        <Tooltip label="Launch">
          <ActionIcon variant="filled" size="sm" aria-label="Launch" disabled={disabled || !meta.data}
            onClick={() => setAsking(true)}><ActionGlyph action="launch" size={16} /></ActionIcon>
        </Tooltip>
      ) : (
        <Button variant="filled" size="compact-xs" leftSection={<ActionGlyph action="launch" />} disabled={disabled || !meta.data} onClick={() => setAsking(true)}>
          Launch
        </Button>
      )}
      <Modal opened={asking} onClose={() => setAsking(false)} title="Launch with" size="lg" overlayProps={{ blur: 2 }}>
        <Launching repository={meta.data?.repository ?? ""} edit={edit} onClose={() => setAsking(false)} />
      </Modal>
    </>
  );
}

/** The box for an analysis of a launch's checkpoints with the analysis session file `session`: a launch of that
 * session file's own mission (the one generated from it), so each analysis with it is one more launch of the same
 * mission, with what it analyses (`analysed`) among its choices. Shown while `analysed` is given. */
export function LaunchAnalysis({ session, analysed, title, suggestedHost, whenRefused, onClose }: {
  session: string;
  /** null: closed. */
  analysed: Analysed | null;
  title: string;
  suggestedHost: string | null;
  whenRefused: ReactNode;
  onClose: () => void;
}) {
  const meta = useDomain("/api/v1/meta", {}, { staleTime: Infinity });
  const opened = analysed !== null;
  const view = useDomain("/api/v1/configs/{path}", { params: { path: { path: session } } },
    { enabled: opened, refetchOnWindowFocus: false });
  return (
    <Modal opened={opened} onClose={onClose} title={title} size="lg" overlayProps={{ blur: 2 }}>
      {opened && (
        <Loading query={view}>
          {(data) => (
            <Launching repository={meta.data?.repository ?? ""} analysis={{ analysed, suggestedHost, whenRefused }} onClose={onClose}
              edit={{ base_file: data.path, sources: data.sources.map(({ path, sha256 }) => ({ path, sha256 })), overrides: [] }} />
          )}
        </Loading>
      )}
    </Modal>
  );
}
