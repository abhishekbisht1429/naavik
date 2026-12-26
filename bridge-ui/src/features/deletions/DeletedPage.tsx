/** Deleted: every deletion, newest first (kept in the version history, never erased). One opened shows the files it
 * removed (each as it was, read only) and its launches; Restore brings everything back as it was, once its plan
 * says nothing is in the way (a file at a path again, a launch here again). */

import { Alert, Badge, Button, Card, Code, Group, List, Modal, Stack, Text, Title } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useDomain, useDomainChange, useDomainPost } from "../../api/hooks";
import type { Model } from "../../api/models";
import { ActionGlyph } from "../../ui/actionIcons";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { AnchorLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { launchPage } from "../home/pages";

export function deletedSearch(search: Record<string, unknown>): { deletion?: string } {
  return typeof search.deletion === "string" && search.deletion ? { deletion: search.deletion } : {};
}

/** A deletion's summary as a title: "delete a.yaml" → "Delete a.yaml". */
function title(summary: string): string {
  return summary.charAt(0).toUpperCase() + summary.slice(1);
}

function when(time: string): string {
  return new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** How a deletion stands now, in a word. */
export function deletionState(deletion: Model<"DeletionView">): { label: string; color: string } {
  const removed = [...deletion.files, ...deletion.launches];
  const back = removed.filter((item) => item.back).length;
  if (back === 0) return { label: "Deleted", color: "red" };
  if (back === removed.length) return { label: "Restored", color: "teal" };
  return { label: "Partly restored", color: "yellow" };
}

export function DeletedPage({ opened, onOpen }: { opened?: string; onOpen: (deletion: string | undefined) => void }) {
  const deletions = useDomain("/api/v1/deletions", {});
  return (
    <Stack gap="md" p="md" maw={960}>
      <Stack gap={2}>
        <Title order={3}>Deleted</Title>
        <Text size="sm" c="dimmed">
          What was deleted here is kept in the version history: restoring brings it back as it was. Results on hosts were
          never touched.
        </Text>
      </Stack>
      <Loading query={deletions}>
        {(found) => found.length === 0 ? <Text size="sm" c="dimmed">Nothing was deleted.</Text> : (
          <Stack gap="xs" aria-label="Deletions">
            {found.map((deletion) => (
              <DeletionCard key={deletion.id} deletion={deletion} open={deletion.id === opened}
                onToggle={() => onOpen(deletion.id === opened ? undefined : deletion.id)} />
            ))}
          </Stack>
        )}
      </Loading>
    </Stack>
  );
}

function DeletionCard({ deletion, open, onToggle }: { deletion: Model<"DeletionView">; open: boolean; onToggle: () => void }) {
  const state = deletionState(deletion);
  return (
    <Card withBorder padding="sm" aria-label={`Deletion: ${deletion.summary}`}>
      <Group justify="space-between" wrap="nowrap">
        <Stack gap={0} miw={0}>
          <Text size="sm" fw={500} truncate>{title(deletion.summary)}</Text>
          <Text size="xs" c="dimmed">{when(deletion.time)}{deletion.restored ? ` · restored ${when(deletion.restored)}` : ""}</Text>
        </Stack>
        <Group gap="xs" wrap="nowrap">
          <Badge variant="light" color={state.color}>{state.label}</Badge>
          <Button size="xs" variant="subtle" onClick={onToggle}>{open ? "Close" : "Open"}</Button>
        </Group>
      </Group>
      {open && <DeletionDetail deletion={deletion} />}
    </Card>
  );
}

function DeletionDetail({ deletion }: { deletion: Model<"DeletionView"> }) {
  const [restoring, setRestoring] = useState(false);
  return (
    <Stack gap="xs" mt="sm">
      {deletion.files.length > 0 && (
        <Stack gap={4}>
          <Text size="sm" fw={500}>Files</Text>
          {deletion.files.map((file) => <DeletedFile key={file.path} deletion={deletion.id} file={file} />)}
        </Stack>
      )}
      {deletion.launches.length > 0 && (
        <Stack gap={4}>
          <Text size="sm" fw={500}>Launches</Text>
          <List size="sm" spacing={2}>
            {deletion.launches.map((item) => (
              <List.Item key={item.launch}>
                {item.back
                  ? <AnchorLink {...launchPage(item.launch)} size="sm" ff="monospace">{item.launch}</AnchorLink>
                  : <Text span size="sm" ff="monospace">{item.launch}</Text>}
                {item.back && <Text span size="xs" c="dimmed"> (here again)</Text>}
              </List.Item>
            ))}
          </List>
        </Stack>
      )}
      {deletion.gone && (
        <Group justify="flex-end">
          <Button size="xs" leftSection={<ActionGlyph action="resetLayout" />} onClick={() => setRestoring(true)}>Restore</Button>
        </Group>
      )}
      <Modal opened={restoring} onClose={() => setRestoring(false)} title="Restore what was deleted" size="lg">
        {restoring && <ConfirmRestore deletion={deletion.id} onClose={() => setRestoring(false)} />}
      </Modal>
    </Stack>
  );
}

/** A deleted file: its path, whether a file is there again, and its text as deleted on asking. */
function DeletedFile({ deletion, file }: { deletion: string; file: Model<"DeletedFileView"> }) {
  const [shown, setShown] = useState(false);
  const text = useDomain("/api/v1/deletions/{deletion}/files/{path}",
    { params: { path: { deletion, path: file.path } } }, { enabled: shown });
  return (
    <Stack gap={4}>
      <Group gap="xs">
        <Text size="sm" ff="monospace">{file.path}</Text>
        {file.back && <Text size="xs" c="dimmed">(a file is there again)</Text>}
        <Button size="compact-xs" variant="subtle" onClick={() => setShown(!shown)}>{shown ? "Hide" : "Show as deleted"}</Button>
      </Group>
      {shown && text.error && <ErrorPanel error={text.error} />}
      {shown && text.data && <Code block aria-label={`${file.path} as deleted`}>{text.data.text}</Code>}
    </Stack>
  );
}

/** "2 files and 1 launch come back as they were." */
export function restoredText(files: number, launches: number): string {
  const parts = [
    ...(files > 0 ? [`${files} file${files > 1 ? "s" : ""}`] : []),
    ...(launches > 0 ? [`${launches} launch${launches > 1 ? "es" : ""}`] : []),
  ];
  return files + launches === 1 ? `${parts[0]} comes back as it was.` : `${parts.join(" and ")} come back as they were.`;
}

function ConfirmRestore({ deletion, onClose }: { deletion: string; onClose: () => void }) {
  const plan = useDomainPost("/api/v1/deletions/{deletion}/restore/plan", undefined, { deletion });
  const restore = useDomainChange("/api/v1/deletions/{deletion}/restore", { deletion });
  const queries = useQueryClient();
  return (
    <Stack gap="sm">
      {plan.error && <ErrorPanel error={plan.error} />}
      {plan.data && plan.data.problems.length > 0 && (
        <Alert color="red" title="In the way" role="alert">
          <List size="sm">{plan.data.problems.map((problem) => <List.Item key={problem.message}>{problem.message}</List.Item>)}</List>
        </Alert>
      )}
      {plan.data?.restorable && <Text size="sm">{restoredText(plan.data.files.length, plan.data.launches.length)}</Text>}
      {restore.error && <ErrorPanel error={restore.error} title="Nothing was restored" />}
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>Cancel</Button>
        <Button disabled={!plan.data?.restorable} loading={restore.isPending}
          onClick={() => restore.mutate(undefined, { onSuccess: () => { void queries.invalidateQueries(); onClose(); } })}>
          Restore
        </Button>
      </Group>
    </Stack>
  );
}
