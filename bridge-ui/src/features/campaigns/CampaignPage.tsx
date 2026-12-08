/** One campaign: its missions (files, and New mission from one of its
 * sessions), its sessions (`SessionList`), its shared components (with
 * what uses each), and its launches. */

import { Badge, Button, Group, Modal, Select, Stack, Tabs, Text, TextInput, Title } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { useDomain } from "../../api/hooks";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { NavLinkLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { LoadOlder, useRecent } from "../../ui/recent";
import { GLOBAL, NewComponent } from "../components/ComponentsPage";
import { useComponentsPackage, useProjectCatalog } from "../components/projectCatalog";
import { useFileTimes } from "../configs/fileTimes";
import { PinFile, usePinnedFiles } from "../configs/pinnedFiles";
import { Launches } from "../launches/Launches";
import { GeneratedBadge, LaunchesInShort, useGeneratedMissionFiles, useLaunchedFiles } from "../missions/launchedFiles";
import { nameOf } from "../sessions/sessions";
import { SessionList } from "../sessions/SessionList";
import { type Campaign, usedBy } from "./campaigns";
import { SharedComponents } from "./CampaignsPage";

function NewMission({ campaign, onClose }: { campaign: Campaign; onClose: () => void }) {
  const navigate = useNavigate();
  const [session, setSession] = useState<string | null>(null);
  return (
    <Stack>
      <Select
        label="Session"
        description={`what its experiments start from: one of ${campaign.name}'s sessions`}
        searchable
        data-autofocus
        data={campaign.sessions.map((path) => ({ value: path, label: `${nameOf(path)} · ${path}` }))}
        value={session}
        onChange={setSession}
        nothingFoundMessage="no sessions in this campaign"
      />
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>
          Cancel
        </Button>
        <Button
          disabled={session === null}
          onClick={() => {
            onClose();
            void navigate({ to: "/missions/new", search: { from: session! } });
          }}
        >
          Build it
        </Button>
      </Group>
    </Stack>
  );
}

/** A campaign's mission files: its regular ones, then those generated from its session files. */
function missionFilesOf(campaign: Campaign, generated: Set<string>): string[] {
  return [...campaign.missions, ...campaign.sessions.filter((path) => generated.has(path))];
}

function Missions({ campaign, generated }: { campaign: Campaign; generated: Set<string> }) {
  const launched = useLaunchedFiles();
  const [creating, setCreating] = useState(false);
  const times = useFileTimes();
  const pins = usePinnedFiles();
  const files = missionFilesOf(campaign, generated);
  const { shown, older, showOlder } = useRecent(files, times, pins.isPinned);
  return (
    <Stack gap="sm">
      <Group>
        <Button size="xs" variant="light" leftSection={<ActionGlyph action="newMission" />} onClick={() => setCreating(true)} disabled={campaign.sessions.length === 0}>
          New mission
        </Button>
        {campaign.sessions.length === 0 && (
          <Text size="xs" c="dimmed">
            a mission runs the campaign's sessions: make one first
          </Text>
        )}
      </Group>
      <Stack gap={4} aria-label="Mission files">
        {files.length === 0 && (
          <Text size="sm" c="dimmed">
            no mission files yet
          </Text>
        )}
        {shown.map((path) => (
          <Group key={path} gap={4} wrap="nowrap">
            <PinFile path={path} pins={pins} />
            <NavLinkLink to="/missions/$" params={{ _splat: path }}
              label={<Group gap={6} wrap="nowrap"><Text size="sm" fw={600}>{nameOf(path)}</Text>{generated.has(path) && <GeneratedBadge />}</Group>}
              description={
                <>
                  <Text size="xs" c="dimmed" ff="monospace" style={{ overflowWrap: "anywhere" }}>{path}</Text>
                  <LaunchesInShort launched={launched.byPath.get(path)} />
                </>
              } />
          </Group>
        ))}
        {pins.error && <Text size="xs" c="red">This browser could not save the pinned files.</Text>}
        <LoadOlder older={older} onClick={showOlder} />
      </Stack>
      <Modal opened={creating} onClose={() => setCreating(false)} title="New mission" overlayProps={{ blur: 2 }}>
        <NewMission campaign={campaign} onClose={() => setCreating(false)} />
      </Modal>
    </Stack>
  );
}

function Sessions({ campaign }: { campaign: Campaign }) {
  const graph = useDomain("/api/v1/config-graph", {});
  if (graph.error) return <ErrorPanel error={graph.error} />;
  const own = new Set(campaign.sessions);
  return <SessionList files={(graph.data?.files ?? []).filter((file) => own.has(file.path))}
    references={graph.data?.references ?? []} campaign={campaign} />;
}

/** The shared components its sessions may include, by level (vertical tabs): this campaign's, and
 * the global ones (every campaign's); filtered by name, registered component or category; each level
 * makes a new one. */
function Shared({ campaign }: { campaign: Campaign }) {
  const graph = useDomain("/api/v1/config-graph", {});
  const outside = useDomain("/api/v1/outside-campaigns", {});
  const [componentsPackage] = useComponentsPackage();
  const { components } = useProjectCatalog(componentsPackage);
  const [filter, setFilter] = useState("");
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState("campaign");
  const files = graph.data?.files ?? [];
  const references = graph.data?.references ?? [];
  const levels = [
    { tab: "campaign", title: "This campaign", level: campaign.name, paths: campaign.shared_components,
      moveTo: { level: "repository", campaign: null } as const,
      empty: "None yet: share a component from one of its sessions (Share in campaign), or make one." },
    { tab: "global", title: "Global components", level: GLOBAL, paths: outside.data?.shared_components ?? [],
      moveTo: { level: "campaign", campaign: campaign.name } as const,
      empty: "None yet: share a component from a session (Share globally), or make one." },
  ];
  return (
    <Stack gap="sm" aria-label="Shared components">
      <Group gap="xs" wrap="nowrap">
        <TextInput size="xs" style={{ flex: 1 }} maw={420} aria-label="Filter shared components"
          placeholder="Filter by name, component class or category" value={filter} onChange={(event) => setFilter(event.currentTarget.value)} />
        <Button size="xs" variant="light" ml="auto" leftSection={<ActionGlyph action="insert" />} onClick={() => setCreating(true)}>
          New shared component
        </Button>
      </Group>
      <Tabs orientation="vertical" value={open} onChange={(value) => value && setOpen(value)} variant="pills">
        <Tabs.List miw={170} style={{ flexShrink: 0 }}>
          {levels.map((level) => (
            <Tabs.Tab key={level.tab} value={level.tab} rightSection={<Badge size="xs" variant="default">{level.paths.length}</Badge>}>
              {level.title}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        {levels.map((level) => (
          <Tabs.Panel key={level.tab} value={level.tab} pl="md" style={{ flex: 1, minWidth: 0 }}>
            <Stack gap="xs">
              {level.paths.length === 0 && <Text size="sm" c="dimmed">{level.empty}</Text>}
              <SharedComponents paths={level.paths} filter={filter} moveTo={level.moveTo}
                users={(path) => usedBy(files, references, path)} />
            </Stack>
          </Tabs.Panel>
        ))}
      </Tabs>
      <Modal opened={creating} onClose={() => setCreating(false)} title="New shared component" size="80%">
        {creating && <NewComponent catalog={components} campaign={campaign.name}
          level={open === "global" ? GLOBAL : campaign.name} onClose={() => setCreating(false)} />}
      </Modal>
    </Stack>
  );
}

/** A campaign page's tabs. */
export const CAMPAIGN_TABS = ["missions", "sessions", "shared", "launches"] as const;
export type CampaignTab = (typeof CAMPAIGN_TABS)[number];

/** The campaign page's address search: its open tab (missions when none). */
export function campaignTab(search: Record<string, unknown>): { tab?: CampaignTab } {
  return CAMPAIGN_TABS.includes(search.tab as CampaignTab) ? { tab: search.tab as CampaignTab } : {};
}

export function CampaignPage({ name, tab, onTab }: { name: string; tab: CampaignTab; onTab: (tab: CampaignTab) => void }) {
  const campaign = useDomain("/api/v1/campaigns/{name}", { params: { path: { name } } });
  const generated = useGeneratedMissionFiles();
  return (
    <Loading query={campaign}>
      {(data) => (
        <Stack>
          <Group gap="sm" align="baseline">
            <Title order={3}>{data.name}</Title>
            <Text size="sm" c="dimmed" ff="monospace">
              {data.folder}
            </Text>
          </Group>
          {data.problem ? (
            <Text c="red" size="sm">
              {data.problem}
            </Text>
          ) : (
            data.description && <Text size="sm">{data.description}</Text>
          )}
          <Tabs value={tab} onChange={(value) => value && onTab(value as CampaignTab)} keepMounted={false}>
            <Tabs.List>
              <Tabs.Tab value="missions">
                Missions <Badge size="xs" variant="default">{missionFilesOf(data, generated).length}</Badge>
              </Tabs.Tab>
              <Tabs.Tab value="sessions">
                Sessions <Badge size="xs" variant="default">{data.sessions.length}</Badge>
              </Tabs.Tab>
              <Tabs.Tab value="shared">
                Shared components <Badge size="xs" variant="default">{data.shared_components.length}</Badge>
              </Tabs.Tab>
              <Tabs.Tab value="launches">Launches</Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel value="missions" pt="sm">
              <Missions campaign={data} generated={generated} />
            </Tabs.Panel>
            <Tabs.Panel value="sessions" pt="sm">
              <Sessions campaign={data} />
            </Tabs.Panel>
            <Tabs.Panel value="shared" pt="sm">
              <Shared campaign={data} />
            </Tabs.Panel>
            <Tabs.Panel value="launches" pt="sm">
              <Launches campaign={data.name} />
            </Tabs.Panel>
          </Tabs>
        </Stack>
      )}
    </Loading>
  );
}
