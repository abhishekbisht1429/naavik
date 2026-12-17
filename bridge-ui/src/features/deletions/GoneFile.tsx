/** A launch's file that is gone from the repository: deleted here (a link to its deletion, where it is restored), or
 * gone some other way (by hand, by Git, on another branch), then brought back as the launch ran it, or followed to
 * the file it is now when it was renamed outside naavik. Never hidden: a file may be gone only for a while. */

import { Autocomplete, Button, Code, Group, Stack, Text } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";

import { useDomain, useDomainChange } from "../../api/hooks";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { AnchorLink } from "../../ui/links";

/** `suffix`: said after the file (the version the launch ran). */
export function GoneFile({ file, launch, suffix = null }: { file: string; launch: string; suffix?: ReactNode }) {
  const deleted = useDomain("/api/v1/deletions", { params: { query: { file } } });
  const deletion = deleted.data?.find((item) => item.files.some((removed) => removed.path === file && !removed.back));
  if (deletion) {
    return (
      <Text size="sm" c="dimmed">
        launched from <Code fz="sm">{file}</Code>{suffix}, deleted:{" "}
        <AnchorLink to="/deleted" search={{ deletion: deletion.id }} size="sm">restore it from Deleted</AnchorLink>
      </Text>
    );
  }
  return <NoLongerThere file={file} launch={launch} suffix={suffix} />;
}

function NoLongerThere({ file, launch, suffix }: { file: string; launch: string; suffix: ReactNode }) {
  const [following, setFollowing] = useState(false);
  const [now, setNow] = useState("");
  const bringBack = useDomainChange("/api/v1/launched-files/bring-back");
  const follow = useDomainChange("/api/v1/launched-files/file-now");
  const graph = useDomain("/api/v1/config-graph", {}, { enabled: following });
  const queries = useQueryClient();
  const done = () => void queries.invalidateQueries();
  const files = (graph.data?.files ?? []).filter((item) => item.kind === "mission" || item.kind === "session").map((item) => item.path);
  return (
    <Stack gap={4}>
      <Group gap="xs">
        <Text size="sm" c="dimmed">launched from <Code fz="sm">{file}</Code>{suffix}, no longer in the repository</Text>
        <Button size="compact-xs" variant="light" loading={bringBack.isPending}
          onClick={() => bringBack.mutate({ launch }, { onSuccess: done })}>
          Bring back as launched
        </Button>
        <Button size="compact-xs" variant="subtle" onClick={() => setFollowing(!following)}>It is now…</Button>
      </Group>
      {following && (
        <Group gap="xs" align="end">
          <Autocomplete size="xs" label="The file it was renamed to" placeholder="missions/…" data={files} value={now}
            onChange={setNow} w={360} />
          <Button size="xs" disabled={!files.includes(now)} loading={follow.isPending}
            onClick={() => follow.mutate({ launched: file, now }, { onSuccess: () => { setFollowing(false); done(); } })}>
            Follow it
          </Button>
        </Group>
      )}
      {bringBack.error && <ErrorPanel error={bringBack.error} title="It was not brought back" />}
      {follow.error && <ErrorPanel error={follow.error} title="It is not followed" />}
    </Stack>
  );
}
