/** The control room's tool windows (`ToolWindowFrame`), in the order of
 * their Alt+number. Placed by how often each is used: navigation on the
 * left, logs and what is long-running on the right (the full height), the
 * lists to watch at the bottom. A feature adds a window by one entry. */

import { Button, Group, Modal, SegmentedControl, Select, Stack, Text } from "@mantine/core";
import { IconActivity, IconFileSettings, IconGitCompare, IconListDetails, IconRocket, IconTerminal2 } from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { useDomain, usePaged } from "../api/hooks";
import { MissionFilesPage } from "../features/missionFiles/MissionFilesPage";
import { REFRESH_MS } from "../features/missions/MissionsPage";
import { OperationsTable } from "../features/operations/OperationsPage";
import { RunsPage } from "../features/runs/RunsPage";
import { nameOf } from "../features/sessions/sessions";
import { SessionsWindow } from "../features/sessions/SessionsWindow";
import { ErrorPanel } from "../ui/ErrorPanel";
import { AnchorLink } from "../ui/links";
import { StateBadge } from "../ui/StateBadge";
import type { ToolWindow } from "../ui/ToolWindowFrame";

/** The ids of the windows a page gives something to show. */
export const LOGS = "logs";
export const CHANGES = "changes";

function LaunchedMissions() {
  const missions = usePaged("/api/v1/missions", { params: { query: {} } }, { refetchInterval: REFRESH_MS });
  if (missions.error) return <ErrorPanel error={missions.error} />;
  const rows = missions.pages.flatMap((page) => page.items);
  return (
    <Stack gap={4} aria-label="Launched missions">
      {rows.length === 0 && (
        <Text size="sm" c="dimmed">
          no missions launched
        </Text>
      )}
      {rows.map((row) => (
        <Stack key={row.mission} gap={0}>
          <AnchorLink to="/missions/$mission" params={{ mission: row.mission }} size="sm" ff="monospace" truncate>
            {row.mission}
          </AnchorLink>
          <StateBadge state={row.status} />
        </Stack>
      ))}
    </Stack>
  );
}

/** A new mission: the session it starts from, picked by name; then the builder. */
function NewMission({ onClose }: { onClose: () => void }) {
  const graph = useDomain("/api/v1/config-graph", {});
  const navigate = useNavigate();
  const [session, setSession] = useState<string | null>(null);
  const sessions = (graph.data?.files ?? []).filter((file) => file.kind === "session");
  return (
    <Stack>
      {graph.error && <ErrorPanel error={graph.error} />}
      <Select
        label="Session"
        description="what its experiments start from"
        searchable
        data-autofocus
        data={sessions.map((file) => ({ value: file.path, label: `${nameOf(file.path)} · ${file.path}` }))}
        value={session}
        onChange={setSession}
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

function MissionsWindow() {
  const [shown, setShown] = useState<"launched" | "files">("launched");
  const [creating, setCreating] = useState(false);
  return (
    <Stack gap="sm">
      <Button size="xs" variant="light" onClick={() => setCreating(true)}>
        New mission
      </Button>
      <Modal opened={creating} onClose={() => setCreating(false)} title="New mission" overlayProps={{ blur: 2 }}>
        <NewMission onClose={() => setCreating(false)} />
      </Modal>
      <SegmentedControl
        size="xs"
        aria-label="Missions shown"
        data={[
          { value: "launched", label: "Launched" },
          { value: "files", label: "Mission files" },
        ]}
        value={shown}
        onChange={(value) => setShown(value as "launched" | "files")}
      />
      {shown === "launched" ? <LaunchedMissions /> : <MissionFilesPage />}
    </Stack>
  );
}

export const TOOL_WINDOWS: ToolWindow[] = [
  { id: "sessions", title: "Sessions", icon: IconFileSettings, edge: "left", render: () => <SessionsWindow /> },
  { id: "missions", title: "Missions", icon: IconRocket, edge: "left", render: () => <MissionsWindow /> },
  { id: LOGS, title: "Logs", icon: IconTerminal2, edge: "right", contextual: true },
  { id: CHANGES, title: "Changes", icon: IconGitCompare, edge: "right", contextual: true },
  { id: "operations", title: "Operations", icon: IconActivity, edge: "right", render: () => <OperationsTable /> },
  { id: "runs", title: "Runs", icon: IconListDetails, edge: "bottom", render: () => <RunsPage /> },
];
