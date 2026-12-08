/** A campaign's sessions: by type (a vertical tab each), by folder, as cards (`SessionCard`),
 * filtered by name; each opens in the main area, or starts a mission. **New session**
 * writes one in the campaign, its fields as the bridge describes a
 * session_config (`/session-config`). */

import { Badge, Button, Group, Input, Modal, NumberInput, SegmentedControl, Select, Stack, Tabs, Text, TextInput } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { useDomain, useDomainChange } from "../../api/hooks";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { LoadOlder, useRecent } from "../../ui/recent";
import { type Campaign, lengthLabel, type Reference } from "../campaigns/campaigns";
import { useComponentsPackage, useProjectCatalog } from "../components/projectCatalog";
import { PinFile, usePinnedFiles } from "../configs/pinnedFiles";
import { SessionCard } from "./SessionCard";
import { type ConfigFile, countsByType, sessionFolders, typeLabel } from "./sessions";

/** The queries a new or moved file changes. */
export const FILE_QUERIES = ["/api/v1/config-graph", "/api/v1/campaigns", "/api/v1/campaigns/{name}", "/api/v1/outside-campaigns"];

export function NewSession({ campaign, types, sessionType, onClose }: {
  campaign: Campaign;
  types: string[];
  sessionType: string;
  onClose: () => void;
}) {
  const described = useDomain("/api/v1/session-config", {}, { staleTime: Infinity });
  const create = useDomainChange("/api/v1/sessions/new");
  const queries = useQueryClient();
  const navigate = useNavigate();
  const [kind, setKind] = useState(sessionType);
  const [name, setName] = useState("");
  const [componentsPackage, setComponentsPackage] = useState("");
  const [sessionsDir, setSessionsDir] = useState("runs");
  const [seed, setSeed] = useState<number | string>(0);
  // How long it runs: exactly one of the fields the bridge names (the first until another is picked).
  const lengths = described.data?.run_length ?? [];
  const [picked, setUnit] = useState<string | null>(null);
  const unit = picked ?? lengths[0] ?? null;
  const [length, setLength] = useState<number | string>("");
  const ready = name.trim() !== "" && componentsPackage.trim() !== "" && sessionsDir.trim() !== "" && unit !== null &&
    Number(length) >= 1;
  const submit = () =>
    create.mutate(
      {
        name: name.trim(),
        session_type: kind,
        campaign: campaign.name,
        session_config: {
          rng_seed: Number(seed),
          sessions_dir: sessionsDir.trim(),
          components_package: componentsPackage.trim(),
          [unit!]: Number(length),
        },
      },
      {
        onSuccess: (saved) => {
          for (const key of FILE_QUERIES) void queries.invalidateQueries({ queryKey: [key] });
          onClose();
          void navigate({ to: "/sessions/$", params: { _splat: saved.path } });
        },
      },
    );
  return (
    <Stack>
      <Select label="Session type" data={types.map((value) => ({ value, label: typeLabel(value) }))} value={kind}
        onChange={(value) => value && setKind(value)} allowDeselect={false} />
      <TextInput
        label="Name"
        description={`written as ${campaign.folder}/sessions/${name.trim() || "<name>"}.yaml`}
        placeholder="vit/small"
        value={name}
        onChange={(event) => setName(event.currentTarget.value)}
        data-autofocus
      />
      <TextInput label="Components package" placeholder="my_project.components" value={componentsPackage}
        onChange={(event) => setComponentsPackage(event.currentTarget.value)} />
      <Group grow>
        <TextInput label="Sessions directory" value={sessionsDir} onChange={(event) => setSessionsDir(event.currentTarget.value)} />
        <NumberInput label="Random seed" value={seed} onChange={setSeed} allowDecimal={false} />
      </Group>
      {described.error && <ErrorPanel error={described.error} title="Could not read session_config fields" />}
      {unit !== null && (
        <Input.Wrapper label="Length" description="how long it runs: exactly one of these" required>
          <Group gap="sm" mt={4} wrap="nowrap" align="flex-end">
            <SegmentedControl size="xs" aria-label="Length in" value={unit} onChange={setUnit}
              data={lengths.map((field) => ({ value: field, label: lengthLabel(field).choice }))} />
            <NumberInput aria-label={lengthLabel(unit).input} value={length} onChange={setLength} min={1}
              allowDecimal={false} w={140} />
          </Group>
        </Input.Wrapper>
      )}
      {create.error && <ErrorPanel error={create.error} title="Session not created" />}
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={submit} disabled={!ready} loading={create.isPending}>
          Create
        </Button>
      </Group>
    </Stack>
  );
}

/** The sessions among `files` (a campaign's), with New session for `campaign`. */
/** The cards side by side, as many as fit the width. */
const CARD_GRID = { display: "grid", gap: "var(--mantine-spacing-sm)", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 320px), 1fr))" } as const;

export function SessionList({ files, references, campaign }: { files: ConfigFile[]; references: Reference[]; campaign: Campaign }) {
  const types = useDomain("/api/v1/session-types", {}, { staleTime: Infinity });
  const pins = usePinnedFiles();
  const [componentsPackage] = useComponentsPackage();
  const { components } = useProjectCatalog(componentsPackage);
  const [sessionType, setSessionType] = useState("training");
  const [filter, setFilter] = useState("");
  const [creating, setCreating] = useState(false);
  const counts = countsByType(files);
  // Training first: most sessions are.
  const shownTypes = [...(types.data ?? ["training"])].sort((a, b) => Number(b === "training") - Number(a === "training"));
  // A week of sessions unless asked for older ones; a name typed searches them all.
  const { shown, older, showOlder } = useRecent(files, (file) => file.modified, (file) => pins.isPinned(file.path));
  const matching = filter ? files : shown;
  const pinned = sessionFolders(matching.filter((file) => pins.isPinned(file.path)), sessionType, filter)
    .flatMap(({ sessions }) => sessions);
  const folders = sessionFolders(matching.filter((file) => !pins.isPinned(file.path)), sessionType, filter);
  const card = (session: ConfigFile) => (
    <SessionCard key={session.path} session={session} references={references} campaign={campaign} catalog={components}
      pin={<PinFile path={session.path} pins={pins} />} />
  );
  return (
    <Stack gap="sm">
      <Group gap="xs" wrap="nowrap">
        <TextInput size="xs" placeholder="Filter by name" aria-label="Filter sessions" value={filter} maw={420}
          onChange={(event) => setFilter(event.currentTarget.value)} style={{ flex: 1 }} />
        <Button size="xs" variant="light" ml="auto" leftSection={<ActionGlyph action="insert" />} onClick={() => setCreating(true)}>
          New session
        </Button>
      </Group>
      <Tabs orientation="vertical" variant="pills" value={sessionType} onChange={(value) => value && setSessionType(value)}>
        <Tabs.List miw={170} style={{ flexShrink: 0 }}>
          {shownTypes.map((type) => (
            <Tabs.Tab key={type} value={type} rightSection={<Badge size="xs" variant="default">{counts.get(type) ?? 0}</Badge>}>
              {typeLabel(type)}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        <Stack gap="md" pl="md" style={{ flex: 1, minWidth: 0 }} aria-label="Sessions">
          {folders.length === 0 && pinned.length === 0 && (
            <Text size="sm" c="dimmed">
              {filter ? "No session matches" : `No ${sessionType} sessions in ${campaign.name} yet: make one with New session.`}
            </Text>
          )}
          {pinned.length > 0 && (
            <Stack gap={6}>
              <Text size="xs" fw={700} c="dimmed" tt="uppercase">Pinned</Text>
              <div style={CARD_GRID}>{pinned.map(card)}</div>
            </Stack>
          )}
          {folders.map(({ folder, sessions }) => (
            <Stack key={folder} gap={6} aria-label={`Folder ${folder}`}>
              <Text size="xs" fw={700} c="dimmed" ff="monospace">
                {folder.startsWith(`${campaign.folder}/`) ? folder.slice(campaign.folder.length + 1) : folder}/
              </Text>
              <div style={CARD_GRID}>{sessions.map(card)}</div>
            </Stack>
          ))}
          {pins.error && <Text size="xs" c="red">This browser could not save the pinned files.</Text>}
          {!filter && <LoadOlder older={older} onClick={showOlder} />}
        </Stack>
      </Tabs>
      <Modal opened={creating} onClose={() => setCreating(false)} title="New session" overlayProps={{ blur: 2 }}>
        <NewSession campaign={campaign} types={shownTypes} sessionType={sessionType} onClose={() => setCreating(false)} />
      </Modal>
    </Stack>
  );
}
