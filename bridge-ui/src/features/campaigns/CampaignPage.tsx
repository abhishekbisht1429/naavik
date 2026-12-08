/** One campaign: its missions (files, and New mission from one of its
 * sessions), its sessions (`SessionList`), its shared components (with
 * what uses each), and its launches. */

import { Badge, Button, Group, Modal, Select, Stack, Tabs, Text, Title } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { useDomain } from "../../api/hooks";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { AnchorLink, NavLinkLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { LoadOlder, useRecent } from "../../ui/recent";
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
  return <SessionList files={(graph.data?.files ?? []).filter((file) => own.has(file.path))} campaign={campaign} />;
}

function Shared({ campaign }: { campaign: Campaign }) {
  const graph = useDomain("/api/v1/config-graph", {});
  const files = graph.data?.files ?? [];
  const references = graph.data?.references ?? [];
  return (
    <Stack gap={4} aria-label="Shared components">
      {campaign.shared_components.length === 0 && (
        <Text size="sm" c="dimmed">
          none yet: share a component from one of its sessions (Share in campaign), and the others can include it
        </Text>
      )}
      <SharedComponents paths={campaign.shared_components} users={(path) => usedBy(files, references, path)} />
    </Stack>
  );
}

export function CampaignPage({ name }: { name: string }) {
  const campaign = useDomain("/api/v1/campaigns/{name}", { params: { path: { name } } });
  const generated = useGeneratedMissionFiles();
  const [tab, setTab] = useState("missions");
  return (
    <Loading query={campaign}>
      {(data) => (
        <Stack>
          <Group justify="space-between" align="baseline">
            <Group gap="sm" align="baseline">
              <Title order={3}>{data.name}</Title>
              <Text size="sm" c="dimmed" ff="monospace">
                {data.folder}
              </Text>
            </Group>
            <AnchorLink to="/campaigns" size="sm">
              all campaigns
            </AnchorLink>
          </Group>
          {data.problem ? (
            <Text c="red" size="sm">
              {data.problem}
            </Text>
          ) : (
            data.description && <Text size="sm">{data.description}</Text>
          )}
          <Tabs value={tab} onChange={(value) => value && setTab(value)} keepMounted={false}>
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
