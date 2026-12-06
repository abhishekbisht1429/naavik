import { ActionIcon, Button, Group, Input, Paper, Select, SimpleGrid, Stack, Text, Textarea, TextInput } from "@mantine/core";
import { IconPlus, IconTrash } from "@tabler/icons-react";

import type { Model } from "../../api/models";
import { AmountInput, CountInput, MEMORY_UNITS, WalltimeInput } from "../../ui/DurationInputs";
import { amountOf } from "../../ui/durations";
import { DELIVERY_MODES, type DeliveryDraft, deliveryDraftOf, fieldOf, mappingOf, textOf, valueOf } from "./fields";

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

function DatasetDelivery({ entry, text, problem, onText }: Props) {
  const { label, help } = fieldOf(entry.path);
  const draft = deliveryDraftOf(text);
  if (!draft) return <Textarea size="sm" label={label} value={text} error={problem}
    onChange={(event) => onText(event.currentTarget.value)} />;

  const update = (next: DeliveryDraft) => onText(next.default || next.datasets.length ? JSON.stringify(next) : "");
  const options = (mode: string | null) => mode && !DELIVERY_MODES.some(({ value }) => value === mode)
    ? [...DELIVERY_MODES, { value: mode, label: mode }]
    : DELIVERY_MODES;
  return (
    <Stack gap="xs" role="group" aria-label={label}>
      <Text size="sm" fw={500}>{label}</Text>
      <Input.Description>{help}</Input.Description>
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
        <Button size="compact-xs" variant="light" leftSection={<IconPlus size={14} />}
          onClick={() => update({ ...draft, datasets: [...draft.datasets, { name: "", mode: "already_on_host" }] })}>
          Add dataset rule
        </Button>
        {text && <Button size="compact-xs" variant="subtle" color="gray" onClick={() => onText("")}>Clear policy</Button>}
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
