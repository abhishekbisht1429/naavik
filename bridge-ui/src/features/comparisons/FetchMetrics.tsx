/** Metrics of missions that ran elsewhere, fetched into this repository
 * for comparing (the Fetch operation with what a comparison needs only):
 * the button, and the notice naming the missions not fetched yet. Once a
 * fetch succeeds, every comparison asks again. */

import { Alert, type ButtonProps, Group, Stack, Text } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { OperationAction } from "../operations/OperationAction";
import { OperationInPlace } from "../operations/OperationInPlace";
import { AnchorLink } from "../../ui/links";
import { launchPage } from "../home/pages";

const COMPARED_PATHS: readonly unknown[] = ["/api/v1/comparisons/summary", "/api/v1/presentation/curves", "/api/v1/presentation/across",
  "/api/v1/comparisons/records", "/api/v1/missions/overview", "/api/v1/missions/overview/recorded"];

/** What analyses measured (the results page's), asked under paths of their own. */
const ANALYSIS_PATHS = "/api/v1/presentation/analysis/";

/** Asks the comparison (its summary and curves), the mission overview and what analyses measured again, once a
 * fetch has brought what they read. */
function useCompareAgain() {
  const client = useQueryClient();
  return useCallback(
    () => void client.invalidateQueries({ predicate: (query) => {
      const path = query.queryKey[0];
      return COMPARED_PATHS.includes(path) || (typeof path === "string" && path.startsWith(ANALYSIS_PATHS));
    } }),
    [client],
  );
}

/** Fetch a mission's metrics into the repository's copy: every file of its
 * experiments but checkpoints and logs, of running experiments too. It
 * destroys nothing, is small and can be repeated, so it starts once
 * prepared, with nothing to confirm (its plan is shown when something is
 * wrong with it). `inPlace`: followed where the button is
 * (`OperationInPlace`), not in a drawer. */
export function FetchMetrics({ mission, label, inPlace = false, size }: {
  mission: string; label: string; inPlace?: boolean; size?: ButtonProps["size"];
}) {
  const compareAgain = useCompareAgain();
  const props = {
    kind: "fetch" as const, request: { mission, state: "all" as const, checkpoints: "none" as const, logs: false },
    label, variant: "light" as const, size, onSucceeded: compareAgain, withoutConfirming: true,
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
            <AnchorLink {...launchPage(mission)} ff="monospace" size="sm">{mission}</AnchorLink>
            <FetchMetrics mission={mission} label={`Fetch ${mission}'s metrics`} />
          </Group>
        ))}
      </Stack>
    </Alert>
  );
}
