/** A launch's checkpoints, read where it ran once they are first shown
 * (`naavik checkpoints`), for what draws them (the launch page's run tree,
 * `LaunchRunTree`); and the bar of results marked to compare. */

import { Button, Group, Loader, Stack, Switch, Text } from "@mantine/core";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { useDomain } from "../../api/hooks";
import type { ExperimentRef } from "../sessionData/compare";
import { ButtonLink } from "../../ui/links";
import { plural } from "../missions/describe";
import { Loading } from "../../ui/Loading";
import type { Listed } from "./checkpointSelection";

/** The results marked for comparison, and the way to compare them. */
export function MarkedBar({ marked, onMarked }: { marked: ExperimentRef[]; onMarked: (next: ExperimentRef[]) => void }) {
  const [a, b] = marked;
  return (
    <Group gap="sm" role="group" aria-label="Marked to compare">
      {marked.map((ref, index) => (
        <Text key={`${ref.mission}/${ref.experiment}`} size="xs" ff="monospace">
          <b>{"AB"[index]}</b> {ref.mission} · {ref.experiment}
        </Text>
      ))}
      {a && b ? (
        <ButtonLink to="/data-comparison" search={{ a, b }} size="compact-xs" variant="light">
          Compare their recorded data
        </ButtonLink>
      ) : (
        <Text size="xs" c="dimmed">mark another result to compare with</Text>
      )}
      <Button size="compact-xs" variant="subtle" onClick={() => onMarked([])}>Clear</Button>
    </Group>
  );
}

/** A launch's checkpoints, read where it ran (or from its fetched copy
 * here), then `children` given them. `shown`: whether they are in view.
 * Listing them reads the host, so it waits until they first are, and keeps
 * what it read after they are hidden; read again only on Refresh. */
export function CheckpointsRead({ mission, shown = true, experiments = null, host = null, readAgain = 0, unread, whileListing, children }: {
  mission: string; shown?: boolean;
  /** Read again each time this grows (as the launch's runs say they saved checkpoints not listed yet). */
  readAgain?: number;
  /** What is shown when they cannot be listed, given why (none: why, alone). */
  unread?: (error: Error) => ReactNode;
  /** What is shown while they are listed, under the word that they are (none: nothing more). */
  whileListing?: ReactNode;
  /** How many experiments it has and the host it ran on, when known: said while they are listed. */
  experiments?: number | null; host?: string | null;
  children: (listed: Listed) => ReactNode;
}) {
  const [asked, setAsked] = useState(shown);
  useEffect(() => {
    if (shown) setAsked(true);
  }, [shown]);
  const [fetchedCopy, setFetchedCopy] = useState(false);
  const listed = useDomain(
    "/api/v1/missions/{mission}/checkpoints",
    { params: { path: { mission }, query: { fetched_copy: fetchedCopy } } },
    // Read again only on Refresh: not as the section is opened again, nor as the window is focused.
    { enabled: asked, refetchOnMount: false, refetchOnWindowFocus: false },
  );
  const readFor = useRef(readAgain);
  useEffect(() => {
    if (readAgain <= readFor.current) return;
    readFor.current = readAgain;
    if (asked) void listed.refetch();
  }, [readAgain, asked]);
  return (
    <Stack gap="xs">
      <Group>
        <Button size="xs" variant="light" onClick={() => void listed.refetch()} loading={listed.isFetching} disabled={!asked}>
          Refresh
        </Button>
        <Switch
          size="xs"
          label="from its fetched copy here"
          checked={fetchedCopy}
          onChange={(event) => setFetchedCopy(event.currentTarget.checked)}
        />
      </Group>
      {asked && listed.data === undefined && !listed.error && (
        <Group gap="xs" role="status">
          <Loader size="xs" />
          <Text size="sm" c="dimmed">
            Listing the checkpoints{experiments !== null ? ` of ${plural(experiments, "experiment")}` : ""}
            {fetchedCopy ? " from its fetched copy here" : host ? ` on ${host}` : " where it ran"}…
          </Text>
        </Group>
      )}
      {asked && listed.data === undefined && !listed.error && whileListing}
      {asked && listed.error && unread ? unread(listed.error)
        : asked && (listed.data !== undefined || listed.error) && <Loading query={listed}>{(data) => children(data)}</Loading>}
    </Stack>
  );
}
