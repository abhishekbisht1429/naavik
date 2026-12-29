/** Deleting files, launches or a campaign: a trash button opening what the deletion would remove (a file goes with
 * the launches made from it), what is in the way (what depends on it, a launch still running), the results kept,
 * then deleting it as one deletion, kept in the version history and restorable from Deleted. */

import { ActionIcon, Alert, Button, Group, List, Modal, Stack, Text, Tooltip } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useDomainChange, useDomainPost } from "../../api/hooks";
import type { Model } from "../../api/models";
import { ActionGlyph } from "../../ui/actionIcons";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { AnchorLink } from "../../ui/links";
import { blockerText, keptText } from "./deletions";
import { launchPage } from "../home/pages";

export type DeletionTargets = { files?: string[]; launches?: string[]; campaigns?: string[] };

/** The trash button deleting `targets` (named `label` in its dialog's title) once its plan is reviewed; `disabled`
 * says why it cannot be deleted now; `onDeleted` is told the deletion made. `withText` shows "Delete" beside it. */
export function DeleteButton({ targets, label, disabled = null, onDeleted, withText = false }: {
  targets: DeletionTargets; label: string; disabled?: string | null; withText?: boolean;
  onDeleted?: (deletion: Model<"DeletionView">) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {withText ? (
        <Button size="xs" variant="subtle" color="red" leftSection={<ActionGlyph action="delete" />}
          disabled={disabled !== null} title={disabled ?? undefined} onClick={() => setOpen(true)}>
          Delete
        </Button>
      ) : (
        <Tooltip label={disabled ?? "Delete"}>
          <ActionIcon size="sm" variant="subtle" color="red" aria-label="Delete" disabled={disabled !== null}
            onClick={() => setOpen(true)}>
            <ActionGlyph action="delete" size={16} />
          </ActionIcon>
        </Tooltip>
      )}
      <Modal opened={open} onClose={() => setOpen(false)} title={`Delete ${label}`} size="lg">
        {open && <ConfirmDeletion targets={targets} onClose={() => setOpen(false)} onDeleted={onDeleted} />}
      </Modal>
    </>
  );
}

function body(targets: DeletionTargets) {
  return { files: targets.files ?? [], launches: targets.launches ?? [], campaigns: targets.campaigns ?? [] };
}

/** The deletion's plan, reviewed, then made. */
export function ConfirmDeletion({ targets, onClose, onDeleted }: {
  targets: DeletionTargets; onClose: () => void; onDeleted?: (deletion: Model<"DeletionView">) => void;
}) {
  const plan = useDomainPost("/api/v1/deletions/plan", body(targets));
  const remove = useDomainChange("/api/v1/deletions");
  const queries = useQueryClient();
  const current = plan.data;
  return (
    <Stack gap="sm">
      {plan.error && <ErrorPanel error={plan.error} />}
      {plan.isLoading && <Text size="sm" c="dimmed">Finding what goes with it…</Text>}
      {current && <DeletionPlan plan={current} />}
      {remove.error && <ErrorPanel error={remove.error} title="Nothing was deleted" />}
      <Group justify="space-between">
        <Text size="xs" c="dimmed">You can restore it from <AnchorLink to="/deleted" size="xs">Deleted</AnchorLink>.</Text>
        <Group gap="xs">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button color="red" disabled={!current?.deletable} loading={remove.isPending}
            onClick={() => remove.mutate(body(targets), {
              onSuccess: (deletion) => {
                void queries.invalidateQueries();
                onClose();
                onDeleted?.(deletion);
              },
            })}>
            Delete
          </Button>
        </Group>
      </Group>
    </Stack>
  );
}

/** What a deletion would remove, what is in the way, and what is kept. */
export function DeletionPlan({ plan }: { plan: Model<"DeletionPlanView"> }) {
  return (
    <Stack gap="xs">
      {plan.problems.length > 0 && (
        <Alert color="red" title="It cannot be deleted" role="alert">
          <List size="sm">{plan.problems.map((problem) => <List.Item key={problem.message}>{problem.message}</List.Item>)}</List>
        </Alert>
      )}
      {(plan.files.length > 0 || plan.launches.length > 0) && (
        <Stack gap={4} aria-label="What is deleted">
          <Text size="sm" fw={500}>Deleted</Text>
          <List size="sm" spacing={2}>
            {plan.files.map((path) => <List.Item key={path}><Text span ff="monospace" size="sm">{path}</Text></List.Item>)}
            {plan.launches.map((launch) => (
              <List.Item key={launch}>
                launch <AnchorLink {...launchPage(launch)} size="sm" ff="monospace">{launch}</AnchorLink>
              </List.Item>
            ))}
          </List>
        </Stack>
      )}
      {plan.blocked_by.length > 0 && (
        <Alert color="red" title="In the way" role="alert">
          <List size="sm">
            {plan.blocked_by.map((blocker) => (
              <List.Item key={`${blocker.name} ${blocker.reason} ${blocker.of}`}>{blockerText(blocker)}</List.Item>
            ))}
          </List>
          <Text size="xs" mt={4}>Delete them together, or change them first.</Text>
        </Alert>
      )}
      {plan.kept.length > 0 && <Text size="sm">{keptText(plan.kept)}</Text>}
      {plan.warnings.map((warning) => <Alert key={warning} color="yellow" p="xs"><Text size="sm">{warning}</Text></Alert>)}
    </Stack>
  );
}
