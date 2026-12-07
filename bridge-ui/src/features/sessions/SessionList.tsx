/** A campaign's sessions: by type (a tab each), by folder, filtered by
 * name; each opens in the main area, or starts a mission. **New session**
 * writes one in the campaign, its fields as the bridge describes a
 * session_config (`/session-config`). */

import { Badge, Button, Group, Input, Modal, NumberInput, SegmentedControl, Select, Stack, Tabs, Text, TextInput, Tooltip } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { useDomain, useDomainChange } from "../../api/hooks";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { AnchorLink } from "../../ui/links";
import { LoadOlder, useRecent } from "../../ui/recent";
import { type Campaign, lengthLabel } from "../campaigns/campaigns";
import { PinFile, usePinnedFiles } from "../configs/pinnedFiles";
import { type ConfigFile, countsByType, nameOf, sessionFolders, typeLabel } from "./sessions";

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
      {described.error && <ErrorPanel error={described.error} title="What a session_config holds cannot be read" />}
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
      {create.error && <ErrorPanel error={create.error} title="The session was not written" />}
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
export function SessionList({ files, campaign }: { files: ConfigFile[]; campaign: Campaign }) {
  const types = useDomain("/api/v1/session-types", {}, { staleTime: Infinity });
  const pins = usePinnedFiles();
  const [sessionType, setSessionType] = useState("training");
  const [filter, setFilter] = useState("");
  const [creating, setCreating] = useState(false);
  const counts = countsByType(files);
  const shownTypes = types.data ?? ["training"];
  // A week of sessions unless asked for older ones; a name typed searches them all.
  const { shown, older, showOlder } = useRecent(files, (file) => file.modified, (file) => pins.isPinned(file.path));
  const matching = filter ? files : shown;
  const pinned = sessionFolders(matching.filter((file) => pins.isPinned(file.path)), sessionType, filter)
    .flatMap(({ sessions }) => sessions);
  const folders = sessionFolders(matching.filter((file) => !pins.isPinned(file.path)), sessionType, filter);
  const row = (session: ConfigFile) => (
    <Group key={session.path} gap="xs" wrap="nowrap" justify="space-between">
      <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
        <PinFile path={session.path} pins={pins} />
        <Tooltip label={session.path} openDelay={500}>
          <AnchorLink to="/sessions/$" params={{ _splat: session.path }} size="sm" truncate>
            {nameOf(session.path)}
          </AnchorLink>
        </Tooltip>
        {session.problem && (
          <Tooltip label={session.problem} multiline w={320}>
            <Badge size="xs" color="red" variant="light">problem</Badge>
          </Tooltip>
        )}
      </Group>
      <AnchorLink to="/mission-files/new" search={{ from: session.path }} size="xs" c="dimmed"
        aria-label={`New mission from ${session.path}`}>
        <Group component="span" gap={4} wrap="nowrap"><ActionGlyph action="newMission" size={12} />mission</Group>
      </AnchorLink>
    </Group>
  );
  return (
    <Stack gap="sm">
      <Group gap="xs" wrap="nowrap">
        <TextInput size="xs" placeholder="filter by name" aria-label="Filter sessions" value={filter}
          onChange={(event) => setFilter(event.currentTarget.value)} style={{ flex: 1 }} />
        <Button size="xs" variant="light" leftSection={<ActionGlyph action="insert" />} onClick={() => setCreating(true)}>
          New session
        </Button>
      </Group>
      <Tabs value={sessionType} onChange={(value) => value && setSessionType(value)}>
        <Tabs.List>
          {shownTypes.map((type) => (
            <Tabs.Tab key={type} value={type}>
              {typeLabel(type)} ({counts.get(type) ?? 0})
            </Tabs.Tab>
          ))}
        </Tabs.List>
      </Tabs>
      <Stack gap="sm" aria-label="Sessions">
        {folders.length === 0 && pinned.length === 0 && (
          <Text size="sm" c="dimmed">
            {filter ? "no session matches" : `no ${sessionType} sessions in ${campaign.name}`}
          </Text>
        )}
        {pinned.length > 0 && <Stack gap={2}><Text size="xs" c="dimmed">Pinned</Text>{pinned.map(row)}</Stack>}
        {folders.map(({ folder, sessions }) => (
          <Stack key={folder} gap={2}>
            <Text size="xs" c="dimmed" ff="monospace">
              {folder.startsWith(`${campaign.folder}/`) ? folder.slice(campaign.folder.length + 1) : folder}/
            </Text>
            {sessions.map(row)}
          </Stack>
        ))}
        {pins.error && <Text size="xs" c="red">This browser could not save the pinned files.</Text>}
        {!filter && <LoadOlder older={older} onClick={showOlder} />}
      </Stack>
      <Modal opened={creating} onClose={() => setCreating(false)} title="New session" overlayProps={{ blur: 2 }}>
        <NewSession campaign={campaign} types={shownTypes} sessionType={sessionType} onClose={() => setCreating(false)} />
      </Modal>
    </Stack>
  );
}
