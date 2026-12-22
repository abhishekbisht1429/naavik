/** The control room's tool windows (`ToolWindowFrame`), in the order of
 * their Alt+number. Placed by how often each is used: navigation on the
 * left (the hosts at its foot), what is long-running and what ran on the
 * right. A feature adds a window by one entry. */

import { Button, Card, Group, Modal, Stack, Text } from "@mantine/core";
import { IconFlag, IconFolders, IconHistory, IconPuzzle, IconServer, IconTags } from "@tabler/icons-react";
import { useRouterState } from "@tanstack/react-router";
import { useState } from "react";

import { useDomain } from "../api/hooks";
import { campaignOf, usedBy } from "../features/campaigns/campaigns";
import { NewCampaign, SharedComponents } from "../features/campaigns/CampaignsPage";
import { NewComponent } from "../features/components/ComponentsPage";
import { useComponentsPackage, useProjectCatalog } from "../features/components/projectCatalog";
import { OperationsTable } from "../features/operations/OperationsPage";
import { Launches } from "../features/launches/Launches";
import { HostsPanel } from "../features/hosts/HostsPanel";
import { ProjectSettingsForm } from "../features/settings/SettingsForm";
import { ActionGlyph, actionIcons } from "../ui/actionIcons";
import { ErrorPanel } from "../ui/ErrorPanel";
import { AnchorLink, ButtonLink } from "../ui/links";
import type { ToolWindow } from "../ui/ToolWindowFrame";

/** The campaigns, each opening its page; New campaign. */
function CampaignsWindow() {
  const campaigns = useDomain("/api/v1/campaigns", {});
  const params = useRouterState({ select: ({ matches }) => matches.at(-1)?.params });
  const current = params && "campaign" in params ? params.campaign
    : params && "_splat" in params ? campaignOf(campaigns.data ?? [], params._splat ?? "")?.name : undefined;
  const [creating, setCreating] = useState(false);
  if (campaigns.error) return <ErrorPanel error={campaigns.error} />;
  return (
    <Stack gap="sm">
      <Group gap="xs" justify="space-between" wrap="nowrap">
        <Button size="compact-xs" variant="subtle" leftSection={<ActionGlyph action="insert" />} onClick={() => setCreating(true)}>
          New campaign
        </Button>
        <ButtonLink to="/campaigns" size="compact-xs" variant="subtle" leftSection={<IconFolders size={14} />}
          title="Every campaign, the shared components, and the files in no campaign">
          Browse everything
        </ButtonLink>
      </Group>
      <Modal opened={creating} onClose={() => setCreating(false)} title="New campaign" overlayProps={{ blur: 2 }}>
        <NewCampaign onClose={() => setCreating(false)} />
      </Modal>
      <Stack gap="xs" aria-label="Campaigns">
        {campaigns.data?.length === 0 && (
          <Text size="sm" c="dimmed">
            no campaigns yet
          </Text>
        )}
        {(campaigns.data ?? []).map((campaign) => (
          <Card key={campaign.name} withBorder padding="sm" data-current-campaign={campaign.name === current || undefined}>
            <Group gap="sm" wrap="nowrap">
              <IconFlag size={20} style={{ flexShrink: 0 }} />
              <Stack gap={2} miw={0}>
                <AnchorLink to="/campaigns/$campaign" params={{ campaign: campaign.name }} size="lg" fw={700} truncate
                  aria-current={campaign.name === current ? "location" : undefined}>
                  {campaign.name}
                </AnchorLink>
                <Text size="sm">
                  {campaign.missions.length} missions · {campaign.sessions.length} sessions
                </Text>
              </Stack>
            </Group>
          </Card>
        ))}
      </Stack>
    </Stack>
  );
}

/** The components window: the repository's shared components (each with
 * what it defines and what uses it), New component, and the Components page. */
function ComponentsWindow() {
  const outside = useDomain("/api/v1/outside-campaigns", {});
  const graph = useDomain("/api/v1/config-graph", {});
  const [componentsPackage] = useComponentsPackage();
  const { components } = useProjectCatalog(componentsPackage);
  const [creating, setCreating] = useState(false);
  const shared = outside.data?.shared_components ?? [];
  return (
    <Stack gap="xs">
      <Group gap="xs">
        <Button size="compact-xs" variant="light" leftSection={<ActionGlyph action="insert" />} onClick={() => setCreating(true)}>New shared component</Button>
        <AnchorLink to="/components" size="xs">All components, by campaign and session</AnchorLink>
      </Group>
      <Text size="xs" fw={700} c="dimmed" tt="uppercase">Global components</Text>
      {outside.error && <ErrorPanel error={outside.error} />}
      {outside.data && shared.length === 0 && <Text size="sm" c="dimmed">none yet</Text>}
      <SharedComponents paths={shared} users={(path) => usedBy(graph.data?.files ?? [], graph.data?.references ?? [], path)} />
      <Modal opened={creating} onClose={() => setCreating(false)} title="New shared component" size="90%">
        <NewComponent catalog={components} onClose={() => setCreating(false)} />
      </Modal>
    </Stack>
  );
}

export const TOOL_WINDOWS: ToolWindow[] = [
  { id: "campaigns", title: "Campaigns", icon: IconFlag, corner: "left-top", render: () => <CampaignsWindow /> },
  { id: "components", title: "Components", icon: IconPuzzle, corner: "left-top", render: () => <ComponentsWindow /> },
  { id: "operations", title: "Action history", icon: IconHistory, corner: "right-top", render: () => <OperationsTable /> },
  { id: "hosts", title: "Hosts", icon: IconServer, corner: "left-bottom", render: () => <HostsPanel /> },
  { id: "project-settings", title: "Project settings", icon: actionIcons.settings, corner: "left-bottom", render: () => <ProjectSettingsForm /> },
  { id: "launches", title: "All launches", icon: actionIcons.launch, corner: "right-top", render: () => <Launches /> },
  // Filled by Home (`TagsPanel`): its tags, lit on its graph.
  { id: "tags", title: "Tags", icon: IconTags, corner: "right-bottom", contextual: true },
];
