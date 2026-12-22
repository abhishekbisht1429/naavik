/** Metrics of missions that ran elsewhere, fetched into this repository
 * for comparing (the Fetch operation with what a comparison needs only):
 * the button, and the notice naming the missions not fetched yet. Once a
 * fetch succeeds, every comparison asks again. */

import { Alert, Code, Group, Stack, Text } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { OperationAction } from "../operations/OperationAction";

const COMPARED_PATHS: readonly unknown[] = ["/api/v1/comparisons/summary", "/api/v1/presentation/curves", "/api/v1/presentation/across",
  "/api/v1/missions/overview", "/api/v1/missions/overview/recorded"];

/** Asks the comparison (its summary and curves) and the mission overview again, once a fetch has
 * brought what it reads. */
function useCompareAgain() {
  const client = useQueryClient();
  return useCallback(
    () => void client.invalidateQueries({ predicate: (query) => COMPARED_PATHS.includes(query.queryKey[0]) }),
    [client],
  );
}

/** Fetch a mission's metrics into the repository's copy: every file of its
 * experiments but checkpoints and logs, of running experiments too. */
export function FetchMetrics({ mission, label }: { mission: string; label: string }) {
  const compareAgain = useCompareAgain();
  return (
    <OperationAction
      kind="fetch"
      request={{ mission, state: "all", checkpoints: "none", logs: false }}
      label={label}
      variant="light"
      onSucceeded={compareAgain}
    />
  );
}

/** The missions that ran elsewhere and are not fetched here yet. */
export function NotFetched({ missions }: { missions: string[] }) {
  return (
    <Alert color="blue" title="Not fetched yet">
      <Stack gap="xs">
        <Text size="sm">
          These missions ran elsewhere; their metrics are compared from a copy fetched into this repository.
        </Text>
        {missions.map((mission) => (
          <Group key={mission} gap="xs">
            <Code>{mission}</Code>
            <FetchMetrics mission={mission} label={`Fetch ${mission}'s metrics`} />
          </Group>
        ))}
      </Stack>
    </Alert>
  );
}
