/** An action on the bridge, done only as it was shown: the button
 * prepares it, a dialog shows what it would do, Confirm runs it, and a
 * drawer follows it to its end. */

import { Alert, Button, type ButtonProps, Code, Drawer, Group, List, Modal, Stack, Text, Tooltip } from "@mantine/core";
import { type ReactNode, useState } from "react";

import { type OperationKind, type OperationRequest, useOperation } from "../../api/hooks";
import { ActionGlyph } from "../../ui/actionIcons";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { at } from "../../ui/format";
import { summaryLines } from "./describe";
import { OperationPanel } from "./OperationPanel";

export interface OperationActionProps<K extends OperationKind> {
  kind: K;
  request: OperationRequest<K>;
  label: string;
  color?: ButtonProps["color"];
  variant?: ButtonProps["variant"];
  size?: ButtonProps["size"];
  /** Not offered now (what it would act on has problems). */
  disabled?: boolean;
  disabledReason?: string;
  /** Drawn instead of the button: asks for more first, then prepares. */
  trigger?: (prepare: (request: OperationRequest<K>) => void, preparing: boolean) => ReactNode;
  /** Called when the operation it started has succeeded. */
  onSucceeded?: () => void;
  /** Called with the operation it started, which it then does not follow itself (no drawer): `OperationInPlace`. */
  onStarted?: (operation: string) => void;
}

export function OperationAction<K extends OperationKind>({
  kind,
  request,
  label,
  color,
  variant = "light",
  size,
  disabled = false,
  disabledReason,
  trigger,
  onSucceeded,
  onStarted,
}: OperationActionProps<K>) {
  const { prepare, run } = useOperation(kind);
  const fetchDatasets = useOperation("fetch-datasets");
  const [following, setFollowing] = useState<{ operation: string; fetched: boolean } | null>(null);
  const shown = fetchDatasets.prepare.data ?? prepare.data;
  const fetchingDatasets = shown?.summary.kind === "fetch-datasets";
  const activeRun = fetchingDatasets ? fetchDatasets.run : run;
  const needsDatasets = kind === "launch" && prepare.error?.code === "dataset_fetch_required";
  const lines = shown ? summaryLines(shown.summary) : [];
  const allCopies = shown?.summary.kind === "launch" ? shown.summary.copies ?? [] : [];
  const copies = allCopies.filter((copy) => !copy.copied_from);
  const checkpointCopies = allCopies.filter((copy) => copy.copied_from);
  const close = () => {
    prepare.reset();
    run.reset();
    fetchDatasets.prepare.reset();
    fetchDatasets.run.reset();
  };
  const ask = (asked: OperationRequest<K> = request) => {
    run.reset();
    prepare.mutate(asked);
  };
  const preparing = prepare.isPending && !prepare.data;
  return (
    <>
      {trigger ? trigger(ask, preparing) : (
        <Tooltip label={disabledReason} disabled={!disabled || !disabledReason}>
          <span style={{ display: "inline-flex" }}>
            <Button color={color} variant={variant} leftSection={<ActionGlyph action={kind} />}
              size={size} onClick={() => ask()} loading={preparing} disabled={disabled}>
              {label}
            </Button>
          </span>
        </Tooltip>
      )}
      <Modal opened={prepare.isSuccess || prepare.isError} onClose={close} title={label} size="lg">
        <Stack>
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
          {activeRun.error && <ErrorPanel error={activeRun.error} title="Did not start" />}
          <Group justify="flex-end">
            <Button variant="default" onClick={close}>
              Close
            </Button>
            {activeRun.error?.code === "prepared_gone" ? (
              <Button onClick={() => {
                if (fetchingDatasets && fetchDatasets.prepare.variables) {
                  fetchDatasets.run.reset();
                  fetchDatasets.prepare.mutate(fetchDatasets.prepare.variables);
                } else {
                  ask(prepare.variables);
                }
              }} loading={prepare.isPending || fetchDatasets.prepare.isPending}>
                Prepare again
              </Button>
            ) : needsDatasets && !shown && prepare.variables ? (
              <Button loading={fetchDatasets.prepare.isPending}
                onClick={() => fetchDatasets.prepare.mutate(prepare.variables as OperationRequest<"launch">)}>
                Review downloads
              </Button>
            ) : (
              shown && (
                <Button
                  color={color}
                  leftSection={<ActionGlyph action={kind} />}
                  disabled={lines.length === 0}
                  loading={activeRun.isPending}
                  onClick={() =>
                    activeRun.mutate(shown.prepared, {
                      onSuccess: (started) => {
                        close();
                        if (onStarted && !fetchingDatasets) onStarted(started.operation);
                        else setFollowing({ operation: started.operation, fetched: fetchingDatasets });
                      },
                    })
                  }
                >
                  {fetchingDatasets ? "Download on this machine" : "Confirm"}
                </Button>
              )
            )}
          </Group>
        </Stack>
      </Modal>
      <Drawer opened={following !== null} onClose={() => setFollowing(null)} position="right" size="lg"
        title={following?.fetched ? "Download datasets" : label}>
        {following && <OperationPanel operation={following.operation} onSucceeded={following.fetched ? undefined : onSucceeded} />}
      </Drawer>
    </>
  );
}
