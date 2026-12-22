/** What an experiment's session says now: progress, latest metrics, how
 * its run is ending; "waiting" until its session starts. */

import { Alert, Group, Loader, Paper, Progress as Bar, SimpleGrid, Stack, Text, Tooltip } from "@mantine/core";

import type { Streamed } from "../../api/hooks";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { notFiniteText, valueText } from "../../ui/format";
import { type Live, liveOfAttempt, progressTone } from "./live";

/** A finished run's title, by the run registry's status. */
const RUN_FINISHED: Record<string, string> = {
  ok: "Run finished successfully",
  failed: "Run failed",
  interrupted: "Run interrupted",
};

/** A recorded value: "—" where none is recorded; one not finite (a loss gone NaN) said as such, in red. */
function Figure({ label, value }: { label: string; value: unknown }) {
  const notFinite = typeof value === "number" && !Number.isFinite(value) ? value : null;
  return (
    <Paper withBorder p="xs">
      <Text size="xs" c="dimmed">
        {label}
      </Text>
      {notFinite === null ? (
        <Text fw={600} ff="monospace">{valueText(value) || "—"}</Text>
      ) : (
        <Tooltip label={Number.isNaN(notFinite) ? "not a number" : "infinite"}>
          <Text fw={600} ff="monospace" c="red" style={{ alignSelf: "flex-start" }}>{notFiniteText(notFinite)}</Text>
        </Tooltip>
      )}
    </Paper>
  );
}

/** `ended`: how it ended, where it has (its session will not start);
 * `succeeded`: it ran to its end, so a session without events is one that
 * recorded none. */
export function LivePanel({
  live: streamed,
  retrySeconds,
  ended,
  succeeded,
  attempt,
}: {
  live: Streamed<Live>;
  retrySeconds: number;
  ended: string | null;
  succeeded: boolean;
  /** The attempt its status is about (absent or null: the launch's own). */
  attempt?: number | null;
}) {
  // An earlier attempt's stop or end is not how this one stands.
  const live = { ...streamed, state: liveOfAttempt(streamed.state, attempt) };
  if (live.error?.code === "not_found" && succeeded) {
    return (
      <Text size="sm" c="dimmed">
        No session events recorded
      </Text>
    );
  }
  if (live.error?.code === "not_found" && ended !== null) {
    return (
      <Alert color="red" title="Ended before the session started">
        <Text size="sm">{ended}</Text>
      </Alert>
    );
  }
  if (live.error?.code === "not_found") {
    return (
      <Alert color="gray" title="Waiting for the session to start" icon={<Loader size="xs" />}>
        <Text size="sm">
          {live.error.message}. Retrying every {retrySeconds} s.
        </Text>
      </Alert>
    );
  }
  if (live.error) return <ErrorPanel error={live.error} title="Could not read session events" />;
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
        <Alert color={finished.status === "ok" ? "green" : "red"} title={RUN_FINISHED[finished.status] ?? `Run ended: ${finished.status}`}>
          {finished.error}
        </Alert>
      )}
      {stopping && <Alert color="orange" title={`Run stopping: ${stopping.replace(/_/g, " ")}`} />}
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
          <Figure label={`loss (iteration ${latest.iteration})`} value={latest.loss} />
          <Figure label="grad norm" value={latest.gradNorm} />
          <Figure label="learning rate" value={latest.learningRates?.[0]} />
          {Object.entries(latest.values)
            .slice(0, 5)
            .map(([name, value]) => (
              <Figure key={name} label={name} value={value} />
            ))}
        </SimpleGrid>
      )}
    </Stack>
  );
}
