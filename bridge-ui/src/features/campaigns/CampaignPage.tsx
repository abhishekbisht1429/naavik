/** One campaign: its missions (files, and New mission from one of its
 * sessions), its sessions (`SessionList`), its shared components (with
 * what uses each), and its launches. */

import { Badge, Button, Group, Modal, Stack, Tabs, Text, TextInput, Title } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { useDomain } from "../../api/hooks";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { Loading } from "../../ui/Loading";
import { LoadOlder, PinnedFirst, useRecent } from "../../ui/recent";
import { GLOBAL, NewComponent } from "../components/ComponentsPage";
import { useComponentsPackage, useProjectCatalog } from "../components/projectCatalog";
import { useFileTimes } from "../configs/fileTimes";
import { DeleteButton } from "../deletions/DeleteButton";
import { PinFile, usePinnedFiles } from "../configs/pinnedFiles";
import { Launches } from "../launches/Launches";
import { useGeneratedMissionFiles, useLaunchedFiles } from "../missions/launchedFiles";
import { MissionCard, missionNameOf } from "../missions/MissionCard";
import { type ConfigFile, typeLabel } from "../sessions/sessions";
import { SessionPicker } from "../sessions/SessionPicker";
import { SessionList } from "../sessions/SessionList";
import { type Campaign, MISSIONS_NOT_KNOWN, MIXED_MISSIONS, missionTabOf, missionTabs, type Reference, usedBy } from "./campaigns";
import { SharedComponents } from "./CampaignsPage";
import { SideTabList } from "../../ui/SideTabList";
import { SortControl, sortedBy, useListOrder } from "../../ui/listOrder";

/** New mission: the session it runs, chosen in a picker (`SessionPicker`). A session the config graph does
 * not list yet is offered all the same, under every type. */
function NewMission({ campaign, files, references, types, onClose }: {
  campaign: Campaign; files: ConfigFile[]; references: Reference[]; types: string[]; onClose: () => void;
}) {
  const navigate = useNavigate();
  const known = new Map(files.map((file) => [file.path, file]));
  const sessions = campaign.sessions.map((path): ConfigFile => known.get(path)
    ?? { path, kind: "session", problem: null, session_type: null, modified: null, runs_session_types: null, declared_name: null });
  return (
    <SessionPicker campaign={campaign} files={sessions} references={references} types={types} onClose={onClose}
      onTake={(path) => {
        onClose();
        void navigate({ to: "/missions/new", search: { from: path, openedFrom: "campaign" } });
      }} />
  );
}

/** A campaign's mission files: its regular ones, then those generated from its session files. */
function missionFilesOf(campaign: Campaign, generated: Set<string>): string[] {
  return [...campaign.missions, ...campaign.sessions.filter((path) => generated.has(path))];
}

/** A mission tab's name: its session type's, or Mixed, or Not known. */
function missionTabLabel(tab: string): string {
  return tab === MIXED_MISSIONS ? "Mixed" : tab === MISSIONS_NOT_KNOWN ? "Not known" : typeLabel(tab);
}

/** What a mission tab holds, said when it holds none. */
function noMissionsIn(tab: string, campaign: Campaign): string {
  return tab === MIXED_MISSIONS || tab === MISSIONS_NOT_KNOWN ? "none here now"
    : `No ${tab} missions in ${campaign.name} yet`;
}

/** The campaign's mission files in vertical tabs by the session type they run (`missionTabOf`). */
function Missions({ campaign, generated }: { campaign: Campaign; generated: Set<string> }) {
  const launched = useLaunchedFiles();
  const graph = useDomain("/api/v1/config-graph", {});
  const types = useDomain("/api/v1/session-types", {}, { staleTime: Infinity });
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState("training");
  const times = useFileTimes();
  const pins = usePinnedFiles();
  const graphFiles = graph.data?.files ?? [];
  const files = missionFilesOf(campaign, generated);
  const tabOf = new Map(files.map((path) => [path, missionTabOf(path, graphFiles, generated.has(path))]));
  const tabs = missionTabs(types.data ?? ["training"], [...tabOf.values()]);
  // A tab that emptied (its last mission moved on) gives way to the first.
  const current = tabs.some((tab) => tab.value === open) ? open : tabs[0]!.value;
  const [order, setOrder] = useListOrder("campaign-missions", ["edited", "name"]);
  const inTab = sortedBy(files.filter((path) => tabOf.get(path) === current), order, { nameOf: (path) => missionNameOf(path, graphFiles), modifiedOf: times });
  const { shown, pinned, older, showOlder } = useRecent(inTab, times, pins.isPinned);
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
        <Group ml="auto">
          <SortControl label="Sort missions" value={order} orders={["edited", "name"]} onChange={setOrder} />
        </Group>
      </Group>
      <Tabs orientation="vertical" variant="pills" value={current} onChange={(value) => value && setOpen(value)}>
        <SideTabList label="Missions by session type"
          tabs={tabs.map((tab) => ({ value: tab.value, label: missionTabLabel(tab.value), count: tab.count }))} />
        <Stack gap="xs" pl="md" style={{ flex: 1, minWidth: 0 }} aria-label="Mission files">
          {shown.length === 0 && older === 0 && (
            <Text size="sm" c="dimmed">
              {files.length === 0 ? "no mission files yet" : noMissionsIn(current, campaign)}
            </Text>
          )}
          <PinnedFirst items={shown} pinned={pinned}>{(path) => (
            <MissionCard key={path} path={path} name={missionNameOf(path, graphFiles)} generated={generated.has(path)}
              pin={<PinFile path={path} pins={pins} />}
              runs={[...new Set((graph.data?.references ?? []).filter((item) => item.source === path && item.relation === "runs")
                .map((item) => item.target))].sort()}
              modified={graphFiles.find((file) => file.path === path)?.modified}
              launched={launched.byPath.get(path)} />
          )}</PinnedFirst>
          {pins.error && <Text size="xs" c="red">This browser could not save the pinned files.</Text>}
          <LoadOlder older={older} onClick={showOlder} />
        </Stack>
      </Tabs>
      <Modal opened={creating} onClose={() => setCreating(false)} title="New mission" size="90%" overlayProps={{ blur: 2 }}>
        <NewMission campaign={campaign} files={graphFiles} references={graph.data?.references ?? []} types={types.data ?? ["training"]}
          onClose={() => setCreating(false)} />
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
        <SideTabList tabs={levels.map((level) => ({ value: level.tab, label: level.title, count: level.paths.length }))} />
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
      <Modal opened={creating} onClose={() => setCreating(false)} title="New shared component" size="90%">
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
  const navigate = useNavigate();
  return (
    <Loading query={campaign}>
      {(data) => (
        <Stack>
          <Group gap="sm" align="baseline">
            <Title order={3}>{data.name}</Title>
            <Text size="sm" c="dimmed" ff="monospace">
              {data.folder}
            </Text>
            <DeleteButton targets={{ campaigns: [data.name] }} label={`campaign ${data.name} and everything in it`}
              onDeleted={() => void navigate({ to: "/campaigns", replace: true })} />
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
