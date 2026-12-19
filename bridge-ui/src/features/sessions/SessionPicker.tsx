/** Choosing the session a new mission runs, laid out like the canvas's insert picker: a search on top; the
 * session types on the left, each with how many sessions match; in the middle, that type's sessions as cards
 * (name, when it changed) under their folders (from the campaign's folder), the pinned ones first; on the right, the chosen session:
 * where it is, when it changed, its components, the missions that run it. A click chooses, a double click (or
 * Enter) takes it; the arrow keys move the choice. */

import { Badge, Button, Group, NavLink, Paper, ScrollArea, SimpleGrid, Stack, Text, TextInput, UnstyledButton } from "@mantine/core";
import { type KeyboardEvent, useMemo, useState } from "react";

import { useDomain } from "../../api/hooks";
import { ago } from "../../ui/format";
import type { Campaign, Reference } from "../campaigns/campaigns";
import { usePinnedFiles } from "../configs/pinnedFiles";
import { sessionReferences } from "./SessionCard";
import { type ConfigFile, countsByType, nameOf, sessionFolders, typeLabel } from "./sessions";

/** A folder as the picker heads it: from the campaign's folder when it is in it. */
function folderLabel(folder: string, campaign: Campaign): string {
  if (folder === campaign.folder) return "(the campaign's folder)";
  return `${folder.startsWith(`${campaign.folder}/`) ? folder.slice(campaign.folder.length + 1) : folder}/`;
}

/** A session as a card (its folder heads the cards it is among): its name, when it changed. */
function SessionChoice({ session, chosen, onChoose, onTake }: {
  session: ConfigFile; chosen: boolean; onChoose: () => void; onTake: () => void;
}) {
  return (
    <UnstyledButton onClick={onChoose} onDoubleClick={onTake} aria-label={session.path} aria-pressed={chosen}>
      <Paper withBorder p="xs" h="100%" style={{ borderColor: chosen ? "var(--neon-contrast, var(--mantine-color-cyan-5))" : undefined,
        borderWidth: chosen ? 2 : 1 }}>
        <Text size="sm" ff="monospace" fw={600} style={{ overflowWrap: "anywhere" }}>{nameOf(session.path)}</Text>
        <Group gap={4} mt={4}>
          {session.modified && <Text size="xs" c="dimmed">changed {ago(session.modified)}</Text>}
          {session.problem && <Badge size="xs" color="red" variant="light">cannot be read</Badge>}
        </Group>
      </Paper>
    </UnstyledButton>
  );
}

/** The chosen session, said: where it is, its type, when it changed, its components, what runs it. */
function ChosenSession({ session, references }: { session: ConfigFile; references: Reference[] }) {
  const read = useDomain("/api/v1/configs/{path}", { params: { path: { path: session.path } } }, { staleTime: 30_000 });
  const { runBy } = sessionReferences(references, session.path);
  return (
    <Stack gap={6} aria-label="Chosen session">
      <Text size="sm" ff="monospace" fw={700} style={{ overflowWrap: "anywhere" }}>{nameOf(session.path)}</Text>
      <Text size="xs" c="dimmed" ff="monospace" style={{ overflowWrap: "anywhere" }}>{session.path}</Text>
      <Text size="xs">
        {session.session_type ? `${typeLabel(session.session_type)} session` : "Session of a type not known"}
        {session.modified ? ` · changed ${ago(session.modified)}` : ""}
      </Text>
      {session.problem && <Text size="xs" c="red">{session.problem}</Text>}
      <Text size="xs" fw={700} c="dimmed" tt="uppercase" mt="xs">Components</Text>
      {read.isLoading ? <Text size="xs" c="dimmed">reading…</Text> : (
        <Group gap={4}>
          {(read.data?.components ?? []).map((item) => (
            <Badge key={item.instance} size="xs" variant="light" tt="none">{item.instance}</Badge>
          ))}
          {!read.isLoading && (read.data?.components ?? []).length === 0 && <Text size="xs" c="dimmed">none read</Text>}
        </Group>
      )}
      <Text size="xs" fw={700} c="dimmed" tt="uppercase" mt="xs">Run by</Text>
      {runBy.length === 0 ? <Text size="xs" c="dimmed">no mission yet</Text>
        : runBy.map((path) => <Text key={path} size="xs" ff="monospace" style={{ overflowWrap: "anywhere" }}>{path}</Text>)}
    </Stack>
  );
}

/** `campaign`'s sessions (`files`, as the config graph has them) to choose from; `onTake` builds a mission
 * from the one taken. */
export function SessionPicker({ campaign, files, references, types, onTake, onClose }: {
  campaign: Campaign;
  files: ConfigFile[];
  references: Reference[];
  /** The session types there are (the bridge's), Training first. */
  types: string[];
  onTake: (path: string) => void;
  onClose: () => void;
}) {
  const pins = usePinnedFiles();
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  // Matching by name or folder: the whole path, as the campaign's session list filters.
  const matching = useMemo(() => {
    const words = search.trim().toLowerCase();
    return files.filter((file) => file.path.toLowerCase().includes(words));
  }, [files, search]);
  const counts = countsByType(matching);
  const shownTypes = [...types].sort((a, b) => Number(b === "training") - Number(a === "training"));
  // The type opened: the one clicked, until the search changes; then the first type with a match.
  const [asked, setAsked] = useState<{ type: string; search: string } | null>(null);
  const firstMatching = shownTypes.find((type) => (counts.get(type) ?? 0) > 0);
  const sessionType = asked !== null && (asked.search === search || (counts.get(asked.type) ?? 0) > 0) ? asked.type
    : firstMatching ?? asked?.type ?? shownTypes[0] ?? "training";
  const pinned = sessionFolders(matching.filter((file) => pins.isPinned(file.path)), sessionType, "").flatMap(({ sessions }) => sessions);
  const folders = sessionFolders(matching.filter((file) => !pins.isPinned(file.path)), sessionType, "");
  // Every card shown, in order: what the arrow keys move along.
  const shown = [...pinned, ...folders.flatMap(({ sessions }) => sessions)];
  const current = shown.find((file) => file.path === chosen) ?? null;
  const take = (path: string) => onTake(path);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && current) {
      event.preventDefault();
      take(current.path);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    if (shown.length === 0) return;
    const at = current ? shown.indexOf(current) : -1;
    const next = event.key === "ArrowDown" ? Math.min(shown.length - 1, at + 1) : Math.max(0, at < 0 ? 0 : at - 1);
    setChosen(shown[next]!.path);
  };
  const card = (session: ConfigFile) => (
    <SessionChoice key={session.path} session={session} chosen={session.path === current?.path}
      onChoose={() => setChosen(session.path)} onTake={() => take(session.path)} />
  );
  const group = (label: string, sessions: ConfigFile[], ariaLabel: string) => (
    <Stack key={ariaLabel} gap={6} aria-label={ariaLabel}>
      <Text size="xs" fw={700} c="dimmed" ff="monospace">{label}</Text>
      <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="xs">{sessions.map(card)}</SimpleGrid>
    </Stack>
  );
  return (
    <Stack gap="sm" onKeyDown={onKeyDown}>
      <Text size="sm" c="dimmed">What its experiments start from: one of {campaign.name}'s sessions.</Text>
      <TextInput placeholder="Search by name or folder" value={search} onChange={(event) => setSearch(event.currentTarget.value)}
        data-autofocus aria-label="Search sessions" />
      <Group align="stretch" wrap="nowrap" gap="sm" mih="50vh">
        <Stack gap={2} w={180} style={{ flex: "none" }} aria-label="Session types">
          {shownTypes.map((type) => (
            <NavLink key={type} component="button" label={typeLabel(type)} active={type === sessionType} aria-pressed={type === sessionType}
              onClick={() => setAsked({ type, search })}
              opacity={(counts.get(type) ?? 0) === 0 ? 0.5 : 1}
              rightSection={<Badge size="xs" variant="light">{counts.get(type) ?? 0}</Badge>} />
          ))}
        </Stack>
        <ScrollArea.Autosize mah="60vh" style={{ flex: 1, minWidth: 0 }}>
          <Stack gap="md" aria-label="Sessions">
            {shown.length === 0 && (
              <Text size="sm" c="dimmed">{search ? "No session matches" : `No ${sessionType} sessions in ${campaign.name}`}</Text>
            )}
            {pinned.length > 0 && group("PINNED", pinned, "Pinned")}
            {folders.map(({ folder, sessions }) => group(folderLabel(folder, campaign), sessions, `Folder ${folder}`))}
          </Stack>
        </ScrollArea.Autosize>
        <Paper withBorder p="sm" w={280} style={{ flex: "none" }}>
          {current ? <ChosenSession session={current} references={references} />
            : <Text size="sm" c="dimmed">Choose a session to see what it holds.</Text>}
        </Paper>
      </Group>
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>Cancel</Button>
        <Button disabled={current === null} onClick={() => current && take(current.path)}>Build it</Button>
      </Group>
    </Stack>
  );
}
