import { ActionIcon, Button, Group, Input, Paper, Select, SimpleGrid, Stack, Text, Textarea, TextInput } from "@mantine/core";
import { IconPlus, IconTrash } from "@tabler/icons-react";

import type { Model } from "../../api/models";
import { AmountInput, CountInput, MEMORY_UNITS, WalltimeInput } from "../../ui/DurationInputs";
import { amountOf } from "../../ui/durations";
import { DELIVERY_MODES, type DeliveryDraft, deliveryDraftOf, ENVIRONMENT_KINDS, type EnvironmentDraft, environmentDraftOf,
  environmentValueOf, fieldOf, mappingOf, type NamedRow, rowsOf, textOf, valueOf } from "./fields";

type Entry = Model<"SettingEntryView">;
type Props = { entry: Entry; text: string; problem?: string; onText: (text: string) => void };

const SIZE_UNITS = { B: "B", K: "KiB", ...MEMORY_UNITS };
const asText = (value: unknown) => value === undefined || value === null ? null : String(value);

function SizeSetting({ label, help, defaultValue, text, problem, onText }: {
  label: string; help?: string; defaultValue: unknown; text: string; problem?: string; onText: (text: string) => void;
}) {
  const fallback = asText(defaultValue);
  const amount = fallback === null ? null : amountOf(fallback, ["", ...Object.keys(SIZE_UNITS)]);
  return (
    <AmountInput label={label} description={help && (fallback ? `${help} Default: ${fallback}.` : help)}
      value={text || null} error={problem} units={SIZE_UNITS} bareUnit="B" min={0}
      initialUnit={amount ? amount.unit || "B" : "G"} placeholder={amount ? String(amount.amount) : undefined}
      onChange={(value) => onText(value ?? "")} />
  );
}

function Placement({ entry, text, problem, onText }: Props) {
  const { label } = fieldOf(entry.path);
  const defaults = mappingOf(mappingOf(entry.default)?.compute_node) ?? {};
  const defaultLogin = entry.default === "login_node";
  let value: unknown;
  try {
    value = text === "" ? undefined : valueOf("place", text);
  } catch {
    return <Textarea size="sm" label={label} value={text} error={problem}
      onChange={(event) => onText(event.currentTarget.value)} />;
  }
  const mode = value === undefined ? "default" : value === "login_node" ? "login_node" : "compute_node";
  const allocation = mappingOf(mappingOf(value)?.compute_node) ?? {};
  const compute = mode === "compute_node" || (mode === "default" && !defaultLogin);
  const setResource = (key: string, next: unknown) => {
    const resources = { ...allocation };
    if (next === undefined) delete resources[key];
    else resources[key] = next;
    onText(textOf("place", mode === "default" && Object.keys(resources).length === 0
      ? null : { compute_node: resources }));
  };
  return (
    <Paper withBorder p="sm">
      <Stack gap="sm">
        <Select size="sm" label={label} error={problem} maw={300} value={mode} allowDeselect={false}
          data={[
            { value: "default", label: `Use default (${defaultLogin ? "login" : "compute"} node)` },
            { value: "login_node", label: "Login node" },
            { value: "compute_node", label: "Compute node" },
          ]}
          onChange={(next) => {
            if (!next || next === mode) return;
            onText(textOf("place", next === "default" ? null : next === "login_node" ? next : { compute_node: {} }));
          }} />
        {compute && (
          <Stack gap="xs" role="group" aria-label={`${label} allocation`}>
            <WalltimeInput label="Time limit" value={asText(allocation.walltime)}
              unlimited={defaults.walltime == null ? undefined : `Default: ${String(defaults.walltime)}`}
              onChange={(next) => setResource("walltime", next)} />
            <Group gap="sm" align="start">
              <Stack w={104} gap={0}>
                <CountInput label="CPU cores" min={1} value={allocation.cpus}
                  placeholder={asText(defaults.cpus) ?? undefined} onChange={(next) => setResource("cpus", next)} />
              </Stack>
              <SizeSetting label="Memory" text={asText(allocation.memory) ?? ""} defaultValue={defaults.memory}
                onText={(next) => setResource("memory", next || undefined)} />
              <Stack w={92} gap={0}>
                <CountInput label="GPUs" min={0} value={allocation.gpus}
                  placeholder={asText(defaults.gpus) ?? "0"} onChange={(next) => setResource("gpus", next)} />
              </Stack>
            </Group>
          </Stack>
        )}
      </Stack>
    </Paper>
  );
}

/** The legacy delivery rules, in the host's Legacy delivery panel (which says what they are). */
function DatasetDelivery({ entry, text, problem, onText }: Props) {
  const { label } = fieldOf(entry.path);
  const draft = deliveryDraftOf(text);
  if (!draft) return <Textarea size="sm" label={label} value={text} error={problem}
    onChange={(event) => onText(event.currentTarget.value)} />;

  const update = (next: DeliveryDraft) => onText(next.default || next.datasets.length ? JSON.stringify(next) : "");
  const options = (mode: string | null) => mode && !DELIVERY_MODES.some(({ value }) => value === mode)
    ? [...DELIVERY_MODES, { value: mode, label: mode }]
    : DELIVERY_MODES;
  return (
    <Stack gap="xs" role="group" aria-label={label}>
      <Select size="xs" label="Default delivery" maw={275} data={options(draft.default)} value={draft.default} clearable
        placeholder={text ? "Download on host (implicit)" : "Unmanaged"}
        onChange={(value) => update({ ...draft, default: value })} />
      {draft.datasets.map(({ name, mode }, index) => {
        const edit = (row: { name: string; mode: string }) => update({
          ...draft, datasets: draft.datasets.map((item, i) => i === index ? row : item),
        });
        return (
          <Group key={index} gap="xs" align="end" wrap="nowrap">
            <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="xs" style={{ flex: 1, minWidth: 0 }}>
              <TextInput size="xs" label="Dataset" aria-label={`Dataset ${index + 1}`} value={name}
                placeholder="e.g. imagenet" onChange={(event) => edit({ name: event.currentTarget.value, mode })} />
              <Select size="xs" label="Delivery" aria-label={`Delivery for dataset ${index + 1}`} value={mode}
                data={options(mode)} allowDeselect={false} onChange={(value) => { if (value) edit({ name, mode: value }); }} />
            </SimpleGrid>
            <ActionIcon size="input-xs" color="gray" variant="subtle" aria-label={`Remove dataset rule ${index + 1}`}
              onClick={() => update({ ...draft, datasets: draft.datasets.filter((_, i) => i !== index) })}>
              <IconTrash size={15} />
            </ActionIcon>
          </Group>
        );
      })}
      {problem && <Input.Error>{problem}</Input.Error>}
      <Group gap="xs">
        <Button size="compact-xs" variant="subtle" leftSection={<IconPlus size={14} />}
          onClick={() => update({ ...draft, datasets: [...draft.datasets, { name: "", mode: "already_on_host" }] })}>
          Add dataset rule
        </Button>
        {text && <Button size="compact-xs" variant="subtle" color="gray" onClick={() => onText("")}>Clear policy</Button>}
      </Group>
    </Stack>
  );
}

/** A host's Python environment: which kind, then that kind's values. Its build location keeps its own field. */
function PythonEnvironment({ entry, text, problem, onText }: Props) {
  const { label } = fieldOf(entry.path);
  const draft = environmentDraftOf(text);
  if (!draft) return <Textarea size="sm" label={label} value={text} error={problem} readOnly />;
  const update = (next: EnvironmentDraft) => onText(JSON.stringify(environmentValueOf(next)));
  return (
    <Paper withBorder p="sm">
      <Stack gap="xs" role="group" aria-label={label}>
        <Select size="sm" label={label} maw={320} allowDeselect={false} data={ENVIRONMENT_KINDS} value={draft.kind}
          onChange={(kind) => { if (kind) update({ ...draft, kind }); }} />
        {draft.kind === "existing" ? (
          <TextInput size="sm" label="Its path on the host" placeholder="/data/me/envs/training" value={draft.path}
            onChange={(event) => update({ ...draft, path: event.currentTarget.value })} />
        ) : (
          <TextInput size="sm" label="Directory to build environments in" placeholder="/data/me/envs"
            description="Each build is a folder of its own in it." value={draft.directory}
            onChange={(event) => update({ ...draft, directory: event.currentTarget.value })} />
        )}
        {draft.kind === "conda" && (
          <TextInput size="sm" label="Conda executable" placeholder="conda on the host's PATH" value={draft.condaExecutable}
            onChange={(event) => update({ ...draft, condaExecutable: event.currentTarget.value })} />
        )}
        {draft.kind !== "existing" && (
          <TextInput size="sm" label="Torch build" placeholder="the project's default" value={draft.torchBuild}
            description="Only for GPUs the default torch does not run on: cu126 for a V100. The project needs a requirements file for it."
            onChange={(event) => update({ ...draft, torchBuild: event.currentTarget.value })} />
        )}
        {problem && <Input.Error>{problem}</Input.Error>}
        <Text size="xs" c="dimmed">
          Missions already launched keep the environment they were launched with; the next launch uses this one.
        </Text>
      </Stack>
    </Paper>
  );
}

/** Rows of a name and a path on the host: a host's named paths, or its datasets already there. */
function NamedRows({ entry, text, problem, onText, what, pathLabel }: Props & { what: string; pathLabel: string }) {
  const { label, help } = fieldOf(entry.path);
  const rows = rowsOf(text);
  if (!rows) return <Textarea size="sm" label={label} value={text} error={problem} readOnly />;
  const update = (next: NamedRow[]) => onText(next.length ? JSON.stringify(next) : "");
  return (
    <Stack gap="xs" role="group" aria-label={label}>
      {help && <Text size="xs" c="dimmed">{help}</Text>}
      {rows.length === 0 && <Text size="sm" c="dimmed">None yet.</Text>}
      {rows.map((row, index) => {
        const edit = (next: NamedRow) => update(rows.map((item, i) => i === index ? next : item));
        return (
          <Group key={index} gap="xs" align="end" wrap="nowrap">
            <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="xs" style={{ flex: 1, minWidth: 0 }}>
              <TextInput size="xs" label="Name" aria-label={`${what} ${index + 1}: name`} value={row.name}
                onChange={(event) => edit({ ...row, name: event.currentTarget.value })} />
              <TextInput size="xs" label={pathLabel} aria-label={`${what} ${index + 1}: ${pathLabel.toLowerCase()}`} value={row.path}
                placeholder="/data/shared/…" onChange={(event) => edit({ ...row, path: event.currentTarget.value })} />
            </SimpleGrid>
            <ActionIcon size="input-xs" color="gray" variant="subtle" aria-label={`Remove ${what.toLowerCase()} ${index + 1}`}
              onClick={() => update(rows.filter((_, i) => i !== index))}>
              <IconTrash size={15} />
            </ActionIcon>
          </Group>
        );
      })}
      {problem && <Input.Error>{problem}</Input.Error>}
      <Group gap="xs">
        <Button size="compact-xs" variant="subtle" leftSection={<IconPlus size={14} />}
          onClick={() => update([...rows, { name: "", path: "" }])}>
          Add {what.toLowerCase()}
        </Button>
      </Group>
    </Stack>
  );
}

export function EntryField({ entry, text, problem, onText }: Props) {
  const field = fieldOf(entry.path);
  const common = { label: field.label, description: field.help, error: problem, "aria-label": field.label, size: "sm" } as const;
  const placeholder = entry.default == null ? entry.unset_means ?? "Not set" : textOf(field.kind, entry.default);
  if (typeof field.kind === "object") {
    const choices = text === "" || field.kind.choices.includes(text) ? field.kind.choices : [text, ...field.kind.choices];
    return <Select {...common} data={choices} value={text || null} clearable placeholder={placeholder} onChange={(value) => onText(value ?? "")} />;
  }
  if (field.kind === "place") return <Placement {...{ entry, text, problem, onText }} />;
  if (field.kind === "delivery") return <DatasetDelivery {...{ entry, text, problem, onText }} />;
  if (field.kind === "environment") return <PythonEnvironment {...{ entry, text, problem, onText }} />;
  if (field.kind === "paths") return <NamedRows {...{ entry, text, problem, onText }} what="Path" pathLabel="Path on the host" />;
  if (field.kind === "datasets") return <NamedRows {...{ entry, text, problem, onText }} what="Dataset" pathLabel="Where it is on the host" />;
  if (field.kind === "size") return <SizeSetting label={field.label} help={field.help}
    defaultValue={entry.default} {...{ text, problem, onText }} />;
  if (field.kind === "integer") {
    return <CountInput {...common} value={/^\d+$/.test(text) ? Number(text) : text || undefined} min={1}
      placeholder={placeholder} onChange={(value) => onText(value === undefined ? "" : String(value))} />;
  }
  if (field.kind === "lines") {
    return <Textarea {...common} autosize minRows={2} value={text} placeholder={placeholder} onChange={(event) => onText(event.currentTarget.value)} />;
  }
  return <TextInput {...common} value={text} placeholder={placeholder} onChange={(event) => onText(event.currentTarget.value)} />;
}
