/** The control room's tool windows (`ToolWindowFrame`), in the order of
 * their Alt+number. Placed by how often each is used: navigation on the
 * left (the hosts at its foot), what is long-running and what ran on the
 * right (the full height). A feature adds a window by one entry. */

import { Button, Group, Modal, Stack, Text } from "@mantine/core";
import { IconActivity, IconFlag, IconFolders, IconListDetails, IconPuzzle, IconServer } from "@tabler/icons-react";
import { useState } from "react";

import { useDomain } from "../api/hooks";
import { usedBy } from "../features/campaigns/campaigns";
import { NewCampaign, SharedComponents } from "../features/campaigns/CampaignsPage";
import { NewComponent } from "../features/components/ComponentsPage";
import { useComponentsPackage, useProjectCatalog } from "../features/components/projectCatalog";
import { OperationsTable } from "../features/operations/OperationsPage";
import { HostsList } from "../features/hosts/HostsPage";
import { RunsPage } from "../features/runs/RunsPage";
import { ErrorPanel } from "../ui/ErrorPanel";
import { AnchorLink, ButtonLink } from "../ui/links";
import type { ToolWindow } from "../ui/ToolWindowFrame";

/** The campaigns, each opening its page; New campaign. */
function CampaignsWindow() {
  const campaigns = useDomain("/api/v1/campaigns", {});
  const [creating, setCreating] = useState(false);
  if (campaigns.error) return <ErrorPanel error={campaigns.error} />;
  return (
    <Stack gap="sm">
      <Button size="xs" variant="light" onClick={() => setCreating(true)}>
        New campaign
      </Button>
      <Modal opened={creating} onClose={() => setCreating(false)} title="New campaign" overlayProps={{ blur: 2 }}>
        <NewCampaign onClose={() => setCreating(false)} />
      </Modal>
      <Stack gap={6} aria-label="Campaigns">
        {campaigns.data?.length === 0 && (
          <Text size="sm" c="dimmed">
            no campaigns yet
          </Text>
        )}
        {(campaigns.data ?? []).map((campaign) => (
          <Stack key={campaign.name} gap={0}>
            <AnchorLink to="/campaigns/$campaign" params={{ campaign: campaign.name }} size="sm" truncate>
              {campaign.name}
            </AnchorLink>
            <Text size="xs" c="dimmed">
              {campaign.missions.length} missions · {campaign.sessions.length} sessions
            </Text>
          </Stack>
        ))}
        <ButtonLink to="/campaigns" size="xs" variant="default" fullWidth mt="xs" leftSection={<IconFolders size={16} />}
          title="Every campaign, the shared components, and the files in no campaign">
          Browse everything
        </ButtonLink>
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
        <Button size="compact-xs" variant="light" onClick={() => setCreating(true)}>New component</Button>
        <AnchorLink to="/components" size="xs">All components, by campaign and session</AnchorLink>
      </Group>
      <Text size="xs" fw={700} c="dimmed" tt="uppercase">Shared by every campaign</Text>
      {outside.error && <ErrorPanel error={outside.error} />}
      {outside.data && shared.length === 0 && <Text size="sm" c="dimmed">none yet</Text>}
      <SharedComponents paths={shared} users={(path) => usedBy(graph.data?.files ?? [], graph.data?.references ?? [], path)} />
      <Modal opened={creating} onClose={() => setCreating(false)} title="New component" size="xl">
        <NewComponent catalog={components} onClose={() => setCreating(false)} />
      </Modal>
    </Stack>
  );
}

export const TOOL_WINDOWS: ToolWindow[] = [
  { id: "campaigns", title: "Campaigns", icon: IconFlag, edge: "left", render: () => <CampaignsWindow /> },
  { id: "components", title: "Components", icon: IconPuzzle, edge: "left", render: () => <ComponentsWindow /> },
  { id: "operations", title: "Operations", icon: IconActivity, edge: "right", render: () => <OperationsTable /> },
  { id: "runs", title: "Run records", icon: IconListDetails, edge: "right", render: () => <RunsPage /> },
  { id: "hosts", title: "Hosts", icon: IconServer, edge: "left", atFoot: true, render: () => <HostsList /> },
];
