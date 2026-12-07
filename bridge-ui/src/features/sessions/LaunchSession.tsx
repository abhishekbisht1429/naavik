/** Launch a session: first asked what it runs with (host, GPUs, walltime,
 * the code, a note), then shown what that would do, as any operation. */

import { ActionIcon, Alert, Button, Checkbox, Group, Modal, NumberInput, Select, Stack, Text, TextInput, Tooltip } from "@mantine/core";
import { useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { type OperationRequest, useDomain } from "../../api/hooks";
import type { Model } from "../../api/models";
import { WalltimeInput } from "../../ui/DurationInputs";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { OperationAction } from "../operations/OperationAction";
import { keepChoices, type LaunchChoices, NO_CHOICES, readChoices } from "./launchChoices";

type Edit = OperationRequest<"launch">["edit"];

type Defaults = Model<"LaunchDefaults">;

/** The code a launch can run, as `--code-from` names it. */
export const CODE = { commit: "the commit", working_tree: "the working tree, as a snapshot" } as const;
const ENGINE_LABELS: Record<string, string> = {
  "--heartbeat-timeout": "Heartbeat timeout",
  "--stop-sync-grace-period": "Stop sync grace period",
  "--stop-sync-poll-interval": "Stop sync poll interval",
  "--process_timeout_on_join": "Process join timeout",
};

function engineError(option: string, value: string | number): string | undefined {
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

/** Where a value comes from, under its field: chosen here (and what it
 * would be otherwise), else who says it. */
function source(chosen: boolean, otherwise: string, from: string): string {
  return chosen ? `chosen here; otherwise ${otherwise}` : from;
}

function Choices({ repository, session, onLaunch, onClose }: {
  repository: string;
  session: string;
  onLaunch: (choices: LaunchChoices, note: string | null, engineOptions: string[]) => void;
  onClose: () => void;
}) {
  const hosts = useDomain("/api/v1/hosts", {});
  const [kept] = useState(() => readChoices(repository));
  const [choices, setChoices] = useState<LaunchChoices>(kept ?? NO_CHOICES);
  const [remember, setRemember] = useState(kept !== null);
  const [note, setNote] = useState("");
  const [engine, setEngine] = useState<Record<string, string | number>>({});
  const change = (part: Partial<LaunchChoices>) => setChoices((current) => ({ ...current, ...part }));
  const names = hosts.data?.items.map((item) => item.name);
  // A host kept from before that the hosts file no longer lists.
  const gone = names && choices.host !== null && !names.includes(choices.host) ? choices.host : null;
  const chosen = { ...choices, host: gone ? null : choices.host };
  // What this launch runs with where nothing is chosen, on the host chosen.
  const found = useDomain("/api/v1/launch-defaults/{path}",
    { params: { path: { path: session }, query: chosen.host ? { host: chosen.host } : {} } }, { enabled: !hosts.isPending });
  const defaults = found.data;
  const engineFields = Object.entries(defaults?.engine_options ?? {});
  const invalidEngine = Object.entries(engine).some(([option, value]) => engineError(option, value));
  const pending = found.error ? "not known" : "reading…";
  const gpus = defaults ? gpusOf(defaults) : pending;
  const walltime = defaults ? defaults.walltime ?? "no limit" : pending;
  const code = defaults ? CODE[defaults.code_from] : pending;
  const projects = (set: boolean) => (set ? "the project file's earlier quick_run_defaults" : "naavik sets none");
  return (
    <Stack gap="sm">
      {hosts.error && <ErrorPanel error={hosts.error} title="The hosts cannot be read" />}
      {found.error && <ErrorPanel error={found.error} title="What it would run with cannot be read" />}
      {gone && (
        <Alert color="yellow" p="xs">The remembered host {gone} is no longer in the hosts file; the default host is used unless you pick one.</Alert>
      )}
      {defaults?.refused && (
        <Alert color="yellow" title="This host needs a mission file">
          <Text size="sm" style={{ whiteSpace: "pre-wrap" }}>{defaults.refused}</Text>
          <Text size="sm">New mission from it, beside Launch, makes one.</Text>
        </Alert>
      )}
      <Select label="Host" placeholder={defaults?.host ?? pending} clearable searchable
        description={chosen.host ? undefined : defaults && HOST_FROM[defaults.host_from]} inputWrapperOrder={["label", "input", "description"]} data={names ?? (choices.host ? [choices.host] : [])}
        value={chosen.host} onChange={(host) => change({ host })} />
      <NumberInput label="GPUs" placeholder={gpus} description={defaults && source(chosen.gpus !== null, gpus, defaults.gpus === null ? "all of it is held until the session ends" : projects(true))}
          inputWrapperOrder={["label", "input", "description"]} min={0} allowDecimal={false} allowNegative={false}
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
              onChange={(value) => setEngine((current) => ({ ...current, [option]: value }))} />
          ))}
        </Stack>
      </details>}
      <TextInput label="Note" placeholder="what this launch is for" value={note} onChange={(event) => setNote(event.currentTarget.value)} />
      <Checkbox label="Build a fresh environment" checked={chosen.fresh_env} onChange={(event) => change({ fresh_env: event.currentTarget.checked })} />
      <Checkbox label="Remember these choices" description="for the next launch, in this browser (not the note)" checked={remember}
        onChange={(event) => setRemember(event.currentTarget.checked)} />
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>Cancel</Button>
        {/* A remembered host is checked against the hosts file first. */}
        <Button disabled={hosts.isPending || Boolean(defaults?.refused) || invalidEngine} onClick={() => {
          keepChoices(repository, remember ? chosen : null);
          const engineOptions = Object.entries(engine).flatMap(([option, value]) =>
            value === "" ? [] : [`${option}=${value}`]);
          onLaunch(chosen, note.trim() || null, engineOptions);
        }}>
          Continue
        </Button>
      </Group>
    </Stack>
  );
}

export function LaunchSession({ edit, disabled = false, iconOnly = false }: { edit: Edit; disabled?: boolean; iconOnly?: boolean }) {
  const meta = useDomain("/api/v1/meta", {}, { staleTime: Infinity });
  const [asking, setAsking] = useState(false);
  return (
    <OperationAction kind="launch" request={{ edit }} label="Launch" trigger={(prepare, preparing) => (
      <>
        {iconOnly ? (
          <Tooltip label="Launch">
            <ActionIcon variant="filled" size="sm" aria-label="Launch" disabled={disabled || !meta.data} loading={preparing}
              onClick={() => setAsking(true)}><ActionGlyph action="launch" size={16} /></ActionIcon>
          </Tooltip>
        ) : (
          <Button variant="filled" size="compact-xs" leftSection={<ActionGlyph action="launch" />} disabled={disabled || !meta.data} loading={preparing} onClick={() => setAsking(true)}>
            Launch
          </Button>
        )}
        <Modal opened={asking} onClose={() => setAsking(false)} title="Launch with" overlayProps={{ blur: 2 }}>
          <Choices repository={meta.data?.repository ?? ""} session={edit?.base_file ?? ""} onClose={() => setAsking(false)}
            onLaunch={(choices, note, engineOptions) => {
              setAsking(false);
              prepare({ edit, ...choices, note, ...(engineOptions.length ? { engine_options: engineOptions } : {}) });
            }} />
        </Modal>
      </>
    )} />
  );
}
