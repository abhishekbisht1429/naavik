/** One campaign: its missions (files, and New mission from one of its
 * sessions), its sessions (`SessionList`), its shared components (with
 * what uses each), and its launches. */

import { Badge, Button, Code, Group, Modal, Select, Stack, Tabs, Text, Title } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { useDomain, usePaged } from "../../api/hooks";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { AnchorLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { LoadOlder, useRecent } from "../../ui/recent";
import { StateBadge } from "../../ui/StateBadge";
import { useFileTimes } from "../configs/fileTimes";
import { REFRESH_MS } from "../missions/MissionsPage";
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
            void navigate({ to: "/mission-files/new", search: { from: session! } });
          }}
        >
          Build it
        </Button>
      </Group>
    </Stack>
  );
}

function Missions({ campaign }: { campaign: Campaign }) {
  const [creating, setCreating] = useState(false);
  const times = useFileTimes();
  const { shown, older, showOlder } = useRecent(campaign.missions, times);
  return (
    <Stack gap="sm">
      <Group>
        <Button size="xs" variant="light" onClick={() => setCreating(true)} disabled={campaign.sessions.length === 0}>
          New mission
        </Button>
        {campaign.sessions.length === 0 && (
          <Text size="xs" c="dimmed">
            a mission runs the campaign's sessions: make one first
          </Text>
        )}
      </Group>
      <Stack gap={4} aria-label="Mission files">
        {campaign.missions.length === 0 && (
          <Text size="sm" c="dimmed">
            no mission files yet
          </Text>
        )}
        {shown.map((path) => (
          <AnchorLink key={path} to="/mission-files/$" params={{ _splat: path }} size="sm">
            {nameOf(path)} <Code fz="xs">{path}</Code>
          </AnchorLink>
        ))}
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

function Launches({ campaign }: { campaign: Campaign }) {
  const missions = usePaged("/api/v1/missions", { params: { query: { campaign: campaign.name } } }, { refetchInterval: REFRESH_MS });
  if (missions.error) return <ErrorPanel error={missions.error} />;
  const rows = missions.pages.flatMap((page) => page.items);
  return (
    <Stack gap={4} aria-label="Launched from this campaign">
      {rows.length === 0 && (
        <Text size="sm" c="dimmed">
          nothing launched from this campaign yet
        </Text>
      )}
      {rows.map((row) => (
        <Group key={row.mission} gap="sm" wrap="nowrap">
          <AnchorLink to="/missions/$mission" params={{ mission: row.mission }} size="sm" ff="monospace">
            {row.mission}
          </AnchorLink>
          <StateBadge state={row.status} />
        </Group>
      ))}
    </Stack>
  );
}

export function CampaignPage({ name }: { name: string }) {
  const campaign = useDomain("/api/v1/campaigns/{name}", { params: { path: { name } } });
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
                Missions <Badge size="xs" variant="default">{data.missions.length}</Badge>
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
              <Missions campaign={data} />
            </Tabs.Panel>
            <Tabs.Panel value="sessions" pt="sm">
              <Sessions campaign={data} />
            </Tabs.Panel>
            <Tabs.Panel value="shared" pt="sm">
              <Shared campaign={data} />
            </Tabs.Panel>
            <Tabs.Panel value="launches" pt="sm">
              <Launches campaign={data} />
            </Tabs.Panel>
          </Tabs>
        </Stack>
      )}
    </Loading>
  );
}
