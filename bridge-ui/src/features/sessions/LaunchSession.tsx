/** Launch a session: first asked what it runs with (host, GPUs, walltime,
 * the code, a note), then shown what that would do, as any operation. */

import { Alert, Button, Checkbox, Group, Modal, NumberInput, Select, Stack, TextInput } from "@mantine/core";
import { useState } from "react";

import { type OperationRequest, useDomain } from "../../api/hooks";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { OperationAction } from "../operations/OperationAction";
import { keepChoices, type LaunchChoices, NO_CHOICES, readChoices } from "./launchChoices";

type Edit = OperationRequest<"launch">["edit"];

function Choices({ repository, onLaunch, onClose }: {
  repository: string;
  onLaunch: (choices: LaunchChoices, note: string | null) => void;
  onClose: () => void;
}) {
  const hosts = useDomain("/api/v1/hosts", {});
  const [kept] = useState(() => readChoices(repository));
  const [choices, setChoices] = useState<LaunchChoices>(kept ?? NO_CHOICES);
  const [remember, setRemember] = useState(kept !== null);
  const [note, setNote] = useState("");
  const change = (part: Partial<LaunchChoices>) => setChoices((current) => ({ ...current, ...part }));
  const names = hosts.data?.items.map((item) => item.name);
  // A host kept from before that the hosts file no longer lists.
  const gone = names && choices.host !== null && !names.includes(choices.host) ? choices.host : null;
  const chosen = { ...choices, host: gone ? null : choices.host };
  return (
    <Stack gap="sm">
      {hosts.error && <ErrorPanel error={hosts.error} title="The hosts cannot be read" />}
      {gone && (
        <Alert color="yellow" p="xs">The remembered host {gone} is no longer in the hosts file; the default host is used unless you pick one.</Alert>
      )}
      <Select label="Host" placeholder="the default host" clearable searchable data={names ?? (choices.host ? [choices.host] : [])}
        value={chosen.host} onChange={(host) => change({ host })} />
      <Group grow>
        <NumberInput label="GPUs" placeholder="the project's default" min={0} allowDecimal={false} allowNegative={false}
          value={chosen.gpus ?? ""} onChange={(value) => change({ gpus: typeof value === "number" ? value : null })} />
        <TextInput label="Walltime" placeholder="the project's default" description="HH:MM:SS" inputWrapperOrder={["label", "input", "description"]}
          value={chosen.walltime ?? ""} onChange={(event) => change({ walltime: event.currentTarget.value.trim() || null })} />
      </Group>
      <Select label="Code" placeholder="as the host says" clearable value={chosen.code_from}
        data={[{ value: "commit", label: "the commit" }, { value: "working_tree", label: "the working tree, as a snapshot" }]}
        onChange={(value) => change({ code_from: value as LaunchChoices["code_from"] })} />
      <TextInput label="Note" placeholder="what this launch is for" value={note} onChange={(event) => setNote(event.currentTarget.value)} />
      <Checkbox label="Build a fresh environment" checked={chosen.fresh_env} onChange={(event) => change({ fresh_env: event.currentTarget.checked })} />
      <Checkbox label="Remember these choices" description="for the next launch, in this browser (not the note)" checked={remember}
        onChange={(event) => setRemember(event.currentTarget.checked)} />
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>Cancel</Button>
        {/* A remembered host is checked against the hosts file first. */}
        <Button disabled={hosts.isPending} onClick={() => {
          keepChoices(repository, remember ? chosen : null);
          onLaunch(chosen, note.trim() || null);
        }}>
          Continue
        </Button>
      </Group>
    </Stack>
  );
}

export function LaunchSession({ edit, disabled = false }: { edit: Edit; disabled?: boolean }) {
  const meta = useDomain("/api/v1/meta", {}, { staleTime: Infinity });
  const [asking, setAsking] = useState(false);
  return (
    <OperationAction kind="launch" request={{ edit }} label="Launch" trigger={(prepare, preparing) => (
      <>
        <Button variant="filled" size="compact-xs" disabled={disabled || !meta.data} loading={preparing} onClick={() => setAsking(true)}>
          Launch
        </Button>
        <Modal opened={asking} onClose={() => setAsking(false)} title="Launch with" overlayProps={{ blur: 2 }}>
          <Choices repository={meta.data?.repository ?? ""} onClose={() => setAsking(false)}
            onLaunch={(choices, note) => {
              setAsking(false);
              prepare({ edit, ...choices, note });
            }} />
        </Modal>
      </>
    )} />
  );
}
