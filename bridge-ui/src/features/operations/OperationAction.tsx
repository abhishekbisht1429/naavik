/** An action on the bridge, done only as it was shown: the button
 * prepares it, a dialog shows what it would do, Confirm runs it, and a
 * drawer follows it to its end. */

import { Alert, Button, type ButtonProps, Code, Drawer, Group, List, Modal, Stack, Text } from "@mantine/core";
import { type ReactNode, useState } from "react";

import { type OperationKind, type OperationRequest, useOperation } from "../../api/hooks";
import { ActionGlyph } from "../../ui/actionIcons";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { at, size as formatSize } from "../../ui/format";
import { summaryLines } from "./describe";
import { OperationPanel } from "./OperationPanel";

export function OperationAction<K extends OperationKind>({
  kind,
  request,
  label,
  color,
  variant = "light",
  size,
  disabled = false,
  trigger,
  onSucceeded,
}: {
  kind: K;
  request: OperationRequest<K>;
  label: string;
  color?: ButtonProps["color"];
  variant?: ButtonProps["variant"];
  size?: ButtonProps["size"];
  /** Not offered now (what it would act on has problems). */
  disabled?: boolean;
  /** Drawn instead of the button: asks for more first, then prepares. */
  trigger?: (prepare: (request: OperationRequest<K>) => void, preparing: boolean) => ReactNode;
  /** Called when the operation it started has succeeded. */
  onSucceeded?: () => void;
}) {
  const { prepare, run } = useOperation(kind);
  const fetchDatasets = useOperation("fetch-datasets");
  const [following, setFollowing] = useState<{ operation: string; fetched: boolean } | null>(null);
  const shown = fetchDatasets.prepare.data ?? prepare.data;
  const fetchingDatasets = shown?.summary.kind === "fetch-datasets";
  const activeRun = fetchingDatasets ? fetchDatasets.run : run;
  const needsDatasets = kind === "launch" && prepare.error?.code === "dataset_fetch_required";
  const lines = shown ? summaryLines(shown.summary) : [];
  const uploads = shown?.summary.kind === "launch" ? shown.summary.uploads : null;
  const confirmUploads = Boolean(uploads && (uploads.over_limit || uploads.unknown_size));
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
        <Button color={color} variant={variant} leftSection={<ActionGlyph action={kind} />}
          size={size} onClick={() => ask()} loading={preparing} disabled={disabled}>
          {label}
        </Button>
      )}
      <Modal opened={prepare.isSuccess || prepare.isError} onClose={close} title={label} size="lg">
        <Stack>
          {fetchDatasets.prepare.error && <ErrorPanel error={fetchDatasets.prepare.error} title="Downloads could not be prepared" />}
          {needsDatasets && !shown && (
            <Alert color="blue" title="Workstation data is missing">
              Review the downloads before preparing the upload.
            </Alert>
          )}
          {prepare.error && !needsDatasets && <ErrorPanel error={prepare.error} title="It cannot be done" />}
          {shown && (
            <>
              {shown.warnings?.map((warning) => (
                <Alert key={warning} color="yellow">
                  {warning}
                </Alert>
              ))}
              {uploads && (
                <Alert color={confirmUploads ? "yellow" : "blue"} title="Pending data uploads">
                  <Text size="sm">
                    {formatSize(uploads.known_bytes)}{uploads.unknown_size ? " measured, plus uploads of unknown size" : " to transfer"}.
                    {" "}This host’s confirmation threshold is {formatSize(uploads.limit_bytes)}.
                    {uploads.over_limit && " The pending uploads exceed that threshold."}
                  </Text>
                </Alert>
              )}
              {lines.length === 0 ? (
                <Text size="sm">Nothing to do.</Text>
              ) : (
                <>
                  <Text size="sm">It would do this, and only this (it is checked again as it starts):</Text>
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
          {activeRun.error && <ErrorPanel error={activeRun.error} title="It did not start" />}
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
                        setFollowing({ operation: started.operation, fetched: fetchingDatasets });
                      },
                    })
                  }
                >
                  {fetchingDatasets ? "Download on this machine" : confirmUploads ? "Upload and launch" : "Confirm"}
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
