/** The settings of a host or the project: the safe ones as fields, changed
 * after their difference in the file is shown; the others as they are, with
 * how each is changed by hand. */

import { Accordion, Alert, Badge, Box, Button, Checkbox, Code, CopyButton, Group, Modal, Paper, SimpleGrid, Stack, Text, Title } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { useDomain, useDomainChange } from "../../api/hooks";
import type { Model } from "../../api/models";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { Loading } from "../../ui/Loading";
import { TextBlock } from "../../ui/TextBlock";
import { useUnsavedChanges } from "../../ui/unsaved";
import { fieldOf, textOf, valueOf } from "./fields";
import { EntryField } from "./SettingControls";
import { BackLink } from "../../ui/links";
import type { Tone } from "../../ui/theme";

type Settings = Model<"SettingsView">;
type Entry = Model<"SettingEntryView">;
type Change = Model<"SettingChange">;
type Body = { expected_sha256: string; changes: Change[]; make_default: boolean };

/** Every query that shows what the hosts file or project file says. */
const SETTINGS_QUERIES = ["/api/v1/hosts", "/api/v1/hosts/{host}/settings", "/api/v1/hosts/{host}/usage", "/api/v1/project-settings"];

export function useSettingsChanged(): () => void {
  const queries = useQueryClient();
  return () => {
    for (const key of SETTINGS_QUERIES) void queries.invalidateQueries({ queryKey: [key] });
  };
}

/** What is about to be written, as the file's difference, to confirm. */
export function ConfirmChange({ file, diff, saving, onSave, onClose }: { file: string; diff: string; saving: boolean; onSave: () => void; onClose: () => void }) {
  return (
    <Modal opened onClose={onClose} title="What will change" size="xl">
      <Stack>
        <Code style={{ overflowWrap: "anywhere" }}>{file}</Code>
        <TextBlock value={diff || "nothing"} />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button leftSection={<ActionGlyph action="save" />} onClick={onSave} loading={saving} disabled={diff === ""}>Save</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function ByHand({ entry, file, host, onCheck, label }: {
  entry: Entry; file: string; host: string | null; onCheck: () => void;
  /** What it is called (its path, unless given). */
  label?: string;
}) {
  return (
    <Accordion.Item value={entry.path}>
      <Accordion.Control>
        <Group gap="xs">
          {label ? <Text size="sm">{label}</Text> : <Code>{entry.path}</Code>}
          <Text size="xs" c="dimmed">{entry.is_set ? "set" : "not set"}</Text>
        </Group>
      </Accordion.Control>
      <Accordion.Panel>
        <Stack gap="xs">
          {entry.is_set && <TextBlock value={entry.value} />}
          <Text size="sm">{entry.reason}</Text>
          <Text size="sm">
            To change it, edit <Code style={{ overflowWrap: "anywhere" }}>{file}</Code>
            {host ? <>, under <Code>hosts: {host}:</Code></> : null}
            {entry.example ? ", for example:" : "."}
          </Text>
          {entry.example && <TextBlock value={entry.example} />}
          {entry.command && (
            <Text size="sm">
              This prints the value: <Code>{entry.command}</Code>
            </Text>
          )}
          <Group gap="xs">
            {entry.example && (
              <CopyButton value={entry.example}>
                {({ copied, copy }) => <Button size="compact-xs" variant="default" onClick={copy}>{copied ? "Copied" : "Copy the example"}</Button>}
              </CopyButton>
            )}
            <Button size="compact-xs" variant="default" onClick={onCheck}>Check again</Button>
          </Group>
        </Stack>
      </Accordion.Panel>
    </Accordion.Item>
  );
}

/** Settings that belong together, framed in their `tone`; `title`, toned, says what they are. */
function SettingsPanel({ label, title, tone, note, actions, children }: {
  label: string; title?: string; tone: Tone; note?: React.ReactNode; actions?: React.ReactNode; children?: React.ReactNode;
}) {
  return (
    <Paper component="section" withBorder p="sm" radius="md" aria-label={label} data-tone={tone}>
      <Stack gap="xs">
        {(title || actions) && (
          <Group justify="space-between" gap="xs">
            {title && <Title order={5} data-toned>{title}</Title>}
            {actions}
          </Group>
        )}
        {note && <Text size="xs" c="dimmed">{note}</Text>}
        {children}
      </Stack>
    </Paper>
  );
}

/** A host's datasets: the named ones (where each already on the host is, changed here; any delivered
 * another way makes them all changed by hand), then the legacy delivery rules, folded away until they are
 * set or asked for. */
function DatasetsPanels({ named, delivery, file, host, onCheck, renderField }: {
  named: Entry | undefined; delivery: Entry[]; file: string; host: string | null; onCheck: () => void;
  renderField: (entry: Entry) => React.ReactNode;
}) {
  const [legacyShown, setLegacyShown] = useState(() => delivery.some((entry) => entry.is_set));
  return (
    <Stack gap="sm">
      {named && (
        <SettingsPanel label="Named datasets" title="Named datasets" tone="primary"
          note={<>A session names one as <Code>{"${dataset:NAME}"}</Code>; each entry says how it reaches this host
            and where it lives there.</>}>
          {named.editable ? renderField(named) : (
            <Accordion variant="contained">
              <ByHand entry={named} label="Its entries, changed by hand" file={file} host={host} onCheck={onCheck} />
            </Accordion>
          )}
        </SettingsPanel>
      )}
      {delivery.length > 0 && (
        <SettingsPanel label="Legacy delivery" title="Legacy delivery" tone="gray"
          note="For sessions that write a dataset's path themselves (such as cifar10's root): only how it is
            delivered is set here, and download on host downloads into that path."
          actions={
            <Button size="compact-xs" variant="subtle" color="gray" aria-expanded={legacyShown}
              onClick={() => setLegacyShown((shown) => !shown)}>
              {legacyShown ? "Hide the rules" : "Show the rules"}
            </Button>
          }>
          {legacyShown && delivery.map(renderField)}
        </SettingsPanel>
      )}
    </Stack>
  );
}

function sectionOf(entry: Entry) {
  if (entry.path === "python_environment") return "Python environment";
  if (entry.path === "paths") return "Paths";
  if (fieldOf(entry.path).kind === "place") return "Execution";
  if (entry.path === "dataset_delivery") return "Datasets";
  if (entry.path === "confirm_uploads_over" || entry.path === "upload_streams") return "Uploads";
  if (entry.path.startsWith("scheduler.")) return "Scheduler";
  return "Other settings";
}

function SettingsFields({
  settings,
  host,
  plan,
  save,
  onDirty,
  onCheck,
}: {
  settings: Settings;
  host: string | null;
  plan: { mutate: (body: Body) => void; data?: Model<"SettingsPlanView"> | undefined; error: Parameters<typeof ErrorPanel>[0]["error"] | null; isPending: boolean; reset: () => void };
  save: { mutate: (body: Body) => void; error: Parameters<typeof ErrorPanel>[0]["error"] | null; isPending: boolean };
  onDirty: (dirty: boolean) => void;
  onCheck: () => void;
}) {
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [makeDefault, setMakeDefault] = useState(false);
  const editable = settings.entries.filter((entry) => entry.editable);
  // A host's named datasets have a panel of their own, editable or not.
  const namedDatasets = host === null ? undefined : settings.entries.find((entry) => entry.path === "datasets");
  const bySection = new Map(["Python environment", "Execution", "Datasets", "Paths", "Uploads", "Scheduler", "Other settings"]
    .map((title) => [title, [] as Entry[]]));
  for (const entry of editable) if (entry !== namedDatasets) bySection.get(sectionOf(entry))!.push(entry);
  const byHand = settings.entries.filter((entry) => !entry.editable && entry !== namedDatasets);
  const problems: Record<string, string> = {};
  const changes: Change[] = [];
  for (const entry of editable) {
    const text = texts[entry.path];
    const { kind } = fieldOf(entry.path);
    if (text === undefined || text === textOf(kind, entry.value)) continue;
    if (text.trim() === "") {
      if (entry.is_set) changes.push({ path: entry.path, remove: true, value: null });
      continue;
    }
    try {
      changes.push({ path: entry.path, value: valueOf(kind, text), remove: false });
    } catch (error) {
      problems[entry.path] = (error as Error).message;
    }
  }
  const wrong = Object.keys(problems).length > 0;
  const dirty = changes.length > 0 || wrong || makeDefault;
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  const body: Body = { expected_sha256: settings.sha256, changes, make_default: makeDefault };
  const renderField = (entry: Entry) => (
    <EntryField key={entry.path} entry={entry} text={texts[entry.path] ?? textOf(fieldOf(entry.path).kind, entry.value)}
      problem={problems[entry.path]} onText={(text) => setTexts((all) => ({ ...all, [entry.path]: text }))} />
  );
  return (
    <Stack>
      {settings.problem && (
        <Alert color="yellow" title="Invalid settings">
          <Text size="sm" style={{ whiteSpace: "pre-wrap" }}>{settings.problem}</Text>
        </Alert>
      )}
      {host === null ? editable.map(renderField) : [...bySection]
        .filter(([title, entries]) => entries.length > 0 || (title === "Datasets" && namedDatasets))
        .map(([title, entries]) => (
        <Stack key={title} gap="sm">
          <Text component="h3" size="sm" fw={600}>{title}</Text>
          {title === "Execution" ? (
            <Box style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 420px), 1fr))",
              gap: "var(--mantine-spacing-sm)", alignItems: "start" }}>
              {entries.map(renderField)}
            </Box>
          ) : title === "Datasets" ? (
            <DatasetsPanels named={namedDatasets} delivery={entries} file={settings.file} host={host} onCheck={onCheck}
              renderField={renderField} />
          ) : title === "Uploads" ? (
            <SettingsPanel label="Uploads" tone="violet"
              note="Data copied from here to this host: when to ask first, and how many transfers run at once.">
              <SimpleGrid cols={{ base: 1, sm: 2 }}>{entries.map(renderField)}</SimpleGrid>
            </SettingsPanel>
          ) : title === "Scheduler" ? <SimpleGrid cols={{ base: 1, sm: 2 }}>{entries.map(renderField)}</SimpleGrid> : entries.map(renderField)}
        </Stack>
      ))}
      {host !== null && (settings.is_default
        ? <Group><Badge variant="light">the default host</Badge></Group>
        : <Checkbox label="Make it the default host" checked={makeDefault} onChange={(event) => setMakeDefault(event.currentTarget.checked)} />)}
      {plan.error && <ErrorPanel error={plan.error} title="Cannot save" />}
      {save.error && <ErrorPanel error={save.error} title="Not saved" />}
      <Group>
        <Button onClick={() => plan.mutate(body)} disabled={!dirty || wrong} loading={plan.isPending}>Review the change</Button>
        <Button variant="default" disabled={!dirty} onClick={() => { setTexts({}); setMakeDefault(false); plan.reset(); }}>Undo</Button>
      </Group>
      {plan.data && (
        <ConfirmChange file={plan.data.file} diff={plan.data.diff} saving={save.isPending} onClose={plan.reset}
          onSave={() => { save.mutate(body); plan.reset(); }} />
      )}
      <Text size="sm" fw={600}>Changed by hand</Text>
      <Text size="xs" c="dimmed">These can make commands run or move where things go, so they are only shown here.</Text>
      <Accordion variant="contained" multiple>
        {byHand.map((entry) => <ByHand key={entry.path} entry={entry} file={settings.file} host={host} onCheck={onCheck}
          label={entry.path === "datasets" ? "Named datasets" : undefined} />)}
      </Accordion>
    </Stack>
  );
}

function nothing() {}

export function HostSettingsForm({ host, onDirty = nothing }: { host: string; onDirty?: (dirty: boolean) => void }) {
  const query = useDomain("/api/v1/hosts/{host}/settings", { params: { path: { host } } }, { refetchOnWindowFocus: false });
  const plan = useDomainChange("/api/v1/hosts/{host}/settings/plan", { host });
  const save = useDomainChange("/api/v1/hosts/{host}/settings", { host });
  const changed = useSettingsChanged();
  return (
    <Loading query={query}>
      {(settings) => (
        <SettingsFields key={settings.sha256} settings={settings} host={host} plan={plan} onDirty={onDirty} onCheck={() => void query.refetch()}
          save={{ ...save, mutate: (body) => save.mutate(body, { onSuccess: changed }) }} />
      )}
    </Loading>
  );
}

export function ProjectSettingsForm() {
  const query = useDomain("/api/v1/project-settings", {}, { refetchOnWindowFocus: false });
  const plan = useDomainChange("/api/v1/project-settings/plan");
  const save = useDomainChange("/api/v1/project-settings");
  const changed = useSettingsChanged();
  return (
    <Loading query={query}>
      {(settings) => (
        <SettingsFields key={settings.sha256} settings={settings} host={null} onDirty={nothing} onCheck={() => void query.refetch()}
          plan={{ ...plan, mutate: ({ expected_sha256, changes }) => plan.mutate({ expected_sha256, changes }) }}
          save={{ ...save, mutate: ({ expected_sha256, changes }) => save.mutate({ expected_sha256, changes }, { onSuccess: changed }) }} />
      )}
    </Loading>
  );
}

/** A host's settings as a page: leaving it with changes not saved asks first. */
export function HostSettingsPage({ host }: { host: string }) {
  const [dirty, setDirty] = useState(false);
  const leaving = useUnsavedChanges(dirty);
  return (
    <Stack maw={920}>
      <BackLink to="/hosts/$host" params={{ host }}>Back to host {host}</BackLink>
      <Text size="lg" fw={600}>Settings of <Code fz="inherit">{host}</Code></Text>
      {leaving}
      <HostSettingsForm host={host} onDirty={setDirty} />
    </Stack>
  );
}
