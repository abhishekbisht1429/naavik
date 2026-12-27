/** What an experiment's session says now: progress, latest metrics, how
 * its run is ending; "waiting" until its session starts. In two parts, for a page that shows them apart (an
 * analysis's: how it stands in sight, its training figures under its run details). */

import { Alert, Group, Loader, Paper, Progress as Bar, SimpleGrid, Stack, Text, Tooltip } from "@mantine/core";

import type { Streamed } from "../../api/hooks";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { notFiniteText, valueText } from "../../ui/format";
import { type Live, liveOfAttempt, progressTone } from "./live";
import { RunStrip } from "./RunStrip";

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

interface LiveProps {
  live: Streamed<Live>;
  retrySeconds: number;
  /** How it ended, where it has (its session will not start). */
  ended: string | null;
  /** It ran to its end, so a session without events is one that recorded none. */
  succeeded: boolean;
  /** The attempt its status is about (absent or null: the launch's own). */
  attempt?: number | null;
}

/** An earlier attempt's stop or end is not how this one stands. */
const ofAttempt = (streamed: Streamed<Live>, attempt?: number | null) => ({ ...streamed, state: liveOfAttempt(streamed.state, attempt) });

/** How its session stands: not started (waiting, or ended before it did), not readable, reconnecting, stopping,
 * or how its run finished; nothing while it runs with nothing to say. */
export function LiveStanding({ live: streamed, retrySeconds, ended, succeeded, attempt }: LiveProps) {
  const live = ofAttempt(streamed, attempt);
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
  const { stopping, finished } = live.state;
  return (
    <>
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
    </>
  );
}

/** How far its session is, by iteration: its iteration, of how many, how fast, what it runs, and a bar of it. */
function LiveIterations({ live, ended, succeeded }: { live: Streamed<Live>; ended: string | null; succeeded: boolean }) {
  const { progress, maxIterations } = live.state;
  const share = progress && maxIterations ? Math.min(100, (100 * progress.iteration) / maxIterations) : null;
  return (
    <>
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
    </>
  );
}

/** How far its session is, by stage (an analysis: one pass, so its iterations are no axis): the strip of the
 * stages it goes through, filled to where it stands (`RunStrip`); by iteration for one that did not say its
 * stages (run before sessions did); nothing while its session cannot be read. */
export function LiveStages({ live: streamed, ended, succeeded, attempt }: Omit<LiveProps, "retrySeconds">) {
  const live = ofAttempt(streamed, attempt);
  if (live.error) return null;
  const { progress, plan, finished } = live.state;
  // No stages said (run before sessions said theirs): by iteration, and nothing of one that ended saying none.
  if (!plan) return progress || (ended === null && !succeeded) ? <LiveIterations live={live} ended={ended} succeeded={succeeded} /> : null;
  const done = succeeded || finished?.status === "ok";
  // It stopped short: how its run says it ended, else that it did.
  const stoppedAs = done ? null : finished ? finished.status : ended !== null ? "stopped" : null;
  return (
    <RunStrip plan={plan} done={done} tone={progressTone(live.state, ended, succeeded)} perSecond={progress?.perSecond ?? null}
      stoppedAs={stoppedAs} now={progress ? { phase: progress.phase, component: progress.component, iteration: progress.iteration } : null} />
  );
}

/** Its session's figures as it trains: how far it is (its iteration, of how many, how fast), and its latest loss,
 * grad norm, learning rate and first few recorded values; nothing while its session cannot be read. */
export function LiveFigures({ live: streamed, ended, succeeded, attempt }: Omit<LiveProps, "retrySeconds">) {
  const live = ofAttempt(streamed, attempt);
  if (live.error) return null;
  const { metrics } = live.state;
  const latest = metrics.at(-1);
  return (
    <>
      <LiveIterations live={live} ended={ended} succeeded={succeeded} />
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
    </>
  );
}

/** How its session stands (`LiveStanding`), then its figures (`LiveFigures`). */
export function LivePanel(props: LiveProps) {
  // Not started, or not readable: that alone.
  if (props.live.error) return <LiveStanding {...props} />;
  return (
    <Stack gap="xs">
      <LiveStanding {...props} />
      <LiveFigures {...props} />
    </Stack>
  );
}
