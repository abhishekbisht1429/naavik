/** A campaign's sessions: by type (a vertical tab each), by folder, as cards (`SessionCard`),
 * filtered by name; each opens in the main area, or starts a mission. **New session**
 * writes one in the campaign, its fields as the bridge describes a
 * session_config (`/session-config`), checked as typing settles (`/sessions/new/check`): each problem shows
 * on its field, and Create waits for a clean check. */

import { Alert, Button, Group, Input, List, Loader, Modal, NumberInput, SegmentedControl, Select, Stack, Tabs, Text, TextInput } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import type { ApiError } from "../../api/client";
import { useDomain, useDomainChange, useDomainPost } from "../../api/hooks";
import type { Model } from "../../api/models";
import { useDebounced } from "../../ui/debounce";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { LoadOlder, PinnedLine, useRecent } from "../../ui/recent";
import { type Campaign, lengthLabel, type Reference } from "../campaigns/campaigns";
import { PinFile, usePinnedFiles } from "../configs/pinnedFiles";
import { SessionCard } from "./SessionCard";
import { SideTabList } from "../../ui/SideTabList";
import { type ConfigFile, countsByType, folderOf, nameOf, sessionFolders, typeLabel } from "./sessions";
import { SortControl, sortedBy, useListOrder } from "../../ui/listOrder";

/** The queries a new or moved file changes. */
export const FILE_QUERIES = ["/api/v1/config-graph", "/api/v1/campaigns", "/api/v1/campaigns/{name}", "/api/v1/outside-campaigns",
  "/api/v1/graphs/file-and-launch"];

/** How long typing settles before a new session is checked. */
export const NEW_SESSION_CHECK_AFTER_MS = 300;

/** The problems of a new session by field (`name`, `campaign`, `session_type`, `session_config.<field>`): the
 * check's, and those of a refused Create (each located at its field). */
function fieldProblems(checked: Model<"NewSessionPlanView"> | undefined, refused: ApiError | null) {
  const byField = new Map<string, string[]>(Object.entries(checked?.field_problems ?? {}));
  const general = [...(checked?.problems ?? [])];
  for (const problem of refused?.problems ?? []) {
    const field = problem.location?.path.join(".");
    if (field) byField.set(field, [...(byField.get(field) ?? []), problem.message]);
    else general.push(problem.message);
  }
  if (refused && !refused.problems.length) general.push(refused.message);
  return { on: (field: string) => byField.get(field)?.join("; ") || undefined, byField, general };
}

export function NewSession({ campaign, types, sessionType, onClose }: {
  campaign: Campaign;
  types: string[];
  sessionType: string;
  onClose: () => void;
}) {
  const create = useDomainChange("/api/v1/sessions/new");
  const queries = useQueryClient();
  const navigate = useNavigate();
  const [kind, setKind] = useState(sessionType);
  // Of a session of the chosen type: an analysis takes no run length (it runs one pass).
  const described = useDomain("/api/v1/session-config", { params: { query: { session_type: kind } } }, { staleTime: Infinity });
  const [name, setName] = useState("");
  const [componentsPackage, setComponentsPackage] = useState("");
  const [sessionsDir, setSessionsDir] = useState("runs");
  const [seed, setSeed] = useState<number | string>(0);
  // How long it runs: exactly one of the fields the bridge names for its type (the first until another is
  // picked); none named: the type takes no length, and none is asked.
  const lengths = described.data?.run_length ?? [];
  const [picked, setUnit] = useState<string | null>(null);
  const unit = picked !== null && lengths.includes(picked) ? picked : lengths[0] ?? null;
  const [length, setLength] = useState<number | string>("");
  const lengthGiven = described.data !== undefined && (unit === null || length !== "");
  const filled = name.trim() !== "" && componentsPackage.trim() !== "" && sessionsDir.trim() !== "" && lengthGiven;
  const body = useMemo(() => ({
    name: name.trim(),
    session_type: kind,
    campaign: campaign.name,
    session_config: {
      rng_seed: Number(seed),
      sessions_dir: sessionsDir.trim(),
      components_package: componentsPackage.trim(),
      ...(unit ? { [unit]: Number(length) } : {}),
    },
  }), [name, kind, campaign.name, seed, sessionsDir, componentsPackage, unit, length]);
  // Checked as typing settles, once every field has something: each problem shows on its field.
  const settled = useDebounced(filled ? body : null, NEW_SESSION_CHECK_AFTER_MS);
  const checked = useDomainPost("/api/v1/sessions/new/check", settled);
  const current = filled && settled === body && !checked.isFetching && !checked.isPlaceholderData;
  const problems = fieldProblems(current ? checked.data : undefined, create.error);
  const checking = filled && !current && !checked.error;
  const submit = () =>
    create.mutate(body, {
      onSuccess: (saved) => {
        for (const key of FILE_QUERIES) void queries.invalidateQueries({ queryKey: [key] });
        onClose();
        void navigate({ to: "/sessions/$", params: { _splat: saved.path } });
      },
    });
  const edited = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    create.reset();
  };
  const packageChecking = checking && Boolean(componentsPackage.trim());
  // A folder or file path is written as the dotted name the project's code imports it by.
  const written = current ? checked.data?.components_package : undefined;
  const savedAs = written && written !== componentsPackage.trim() ? written : null;
  return (
    <Stack>
      <Select label="Session type" data={types.map((value) => ({ value, label: typeLabel(value) }))} value={kind}
        onChange={(value) => value && edited(setKind)(value)} allowDeselect={false} error={problems.on("session_type")} />
      <TextInput
        label="Name"
        description={`written as ${campaign.folder}/sessions/${name.trim() || "<name>"}.yaml`}
        placeholder="vit/small"
        value={name}
        onChange={(event) => edited(setName)(event.currentTarget.value)}
        error={problems.on("name") ?? problems.on("campaign")}
        data-autofocus
      />
      <TextInput label="Components package" placeholder="my_project.components, or its folder: src/my_project/components"
        value={componentsPackage}
        description={savedAs ? `saved as ${savedAs}` : undefined}
        onChange={(event) => edited(setComponentsPackage)(event.currentTarget.value)}
        error={problems.on("session_config.components_package")}
        rightSection={packageChecking ? <Loader size="xs" aria-label="checking the components package" /> : null} />
      <Group grow align="flex-start">
        <TextInput label="Sessions directory" value={sessionsDir} onChange={(event) => edited(setSessionsDir)(event.currentTarget.value)}
          error={problems.on("session_config.sessions_dir")} />
        <NumberInput label="Random seed" value={seed} onChange={edited(setSeed)} allowDecimal={false}
          error={problems.on("session_config.rng_seed")} />
      </Group>
      {described.error && <ErrorPanel error={described.error} title="Could not read session_config fields" />}
      {unit !== null && (
        <Input.Wrapper label="Length" description="how long it runs: exactly one of these" required
          error={problems.on(`session_config.${unit}`)}>
          <Group gap="sm" mt={4} wrap="nowrap" align="flex-end">
            <SegmentedControl size="xs" aria-label="Length in" value={unit} onChange={edited(setUnit)}
              data={lengths.map((field) => ({ value: field, label: lengthLabel(field).choice }))} />
            <NumberInput aria-label={lengthLabel(unit).input} value={length} onChange={edited(setLength)} min={1}
              allowDecimal={false} w={140} />
          </Group>
        </Input.Wrapper>
      )}
      {checked.error && <ErrorPanel error={checked.error} title="Could not check the session" />}
      {problems.general.length > 0 && (
        <Alert color="red" title="Session not created" role="alert">
          <List size="sm">{problems.general.map((message) => <List.Item key={message}>{message}</List.Item>)}</List>
        </Alert>
      )}
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={submit} disabled={!current || !checked.data?.saveable || create.isError} loading={create.isPending}>
          Create
        </Button>
      </Group>
    </Stack>
  );
}

/** The sessions among `files` (a campaign's), with New session for `campaign`. */
export function SessionList({ files, references, campaign }: { files: ConfigFile[]; references: Reference[]; campaign: Campaign }) {
  const types = useDomain("/api/v1/session-types", {}, { staleTime: Infinity });
  const pins = usePinnedFiles();
  const [sessionType, setSessionType] = useState("training");
  const [filter, setFilter] = useState("");
  const [creating, setCreating] = useState(false);
  const counts = countsByType(files);
  // Training first: most sessions are.
  const shownTypes = [...(types.data ?? ["training"])].sort((a, b) => Number(b === "training") - Number(a === "training"));
  // A week of sessions unless asked for older ones; a name typed searches them all.
  const { shown, older, showOlder } = useRecent(files, (file) => file.modified, (file) => pins.isPinned(file.path));
  const matching = filter ? files : shown;
  const [order, setOrder] = useListOrder("campaign-sessions", ["edited", "name", "folder"]);
  const sorted = (sessions: ConfigFile[]) => sortedBy(sessions, order, { nameOf: (file) => nameOf(file.path), modifiedOf: (file) => file.modified });
  const pinned = sorted(sessionFolders(matching.filter((file) => pins.isPinned(file.path)), sessionType, filter)
    .flatMap(({ sessions }) => sessions));
  const folders = sessionFolders(matching.filter((file) => !pins.isPinned(file.path)), sessionType, filter);
  // Not by folder: one list, each card saying its folder.
  const others = order === "folder" ? [] : sorted(folders.flatMap(({ sessions }) => sessions));
  const folderText = (folder: string) => `${folder.startsWith(`${campaign.folder}/`) ? folder.slice(campaign.folder.length + 1) : folder}/`;
  const card = (session: ConfigFile, headed = false) => (
    <SessionCard key={session.path} session={session} references={references} campaign={campaign}
      pin={<PinFile path={session.path} pins={pins} />} folder={headed ? undefined : folderText(folderOf(session.path))} />
  );
  return (
    <Stack gap="sm">
      <Group gap="xs" wrap="nowrap">
        <TextInput size="xs" placeholder="Filter by name" aria-label="Filter sessions" value={filter} maw={420}
          onChange={(event) => setFilter(event.currentTarget.value)} style={{ flex: 1 }} />
        <SortControl label="Sort sessions" value={order} orders={["edited", "name", "folder"]} onChange={setOrder} />
        <Button size="xs" variant="light" ml="auto" leftSection={<ActionGlyph action="insert" />} onClick={() => setCreating(true)}>
          New session
        </Button>
      </Group>
      <Tabs orientation="vertical" variant="pills" value={sessionType} onChange={(value) => value && setSessionType(value)}>
        <SideTabList tabs={shownTypes.map((type) => ({ value: type, label: typeLabel(type), count: counts.get(type) ?? 0 }))} />
        <Stack gap="md" pl="md" style={{ flex: 1, minWidth: 0 }} aria-label="Sessions">
          {folders.length === 0 && pinned.length === 0 && (
            <Text size="sm" c="dimmed">
              {filter ? "No session matches" : `No ${sessionType} sessions in ${campaign.name} yet: make one with New session.`}
            </Text>
          )}
          {pinned.length > 0 && (
            <Stack gap={6}>
              <Text size="xs" fw={700} c="dimmed" tt="uppercase">Pinned</Text>
              <Stack gap="xs">{pinned.map((session) => card(session))}</Stack>
            </Stack>
          )}
          {pinned.length > 0 && folders.length > 0 && <PinnedLine />}
          {order === "folder" ? folders.map(({ folder, sessions }) => (
            <Stack key={folder} gap={6} aria-label={`Folder ${folder}`}>
              <Text size="xs" fw={700} c="dimmed" ff="monospace">{folderText(folder)}</Text>
              <Stack gap="xs">{sessions.map((session) => card(session, true))}</Stack>
            </Stack>
          )) : <Stack gap="xs" aria-label="Sessions in order">{others.map((session) => card(session))}</Stack>}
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
