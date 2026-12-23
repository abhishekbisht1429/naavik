/** Metrics of missions that ran elsewhere, fetched into this repository
 * for comparing (the Fetch operation with what a comparison needs only):
 * the button, and the notice naming the missions not fetched yet. Once a
 * fetch succeeds, every comparison asks again. */

import { Alert, type ButtonProps, Code, Group, Stack, Text } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { OperationAction } from "../operations/OperationAction";
import { OperationInPlace } from "../operations/OperationInPlace";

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
 * experiments but checkpoints and logs, of running experiments too.
 * `inPlace`: followed where the button is (`OperationInPlace`), not in a drawer. */
export function FetchMetrics({ mission, label, inPlace = false, size }: {
  mission: string; label: string; inPlace?: boolean; size?: ButtonProps["size"];
}) {
  const compareAgain = useCompareAgain();
  const props = {
    kind: "fetch" as const, request: { mission, state: "all" as const, checkpoints: "none" as const, logs: false },
    label, variant: "light" as const, size, onSucceeded: compareAgain,
  };
  return inPlace ? <OperationInPlace {...props} /> : <OperationAction {...props} />;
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
