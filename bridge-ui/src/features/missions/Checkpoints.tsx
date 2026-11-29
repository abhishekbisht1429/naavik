/** A mission's checkpoints, read where it ran when asked (`naavik
 * checkpoints`): each experiment with what it varied and its complete
 * checkpoints. Some are picked, and **Analyse picked** opens the sweep
 * builder on a new analysis mission over them, with the analysis session
 * file chosen here. */

import { Button, Checkbox, Code, Group, Select, Stack, Switch, Table, Text } from "@mantine/core";
import { useMemo, useState } from "react";

import { useDomain } from "../../api/hooks";
import type { Model } from "../../api/models";
import { ago } from "../../ui/format";
import { ButtonLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { addressLabel, type MissionAddress, type Picks, valueText } from "../missionFiles/draft";

type Listed = Model<"MissionCheckpointsView">;

/** A pick's key: one experiment's checkpoint at one iteration. */
function pickKey(experiment: string, iteration: number): string {
  return `${iteration}@${experiment}`;
}

/** The picks as the analysis draft takes them: experiment -> iterations. */
export function picksOf(picked: Set<string>): Picks {
  const picks: Picks = {};
  for (const key of picked) {
    const at = key.indexOf("@");
    const experiment = key.slice(at + 1);
    (picks[experiment] ??= []).push(Number(key.slice(0, at)));
  }
  for (const iterations of Object.values(picks)) iterations.sort((a, b) => a - b);
  return picks;
}

/** Each experiment's newest checkpoint with an iteration. */
export function latestOfEach(listed: Listed): Set<string> {
  const picked = new Set<string>();
  for (const item of listed.experiments) {
    const iterations = item.checkpoints.map((checkpoint) => checkpoint.iteration).filter((value): value is number => value !== null);
    if (iterations.length) picked.add(pickKey(item.experiment, Math.max(...iterations)));
  }
  return picked;
}

function Listing({ listed, host }: { listed: Listed; host: string | null }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [sessionFile, setSessionFile] = useState<string | null>(null);
  const sessions = useDomain("/api/v1/configs", {});
  const picks = useMemo(() => picksOf(picked), [picked]);
  const toggle = (key: string) =>
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const total = listed.experiments.reduce((count, item) => count + item.checkpoints.length, 0);
  return (
    <Stack gap="xs">
      <Text size="xs" c="dimmed">
        {total} checkpoint{total === 1 ? "" : "s"}, read {listed.where}
      </Text>
      <Table striped withTableBorder aria-label="Checkpoints">
        <Table.Thead>
          <Table.Tr>
            <Table.Th />
            <Table.Th>Experiment</Table.Th>
            <Table.Th>Varies</Table.Th>
            <Table.Th>Iteration</Table.Th>
            <Table.Th>Written</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {listed.experiments.map((item) =>
            item.checkpoints.length === 0 ? (
              <Table.Tr key={item.experiment}>
                <Table.Td />
                <Table.Td>
                  <Code>{item.experiment}</Code>
                </Table.Td>
                <Table.Td colSpan={3}>
                  <Text size="xs" c="dimmed">
                    no complete checkpoint yet
                  </Text>
                </Table.Td>
              </Table.Tr>
            ) : (
              item.checkpoints.map((checkpoint) => {
                const key = checkpoint.iteration === null ? null : pickKey(item.experiment, checkpoint.iteration);
                return (
                  <Table.Tr key={checkpoint.path}>
                    <Table.Td>
                      {key && (
                        <Checkbox
                          aria-label={`Pick ${item.experiment} at ${checkpoint.iteration}`}
                          checked={picked.has(key)}
                          onChange={() => toggle(key)}
                        />
                      )}
                    </Table.Td>
                    <Table.Td>
                      <Code>{item.experiment}</Code>
                    </Table.Td>
                    <Table.Td>
                      <Text size="xs">
                        {item.variant
                          .map((entry) => `${addressLabel(entry.address as MissionAddress)}=${valueText(entry.value)}`)
                          .join(", ")}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      {checkpoint.iteration ?? "?"}
                      {checkpoint.total_iterations !== null ? ` / ${checkpoint.total_iterations}` : ""}
                    </Table.Td>
                    <Table.Td>
                      <Text size="xs">{checkpoint.created_at ? ago(checkpoint.created_at) : "-"}</Text>
                    </Table.Td>
                  </Table.Tr>
                );
              })
            ),
          )}
        </Table.Tbody>
      </Table>
      <Group align="end">
        <Button size="xs" variant="light" onClick={() => setPicked(latestOfEach(listed))}>
          Pick the latest of each
        </Button>
        <Select
          size="xs"
          label="Analyse with the session file"
          placeholder="an analysis session file"
          searchable
          data={(sessions.data ?? []).map((file) => file.path)}
          value={sessionFile}
          onChange={setSessionFile}
          w={320}
        />
        {picked.size > 0 && sessionFile ? (
          <ButtonLink
            to="/mission-files/new"
            search={{ from: sessionFile, analyse: listed.mission, picks, ...(host ? { host } : {}) }}
            size="xs"
          >
            Analyse picked ({picked.size})
          </ButtonLink>
        ) : (
          <Button size="xs" disabled>
            Analyse picked ({picked.size})
          </Button>
        )}
      </Group>
    </Stack>
  );
}

/** `host`: the hosts file's host the mission was launched with, for the
 * analysis to run on first. */
export function MissionCheckpoints({ mission, host }: { mission: string; host: string | null }) {
  const [asked, setAsked] = useState(false);
  const [fetchedCopy, setFetchedCopy] = useState(false);
  const listed = useDomain(
    "/api/v1/missions/{mission}/checkpoints",
    { params: { path: { mission }, query: { fetched_copy: fetchedCopy } } },
    { enabled: asked, refetchOnWindowFocus: false },
  );
  return (
    <Stack gap="xs">
      <Group>
        <Button size="xs" variant="light" onClick={() => (asked ? void listed.refetch() : setAsked(true))} loading={listed.isFetching}>
          {asked ? "List again" : "List its checkpoints"}
        </Button>
        <Switch
          size="xs"
          label="from its fetched copy here"
          checked={fetchedCopy}
          onChange={(event) => setFetchedCopy(event.currentTarget.checked)}
        />
      </Group>
      {asked && <Loading query={listed}>{(data) => <Listing listed={data} host={host} />}</Loading>}
    </Stack>
  );
}
