/** Moving files: a move's plan as shown before it is made, and moving a shared component file
 * between its campaign and the global components (planned as the dialog opens; moved only as
 * planned, with any other files of its level picked to move with it). */

import { ActionIcon, Button, Group, Modal, MultiSelect, Stack, Text, Tooltip } from "@mantine/core";
import { IconFolderDown, IconShare } from "@tabler/icons-react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useDomainChange, useDomainPost } from "../../api/hooks";
import type { Model } from "../../api/models";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { FILE_QUERIES } from "../sessions/SessionList";

/** A move's plan: each file's move, each name rewritten, each problem. */
export function MovePlan({ plan }: { plan: Model<"CampaignMovePlanView"> }) {
  return (
    <Stack gap={4} aria-label="The move">
      {plan.moves.map((move) => (
        <Text key={move.source} size="sm" ff="monospace">
          {move.source} → {move.destination}
        </Text>
      ))}
      {plan.rewritten.map((name) => (
        <Text key={`${name.file}:${name.old}`} size="xs" c="dimmed" ff="monospace">
          in {name.file}: {name.old} → {name.new}
        </Text>
      ))}
      {plan.problems.map((problem) => (
        <Text key={problem.message} size="sm" c="red">
          {problem.message}
        </Text>
      ))}
    </Stack>
  );
}

/** Where a shared component file moves: the global components, or into `campaign`. */
export type SharedFileDestination = { level: "repository"; campaign: null } | { level: "campaign"; campaign: string };

/** What moving to `to` is called. */
export function sharedFileMoveTitle(to: SharedFileDestination): string {
  return to.level === "repository" ? "Share globally" : `Bring into campaign ${to.campaign}`;
}

/** The icon button (named by its tooltip) moving the shared component file `path` to `to`, with its plan reviewed first;
 * `alongside`: the other files of its level, which can move with it. */
export function MoveSharedFile({ path, to, alongside }: { path: string; to: SharedFileDestination; alongside: string[] }) {
  const [open, setOpen] = useState(false);
  const title = sharedFileMoveTitle(to);
  return (
    <>
      <Tooltip label={title}>
        <ActionIcon variant="subtle" size="sm" aria-label={title} onClick={() => setOpen(true)}>
          {to.level === "repository" ? <IconShare size={16} /> : <IconFolderDown size={16} />}
        </ActionIcon>
      </Tooltip>
      <Modal opened={open} onClose={() => setOpen(false)} title={`${title}: ${path}`} size="lg">
        {open && <SharedFileMoveReview path={path} to={to} alongside={alongside} onClose={() => setOpen(false)} />}
      </Modal>
    </>
  );
}

function SharedFileMoveReview({ path, to, alongside, onClose }: {
  path: string; to: SharedFileDestination; alongside: string[]; onClose: () => void;
}) {
  const [also, setAlso] = useState<string[]>([]);
  const request = { paths: [path, ...also], level: to.level, campaign: to.campaign };
  const plan = useDomainPost("/api/v1/shared-file-moves/plan", request);
  const move = useDomainChange("/api/v1/shared-file-moves");
  const queries = useQueryClient();
  return (
    <Stack gap="sm">
      {alongside.length > 0 && (
        <MultiSelect label="Move with" description="other files of its level, when it names them" searchable clearable
          data={alongside} value={also} onChange={(value) => { setAlso(value); move.reset(); }} />
      )}
      {plan.error && <ErrorPanel error={plan.error} />}
      {plan.isFetching && !plan.data && <Text size="sm" c="dimmed">Loading</Text>}
      {plan.data && <MovePlan plan={plan.data} />}
      {move.error && <ErrorPanel error={move.error} title="Nothing was moved" />}
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>Cancel</Button>
        <Button disabled={!plan.data?.movable || plan.isFetching} loading={move.isPending}
          onClick={() => move.mutate(request, {
            onSuccess: () => {
              for (const key of FILE_QUERIES) void queries.invalidateQueries({ queryKey: [key] });
              onClose();
            },
          })}>
          Move
        </Button>
      </Group>
    </Stack>
  );
}
