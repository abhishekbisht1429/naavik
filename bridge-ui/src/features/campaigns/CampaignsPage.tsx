/** The control room's entry page: the repository's campaigns, each the
 * missions of one purpose with the sessions and shared components they are
 * made from. Below them, the repository's shared components (shared by
 * every campaign, with what uses each) and the files in no campaign, to be
 * moved into one (planned first: every move and rewritten name shown). */

import { Badge, Button, Card, Checkbox, Code, Group, Modal, Select, SimpleGrid, Stack, Text, Textarea, TextInput, Title } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { useDomain, useDomainChange } from "../../api/hooks";
import type { Model } from "../../api/models";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { AnchorLink } from "../../ui/links";
import { LoadOlder, useRecent } from "../../ui/recent";
import { useFileTimes } from "../configs/fileTimes";
import { PinFile, usePinnedFiles } from "../configs/pinnedFiles";
import { useComponentsPackage, useProjectCatalog } from "../components/projectCatalog";
import { SharedFile } from "../components/SharedFile";
import { FILE_QUERIES } from "../sessions/SessionList";
import { type Campaign, usedBy } from "./campaigns";

function CampaignCard({ campaign }: { campaign: Campaign }) {
  return (
    <Card withBorder padding="sm" aria-label={`Campaign ${campaign.name}`}>
      <Stack gap={6}>
        <Group justify="space-between" wrap="nowrap">
          <AnchorLink to="/campaigns/$campaign" params={{ campaign: campaign.name }} fw={600}>
            {campaign.name}
          </AnchorLink>
          {campaign.problem && (
            <Badge size="xs" color="red" variant="light">
              problem
            </Badge>
          )}
        </Group>
        <Text size="sm" c={campaign.problem ? "red" : "dimmed"} lineClamp={2}>
          {campaign.problem ?? (campaign.description || "no description")}
        </Text>
        <Group gap={6}>
          <Badge variant="default" size="sm" tt="none">
            {campaign.missions.length} missions
          </Badge>
          <Badge variant="default" size="sm" tt="none">
            {campaign.sessions.length} sessions
          </Badge>
          <Badge variant="default" size="sm" tt="none">
            {campaign.shared_components.length} shared
          </Badge>
        </Group>
      </Stack>
    </Card>
  );
}

export function NewCampaign({ onClose }: { onClose: () => void }) {
  const create = useDomainChange("/api/v1/campaigns");
  const queries = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const submit = () =>
    create.mutate(
      { name: name.trim(), description: description.trim() },
      {
        onSuccess: () => {
          for (const key of FILE_QUERIES) void queries.invalidateQueries({ queryKey: [key] });
          onClose();
          void navigate({ to: "/campaigns/$campaign", params: { campaign: name.trim() } });
        },
      },
    );
  return (
    <Stack>
      <TextInput label="Name" description="one folder name: letters, digits, _ . -" placeholder="vit-scaling" value={name}
        onChange={(event) => setName(event.currentTarget.value)} data-autofocus />
      <Textarea label="Description" placeholder="what its missions find out" rows={3} value={description}
        onChange={(event) => setDescription(event.currentTarget.value)} />
      {create.error && <ErrorPanel error={create.error} title="The campaign was not made" />}
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>
          Cancel
        </Button>
        <Button leftSection={<ActionGlyph action="insert" />} onClick={submit} disabled={name.trim() === ""} loading={create.isPending}>
          Create
        </Button>
      </Group>
    </Stack>
  );
}

/** Shared components, a week at a time, each with what it defines and what uses it. */
/** `filter`: only the files whose path, or one of whose components (name, registered component,
 * category), holds it. */
export function SharedComponents({ paths, users, filter = "" }: { paths: string[]; users: (path: string) => string[]; filter?: string }) {
  const times = useFileTimes();
  const pins = usePinnedFiles();
  const graph = useDomain("/api/v1/config-graph", {});
  const [componentsPackage] = useComponentsPackage();
  const { components } = useProjectCatalog(componentsPackage);
  const kinds = new Map((graph.data?.files ?? []).map((file) => [file.path, file.kind]));
  const { shown, older, showOlder } = useRecent(paths, times, pins.isPinned);
  return (
    <>
      {shown.map((path) => (
        <Stack key={path} gap={2}>
          <PinFile path={path} pins={pins} />
          <SharedFile path={path} catalog={components} filter={filter}
            users={users(path).map((user) => ({ path: user, kind: kinds.get(user) ?? "other" }))} />
        </Stack>
      ))}
      {pins.error && <Text size="xs" c="red">This browser could not save the pinned files.</Text>}
      <LoadOlder older={older} onClick={showOlder} />
    </>
  );
}

function MovePlan({ plan }: { plan: Model<"CampaignMovePlanView"> }) {
  return (
    <Stack gap={4} aria-label="The move">
      {plan.moves.map((move) => (
        <Text key={move.source} size="sm" ff="monospace">
          {move.source} → {move.destination}
        </Text>
      ))}
      {plan.rewritten.map((name) => (
        <Text key={`${name.file}:${name.old}`} size="xs" c="dimmed" ff="monospace">
          in {name.file}: {name.old} → {name.new}
        </Text>
      ))}
      {plan.problems.map((problem) => (
        <Text key={problem.message} size="sm" c="red">
          {problem.message}
        </Text>
      ))}
    </Stack>
  );
}

function MoveIntoCampaign({ files, campaigns }: { files: string[]; campaigns: Campaign[] }) {
  const plan = useDomainChange("/api/v1/campaign-moves/plan");
  const move = useDomainChange("/api/v1/campaign-moves");
  const queries = useQueryClient();
  const [picked, setPicked] = useState<string[]>([]);
  const [target, setTarget] = useState<string | null>(null);
  const times = useFileTimes();
  const pins = usePinnedFiles();
  const { shown, older, showOlder } = useRecent(files, times, pins.isPinned);
  const names = [...new Set([...campaigns.map((campaign) => campaign.name), "scratch"])].sort();
  const request = { paths: picked, campaign: target ?? "" };
  const reset = () => {
    plan.reset();
    move.reset();
  };
  return (
    <Stack gap="sm">
      <Checkbox.Group value={picked} onChange={(value) => { setPicked(value); reset(); }} aria-label="Files in no campaign">
        <Stack gap={4}>
          {shown.map((file) => (
            <Group key={file} gap={4} wrap="nowrap">
              <PinFile path={file} pins={pins} />
              <Checkbox value={file} label={<Code>{file}</Code>} size="xs" />
            </Group>
          ))}
        </Stack>
      </Checkbox.Group>
      <LoadOlder older={older} onClick={showOlder} />
      <Group align="end">
        <Select label="Into the campaign" placeholder="pick a campaign" data={names} value={target} onChange={(value) => { setTarget(value); reset(); }} w={240} />
        <Button variant="default" disabled={picked.length === 0 || target === null} loading={plan.isPending}
          onClick={() => plan.mutate(request)}>
          Plan the move
        </Button>
        <Button disabled={!plan.data?.movable} loading={move.isPending}
          onClick={() => move.mutate(request, {
            onSuccess: () => {
              for (const key of FILE_QUERIES) void queries.invalidateQueries({ queryKey: [key] });
              setPicked([]);
              plan.reset();
            },
          })}>
          Move
        </Button>
      </Group>
      {plan.error && <ErrorPanel error={plan.error} />}
      {move.error && <ErrorPanel error={move.error} title="Nothing was moved" />}
      {plan.data && <MovePlan plan={plan.data} />}
      {move.data && (
        <Text size="sm" c="green">
          moved {move.data.moves.length} file(s) into {move.data.campaign}; nothing is committed
        </Text>
      )}
    </Stack>
  );
}

function OutsideCampaigns({ campaigns }: { campaigns: Campaign[] }) {
  const outside = useDomain("/api/v1/outside-campaigns", {});
  const graph = useDomain("/api/v1/config-graph", {});
  if (outside.error) return <ErrorPanel error={outside.error} />;
  if (!outside.data) return null;
  const files = graph.data?.files ?? [];
  const references = graph.data?.references ?? [];
  return (
    <>
      <Stack gap={4}>
        <Title order={5}>Global components</Title>
        {outside.data.shared_components.length === 0 ? (
          <Text size="sm" c="dimmed">
            No global components yet: share one from a session (Share globally)
          </Text>
        ) : (
          <SharedComponents paths={outside.data.shared_components} users={(path) => usedBy(files, references, path)} />
        )}
      </Stack>
      {outside.data.in_no_campaign.length > 0 && (
        <Stack gap={4}>
          <Title order={5}>Not in a campaign</Title>
          <Text size="sm" c="dimmed">
            made before campaigns: move them into one, every reference to them rewritten
          </Text>
          <MoveIntoCampaign files={outside.data.in_no_campaign} campaigns={campaigns} />
        </Stack>
      )}
    </>
  );
}

export function CampaignsPage() {
  const campaigns = useDomain("/api/v1/campaigns", {});
  const [creating, setCreating] = useState(false);
  return (
    <Stack>
      <Group justify="space-between">
        <Title order={3}>Campaigns</Title>
        <Button size="xs" leftSection={<ActionGlyph action="insert" />} onClick={() => setCreating(true)}>
          New campaign
        </Button>
      </Group>
      {campaigns.error && <ErrorPanel error={campaigns.error} />}
      {campaigns.data && campaigns.data.length === 0 && (
        <Text size="sm" c="dimmed">
          No campaigns yet: make one for the missions of one purpose. A new session made without one goes in{" "}
          <Code>scratch</Code>.
        </Text>
      )}
      <SimpleGrid cols={{ base: 1, md: 2, xl: 3 }}>
        {(campaigns.data ?? []).map((campaign) => (
          <CampaignCard key={campaign.name} campaign={campaign} />
        ))}
      </SimpleGrid>
      <OutsideCampaigns campaigns={campaigns.data ?? []} />
      <Modal opened={creating} onClose={() => setCreating(false)} title="New campaign" overlayProps={{ blur: 2 }}>
        <NewCampaign onClose={() => setCreating(false)} />
      </Modal>
    </Stack>
  );
}
