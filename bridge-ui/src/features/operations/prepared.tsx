/** An operation prepared before it is run: what it would do, shown, then
 * confirmed and run only as shown. Its pieces (asking, the plan, the button
 * that confirms it), shared by the box an action opens (`OperationAction`)
 * and by a dialog that shows the plan beside what it is a plan of (a new
 * launch's choices). */

import { Alert, Button, type ButtonProps, Code, List, Text, Tooltip } from "@mantine/core";

import { type OperationKind, type OperationRequest, type Prepared, useOperation } from "../../api/hooks";
import { ActionGlyph } from "../../ui/actionIcons";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { at } from "../../ui/format";
import { summaryLines } from "./describe";

/** Told the operation that started (`fetched`: the download before it, not the operation asked for). */
export type OnStarted = (operation: string, fetched: boolean) => void;

/** Nothing is wrong with a plan: it warns of nothing and has something to do. */
function nothingWrong(plan: Prepared): boolean {
  return !plan.warnings?.length && summaryLines(plan.summary).length > 0;
}

/** An operation of `kind` as it is prepared: `ask` prepares it, `reset` forgets what was prepared. A launch whose
 * workstation data is missing is prepared as the download of that data first (`fetching`). */
export function usePrepared<K extends OperationKind>(kind: K) {
  const { prepare, run } = useOperation(kind);
  const fetchDatasets = useOperation("fetch-datasets");
  const shown = fetchDatasets.prepare.data ?? prepare.data;
  const fetching = shown?.summary.kind === "fetch-datasets";
  const reset = () => {
    prepare.reset();
    run.reset();
    fetchDatasets.prepare.reset();
    fetchDatasets.run.reset();
  };
  /** Runs `plan` as it was prepared. */
  const startPlan = (plan: Prepared, onStarted: OnStarted) => {
    const fetched = plan.summary.kind === "fetch-datasets";
    (fetched ? fetchDatasets.run : run).mutate(plan.prepared, { onSuccess: (started) => onStarted(started.operation, fetched) });
  };
  /** Prepares what is asked. `onStarted` given: once prepared it starts by itself when nothing is wrong with its
   * plan (and is left prepared, to be shown, when something is). */
  const ask = (asked: OperationRequest<K>, onStarted?: OnStarted) => {
    run.reset();
    fetchDatasets.prepare.reset();
    fetchDatasets.run.reset();
    prepare.mutate(asked, onStarted && { onSuccess: (plan) => { if (nothingWrong(plan)) startPlan(plan, onStarted); } });
  };
  return {
    kind, prepare, fetchDatasets, shown, fetching, ask, reset,
    /** Runs what is shown. */
    start: (onStarted: OnStarted) => { if (shown) startPlan(shown, onStarted); },
    /** Nothing is wrong with what is shown: it may start without being looked at, where that is asked. */
    clean: shown !== undefined && nothingWrong(shown),
    /** What runs what is shown: the operation, or the download before it. */
    run: fetching ? fetchDatasets.run : run,
    /** A launch that cannot be prepared until this machine has the data it uploads. */
    needsDatasets: kind === "launch" && prepare.error?.code === "dataset_fetch_required",
    /** What it would do, a line each. */
    lines: shown ? summaryLines(shown.summary) : [],
    /** Asked and answered (prepared, or refused): there is something to show. */
    answered: prepare.isSuccess || prepare.isError,
    /** Being prepared for the first time (nothing of it to show yet). */
    preparing: prepare.isPending && !prepare.data,
  };
}

export type PreparedState<K extends OperationKind> = ReturnType<typeof usePrepared<K>>;

/** What a prepared operation would do: its warnings, what it copies, its planned actions and until when it stays
 * prepared; or why it cannot be done, or did not start. */
export function PreparedPlan<K extends OperationKind>({ state }: { state: PreparedState<K> }) {
  const { prepare, fetchDatasets, shown, needsDatasets, lines, run } = state;
  const allCopies = shown?.summary.kind === "launch" ? shown.summary.copies ?? [] : [];
  const copies = allCopies.filter((copy) => !copy.copied_from);
  const checkpointCopies = allCopies.filter((copy) => copy.copied_from);
  return (
    <>
      {fetchDatasets.prepare.error && <ErrorPanel error={fetchDatasets.prepare.error} title="Downloads could not be prepared" />}
      {needsDatasets && !shown && (
        <Alert color="blue" title="Workstation data is missing">
          Review the downloads before preparing the upload.
        </Alert>
      )}
      {prepare.error && !needsDatasets && <ErrorPanel error={prepare.error} title="Cannot be done" />}
      {shown && (
        <>
          {shown.warnings?.map((warning) => (
            <Alert key={warning} color="yellow">
              {warning}
            </Alert>
          ))}
          {copies.length > 0 && (
            <Alert color="blue" title="Data copied from this machine">
              <Text size="sm">
                The launch reads {copies.length === 1 ? "this copy" : `these ${copies.length} copies`} when it
                runs (its progress shows how far), then uploads what the host lacks. Over this host’s
                confirmation threshold, it asks first.
              </Text>
            </Alert>
          )}
          {checkpointCopies.length > 0 && (
            <Alert color="blue" title="Checkpoints copied to the host">
              <Text size="sm">
                The training ran elsewhere, so the launch copies{" "}
                {checkpointCopies.length === 1 ? "the checkpoint" : `the ${checkpointCopies.length} checkpoints`} it
                analyses to where it runs, through this machine. When it runs, it reads each where it is, then
                copies those that are not there yet. Over this host’s confirmation threshold, it asks first.
              </Text>
            </Alert>
          )}
          {lines.length === 0 ? (
            <Text size="sm">Nothing to do.</Text>
          ) : (
            <>
              <Text size="sm">Planned actions (checked again at start):</Text>
              <List size="sm" aria-label="What it would do">
                {lines.map((line) => (
                  <List.Item key={line}>
                    <Code>{line}</Code>
                  </List.Item>
                ))}
              </List>
            </>
          )}
          <Text size="xs" c="dimmed">
            prepared until {at(shown.expires)}
          </Text>
        </>
      )}
      {run.error && <ErrorPanel error={run.error} title="Did not start" />}
    </>
  );
}

/** The button that runs what is prepared (`label`: Confirm), or the one that leads to it: Prepare again once what
 * was prepared is gone, Review downloads when this machine lacks the data. `onStarted`: the operation it started
 * (`fetched`: the download, not the operation asked for). Nothing prepared: no button, unless `waiting` says why
 * not yet (then the button, not offered). `held`: what is shown is not what would run now, so it is not offered. */
export function PreparedConfirm<K extends OperationKind>({ state, label = "Confirm", color, size, onStarted, waiting, held }: {
  state: PreparedState<K>; label?: string; color?: ButtonProps["color"]; size?: ButtonProps["size"];
  onStarted: OnStarted; waiting?: string; held?: string;
}) {
  const { kind, prepare, fetchDatasets, shown, fetching, needsDatasets, lines, run } = state;
  if (run.error?.code === "prepared_gone") {
    return (
      <Button size={size} onClick={() => {
        if (fetching && fetchDatasets.prepare.variables) {
          fetchDatasets.run.reset();
          fetchDatasets.prepare.mutate(fetchDatasets.prepare.variables);
        } else if (prepare.variables) {
          state.ask(prepare.variables);
        }
      }} loading={prepare.isPending || fetchDatasets.prepare.isPending}>
        Prepare again
      </Button>
    );
  }
  if (needsDatasets && !shown && prepare.variables) {
    return (
      <Button size={size} loading={fetchDatasets.prepare.isPending}
        onClick={() => fetchDatasets.prepare.mutate(prepare.variables as OperationRequest<"launch">)}>
        Review downloads
      </Button>
    );
  }
  if (!shown && waiting === undefined) return null;
  const reason = held ?? (shown ? undefined : waiting);
  return (
    <Tooltip label={reason} disabled={!reason}>
      <span style={{ display: "inline-flex" }}>
        <Button
          color={color}
          size={size}
          leftSection={<ActionGlyph action={kind} />}
          disabled={!shown || lines.length === 0 || held !== undefined}
          loading={run.isPending}
          onClick={() => state.start(onStarted)}
        >
          {fetching ? "Download on this machine" : label}
        </Button>
      </span>
    </Tooltip>
  );
}
