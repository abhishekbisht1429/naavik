/** What an experiment's session says now: progress, latest metrics, how
 * its run is ending; "waiting" until its session starts. */

import { Alert, Group, Loader, Paper, Progress as Bar, SimpleGrid, Stack, Text } from "@mantine/core";

import type { Streamed } from "../../api/hooks";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { valueText } from "../../ui/format";
import { type Live, progressTone } from "./live";

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <Paper withBorder p="xs">
      <Text size="xs" c="dimmed">
        {label}
      </Text>
      <Text fw={600} ff="monospace">
        {value || "—"}
      </Text>
    </Paper>
  );
}

/** `ended`: how it ended, where it has (its session will not start);
 * `succeeded`: it ran to its end, so a session without events is one that
 * recorded none. */
export function LivePanel({
  live,
  retrySeconds,
  ended,
  succeeded,
}: {
  live: Streamed<Live>;
  retrySeconds: number;
  ended: string | null;
  succeeded: boolean;
}) {
  if (live.error?.code === "not_found" && succeeded) {
    return (
      <Text size="sm" c="dimmed">
        its session recorded no events
      </Text>
    );
  }
  if (live.error?.code === "not_found" && ended !== null) {
    return (
      <Alert color="red" title="It ended before its session started">
        <Text size="sm">{ended}</Text>
      </Alert>
    );
  }
  if (live.error?.code === "not_found") {
    return (
      <Alert color="gray" title="Waiting for its session to start" icon={<Loader size="xs" />}>
        <Text size="sm">
          {live.error.message}. Asked again every {retrySeconds} s.
        </Text>
      </Alert>
    );
  }
  if (live.error) return <ErrorPanel error={live.error} title="Its session's events could not be read" />;
  const { progress, maxIterations, metrics, stopping, finished } = live.state;
  const latest = metrics.at(-1);
  const share = progress && maxIterations ? Math.min(100, (100 * progress.iteration) / maxIterations) : null;
  return (
    <Stack gap="xs">
      {live.dropped && (
        <Text size="xs" c="yellow">
          reconnecting: {live.dropped.message}
        </Text>
      )}
      {finished && (
        <Alert color={finished.status === "ok" ? "green" : "red"} title={`Its run finished: ${finished.status}`}>
          {finished.error}
        </Alert>
      )}
      {stopping && <Alert color="orange" title={`Its run is stopping: ${stopping.replace(/_/g, " ")}`} />}
      <Group gap="xs">
        <Text size="sm">
          {progress
            ? `iteration ${progress.iteration}${maxIterations ? ` of ${maxIterations}` : ""}`
            : "no progress reported yet"}
        </Text>
        {progress?.perSecond != null && (
          <Text size="sm" c="dimmed">
            · {valueText(progress.perSecond)} it/s
          </Text>
        )}
        {progress?.stage && (
          <Text size="sm" c="dimmed">
            · {progress.stage}
          </Text>
        )}
      </Group>
      {share !== null && (() => {
        const tone = progressTone(live.state, ended, succeeded);
        // Its colour says how its run is going; moving only while it runs.
        return <Bar value={share} aria-label="progress" data-tone={tone} color="var(--tone)"
          striped={tone === "highlight"} animated={tone === "highlight"} />;
      })()}
      {latest && (
        <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="xs">
          <Figure label={`loss (iteration ${latest.iteration})`} value={valueText(latest.loss)} />
          <Figure label="grad norm" value={valueText(latest.gradNorm)} />
          <Figure label="learning rate" value={valueText(latest.learningRates?.[0])} />
          {Object.entries(latest.values)
            .slice(0, 5)
            .map(([name, value]) => (
              <Figure key={name} label={name} value={valueText(value)} />
            ))}
        </SimpleGrid>
      )}
    </Stack>
  );
}
