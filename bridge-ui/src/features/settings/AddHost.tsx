/** Adding a host: what it cannot be without. Its other settings are changed
 * on its settings page, or by hand. */

import { Button, Group, Select, Stack, Text, TextInput } from "@mantine/core";
import { useState } from "react";

import { useDomainChange } from "../../api/hooks";
import type { Model } from "../../api/models";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { ConfirmChange, useSettingsChanged } from "./SettingsForm";

const ENVIRONMENTS = [
  { value: "current", label: "the one running naavik (this machine only)" },
  { value: "uv", label: "made by naavik, its Python from uv" },
  { value: "conda", label: "made by naavik with conda" },
  { value: "by_hand", label: "set by hand afterwards" },
];

export function AddHost({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("");
  const [connection, setConnection] = useState("ssh");
  const [ssh, setSsh] = useState("");
  const [scheduler, setScheduler] = useState("builtin");
  const [arraySize, setArraySize] = useState("");
  const [directories, setDirectories] = useState({ missions: "", python_environments: "", datasets: "" });
  const [environment, setEnvironment] = useState("uv");
  /** Whether naavik builds its environments, so needs somewhere to. */
  const builds = environment === "uv" || environment === "conda";
  const plan = useDomainChange("/api/v1/new-host/plan");
  const add = useDomainChange("/api/v1/new-host");
  const changed = useSettingsChanged();
  const host: Model<"NewHostRequest"> = {
    name: name.trim(),
    ssh: connection === "ssh" ? ssh.trim() : null,
    scheduler,
    directories: { missions: directories.missions.trim(), python_environments: builds ? directories.python_environments.trim() : "", datasets: directories.datasets.trim() },
    python_environment: environment,
    max_array_size: scheduler === "slurm" && /^\d+$/.test(arraySize.trim()) ? Number(arraySize.trim()) : null,
  };
  const ready = host.name !== "" && host.ssh !== "" && host.directories.missions !== "" &&
    (!builds || host.directories.python_environments !== "") &&
    (scheduler !== "slurm" || host.max_array_size !== null);
  const directory = (key: keyof typeof directories, label: string, description = "an absolute path on the host") => (
    <TextInput label={label} description={description} value={directories[key]}
      onChange={(event) => { const { value } = event.currentTarget; setDirectories((all) => ({ ...all, [key]: value })); }} />
  );
  return (
    <Stack>
      <TextInput label="Name" description="letters, digits, _ and -" value={name} onChange={(event) => setName(event.currentTarget.value)} data-autofocus />
      <Select label="Reached" allowDeselect={false} value={connection} onChange={(value) => { setConnection(value ?? "ssh"); if (value === "ssh" && environment === "current") setEnvironment("uv"); }}
        data={[{ value: "ssh", label: "over SSH" }, { value: "local", label: "it is this machine" }]} />
      {connection === "ssh" && (
        <TextInput label="SSH name" description="a host name, or its name in ~/.ssh/config" value={ssh} onChange={(event) => setSsh(event.currentTarget.value)} />
      )}
      <Select label="Scheduler" allowDeselect={false} value={scheduler} onChange={(value) => setScheduler(value ?? "builtin")}
        data={[{ value: "builtin", label: "naavik's own" }, { value: "slurm", label: "Slurm" }]} />
      {scheduler === "slurm" && (
        <TextInput label="Largest job array" description="MaxArraySize in `scontrol show config`" value={arraySize} onChange={(event) => setArraySize(event.currentTarget.value)} />
      )}
      {directory("missions", "Missions directory")}
      {directory("datasets", "Datasets directory", "Optional absolute path for legacy uploads. Named datasets are configured in hosts.yaml.")}
      <Select label="Python environment" allowDeselect={false} value={environment} onChange={(value) => setEnvironment(value ?? "uv")}
        data={connection === "ssh" ? ENVIRONMENTS.filter((item) => item.value !== "current") : ENVIRONMENTS} />
      {builds && directory("python_environments", "Python environments directory")}
      <Text size="xs" c="dimmed">After it is added, these are changed only by hand. The default host stays as it is.</Text>
      {plan.error && <ErrorPanel error={plan.error} title="It cannot be added" />}
      {add.error && <ErrorPanel error={add.error} title="It was not added" />}
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>Cancel</Button>
        <Button disabled={!ready} loading={plan.isPending} onClick={() => plan.mutate(host)}>Review the addition</Button>
      </Group>
      {plan.data && (
        <ConfirmChange file={plan.data.file} diff={plan.data.diff} saving={add.isPending} onClose={plan.reset}
          onSave={() => {
            add.mutate({ host, expected_sha256: plan.data?.sha256 ?? null }, { onSuccess: () => { changed(); onClose(); } });
            plan.reset();
          }} />
      )}
    </Stack>
  );
}
