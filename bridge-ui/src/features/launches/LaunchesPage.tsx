/** Every mission, newest first: launched from here, or (`all hosts`) found
 * on every host; those in progress (the bridge's `active`) again above
 * them; refreshed every 10 s while the page is in view, and as each host
 * answers how its launches stand (the bridge asks them while it is). */

import { Alert, Button, Checkbox, Group, Select, Stack, Text, TextInput, Title, Tooltip } from "@mantine/core";
import { useState } from "react";

import { usePaged } from "../../api/hooks";
import type { Model } from "../../api/models";
import { DataTable, columnsOf } from "../../ui/DataTable";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { ago, at } from "../../ui/format";
import { AnchorLink } from "../../ui/links";
import { StateBadge } from "../../ui/StateBadge";
import { StarToggle, TagBadges } from "../annotations/Annotations";
import { AGES, type LaunchFilters } from "./filters";
import { ObservationProblem } from "./Launches";
import { REFRESH_MS, useLaunchObservation } from "./launchStates";
import { launchPage } from "../home/pages";

const column = columnsOf<Model<"Mission">>();
const columns = [
  column.display({ id: "star", header: "", cell: (cell) => <StarToggle target={{ mission: cell.row.original.mission }} /> }),
  column.accessor("mission", {
    header: "Launch",
    cell: (cell) => (
      <AnchorLink {...launchPage(cell.getValue())} ff="monospace" size="sm">
        {cell.getValue()}
      </AnchorLink>
    ),
  }),
  column.display({ id: "tags", header: "Tags", cell: (cell) => <TagBadges target={{ mission: cell.row.original.mission }} /> }),
  column.accessor((mission) => mission.host?.name ?? "", { id: "host", header: "Host" }),
  column.accessor((mission) => mission.state ?? mission.status, { id: "status", header: "Status", cell: (cell) => <StateBadge state={cell.getValue()} /> }),
  column.accessor("experiment_count", { header: "Experiments" }),
  column.accessor("created", {
    header: "Launched",
    sortFn: "datetime",
    cell: (cell) => (
      <Tooltip label={at(cell.getValue())}>
        <Text size="sm">{ago(cell.getValue())}</Text>
      </Tooltip>
    ),
  }),
  column.accessor((mission) => mission.problem ?? mission.error ?? mission.description ?? "", {
    id: "about",
    header: "About",
    enableSorting: false,
  }),
];

export function LaunchesPage({ filters, onFilters }: { filters: LaunchFilters; onFilters: (next: LaunchFilters) => void }) {
  const [name, setName] = useState(filters.name ?? "");
  const missions = usePaged("/api/v1/missions", { params: { query: filters } }, { refetchInterval: REFRESH_MS });
  // Shown apart unless the list itself is only the active ones.
  const inProgress = usePaged("/api/v1/missions", { params: { query: { ...filters, active: true } } },
    { refetchInterval: REFRESH_MS, enabled: !filters.active });
  const observation = useLaunchObservation(() => {
    if (filters.live) return; // the list asks the hosts itself
    void missions.refetch();
    if (!filters.active) void inProgress.refetch();
  });
  const first = missions.pages[0];
  const warnings = [...new Set(missions.pages.flatMap((page) => page.warnings))];
  const toggle = (key: "live" | "active" | "all_hosts") => (checked: boolean) =>
    onFilters({ ...filters, [key]: checked || undefined });

  return (
    <Stack>
      <Title order={3}>Launches</Title>
      <Group align="end">
        <TextInput
          label="Launch"
          placeholder="part of its id"
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
          onBlur={() => onFilters({ ...filters, name: name.trim() || undefined })}
          onKeyDown={(event) => event.key === "Enter" && onFilters({ ...filters, name: name.trim() || undefined })}
        />
        <Select
          label="Launched within"
          placeholder="any time"
          data={AGES}
          clearable
          value={filters.since ?? null}
          onChange={(since) => onFilters({ ...filters, since: since ?? undefined })}
          w={140}
        />
        <Checkbox label="Only active" checked={!!filters.active} onChange={(event) => toggle("active")(event.currentTarget.checked)} />
        <Checkbox label="Ask the queues" checked={!!filters.live} onChange={(event) => toggle("live")(event.currentTarget.checked)} />
        <Checkbox
          label="Every host"
          checked={!!filters.all_hosts}
          onChange={(event) => toggle("all_hosts")(event.currentTarget.checked)}
        />
      </Group>
      {first && first.unreachable_hosts.length > 0 && (
        <Alert color="yellow" title="Could not read some hosts">
          {first.unreachable_hosts.map((host) => (
            <Text key={host.name} size="sm">
              <b>{host.name}</b>: {host.reason}
            </Text>
          ))}
        </Alert>
      )}
      <ObservationProblem problem={observation.problem} />
      {warnings.map((warning) => (
        <Alert key={warning} color="yellow">
          {warning}
        </Alert>
      ))}
      {!filters.active && inProgress.items.length > 0 && (
        <Stack gap={4}>
          <Title order={5}>In progress</Title>
          <DataTable rows={inProgress.items} columns={columns} rowKey={(mission) => mission.mission} label="In progress" empty="" />
          {inProgress.hasNextPage && (
            <Button variant="light" size="xs" onClick={inProgress.more} loading={inProgress.isFetchingNextPage} w="fit-content">
              More in progress
            </Button>
          )}
          <Title order={5} mt="sm">
            All missions
          </Title>
        </Stack>
      )}
      {missions.error ? (
        <ErrorPanel error={missions.error} />
      ) : (
        <DataTable
          rows={missions.items}
          columns={columns}
          rowKey={(mission) => mission.mission}
          label="Launches"
          empty={missions.isPending ? "reading the launches…" : "no launch matches"}
        />
      )}
      {missions.hasNextPage && (
        <Button variant="light" onClick={missions.more} loading={missions.isFetchingNextPage} w="fit-content">
          More
        </Button>
      )}
    </Stack>
  );
}
