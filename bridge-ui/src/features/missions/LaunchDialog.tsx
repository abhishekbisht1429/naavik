/** A new launch of a mission file, in one box: the host and code chosen, what it would launch (previewed as the
 * box opens, and again when asked), what launching would do, and Launch, which runs it as shown and is followed
 * there. One launch per host its jobs run on, each with its own preview, plan and Launch. */

import { Badge, Button, Divider, Group, Modal, Stack, Text } from "@mantine/core";
import { useEffect, useRef, useState } from "react";

import { useDomain, useDomainPost } from "../../api/hooks";
import { ActionGlyph } from "../../ui/actionIcons";
import { DataTable } from "../../ui/DataTable";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { OperationPanel } from "../operations/OperationPanel";
import { PreparedConfirm, PreparedPlan, usePrepared } from "../operations/prepared";
import { plural } from "./describe";
import { jobsOf, type Mission } from "./draft";
import { groupsText, type HostGroup, hostGroups, hostName } from "./hostGroups";
import { type CodeFrom, JobHostChoices, type LaunchChoiceState, LaunchChoices, useLaunchChoices } from "./LaunchChoices";
import { experimentColumns } from "./MissionFilesPage";
import { Problems } from "./RecipeRows";

/** The preview of `group`'s launch of the file at `path` (`split`: only its jobs). */
function previewDraft(path: string, mission: Mission, group: HostGroup, split: boolean, codeFrom: CodeFrom | null) {
  return { path, mission, host: group.host, ...(split ? { jobs: group.jobs } : {}), ...(codeFrom ? { code_from: codeFrom } : {}) };
}

/** Preview launch: the button, and the box it opens. Nothing is asked of the bridge (its hosts, a preview) until
 * it is first opened; `onLaunched`: a launch started from it was submitted. */
export function PreviewLaunch({ path, mission, onLaunched }: { path: string; mission: Mission; onLaunched?: () => void }) {
  const [opened, setOpened] = useState(false);
  const [asked, setAsked] = useState(false);
  return (
    <>
      <Button size="xs" leftSection={<ActionGlyph action="launch" />} onClick={() => {
        setAsked(true);
        setOpened(true);
      }}>
        Preview launch
      </Button>
      {asked && <LaunchDialog opened={opened} onClose={() => setOpened(false)} path={path} mission={mission} onLaunched={onLaunched} />}
    </>
  );
}

/** The box: its choices are kept while the page is open, what it previews is asked anew each time it opens. */
function LaunchDialog({ opened, onClose, path, mission, onLaunched }: {
  opened: boolean; onClose: () => void; path: string; mission: Mission; onLaunched?: () => void;
}) {
  const choices = useLaunchChoices({ file: path, path, canRemember: true });
  return (
    <Modal opened={opened} onClose={onClose} title="New launch" size="xl">
      <LaunchIt path={path} mission={mission} choices={choices} onClose={onClose} onLaunched={onLaunched} />
    </Modal>
  );
}

/** What is previewed: the choices as they were when asked (`at`: which asking). */
interface Asked {
  key: string;
  groups: HostGroup[];
  split: boolean;
  codeFrom: CodeFrom | null;
  at: number;
}

/** Launching the saved file: the host and code chosen, and a host per job when some run elsewhere; then, of the
 * choices as they were last previewed, each host's jobs: what they would launch, what launching would do, and
 * their Launch. A choice changed since leaves what is shown as it was, held until it is previewed again. */
function LaunchIt({ path, mission, choices, onClose, onLaunched }: {
  path: string; mission: Mission; choices: LaunchChoiceState; onClose: () => void; onLaunched?: () => void;
}) {
  const { codeFrom } = choices;
  const meta = useDomain("/api/v1/meta", {}, { staleTime: Infinity });
  const jobs = jobsOf(mission).map(([name]) => name);
  const groups = hostGroups(jobs, choices.host, choices.jobHosts, choices.hostNames);
  const split = groups.length > 1;
  const key = JSON.stringify(groups.map((group) => previewDraft(path, mission, group, split, codeFrom)));
  const [asked, setAsked] = useState<Asked | null>(null);
  const [runs, setRuns] = useState<CodeFrom | null>(null);
  // The hosts whose launch, of the choices previewed, is started: nothing of theirs is left to preview.
  const [launching, setLaunching] = useState<Record<string, boolean>>({});
  const launched = asked !== null && asked.groups.every((group) => launching[hostName(group.host)]);
  const preview = () => setAsked((now) => ({ key, groups, split, codeFrom, at: (now?.at ?? 0) + 1 }));
  // It opens previewed, once the choices it opens with are known (the hosts file read, what was remembered).
  const known = !choices.hosts.isPending && !meta.isPending;
  useEffect(() => {
    if (known && asked === null) preview();
  }, [known]); // eslint-disable-line react-hooks/exhaustive-deps
  const stale = asked !== null && asked.key !== key;
  if (jobs.length === 0) {
    return (
      <Stack gap="sm">
        <Text size="sm">The mission file has no jobs yet, so there is nothing to launch: Edit mission adds one.</Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Close</Button>
        </Group>
      </Stack>
    );
  }
  return (
    <Stack gap="sm">
      <LaunchChoices choices={choices} runs={stale ? null : runs} />
      {jobs.length > 1 && <JobHostChoices choices={choices} jobs={jobs} />}
      {jobs.length > 1 && (
        <Text size="sm" aria-label="What Launch makes">
          {groupsText(groups)}
          {split && <Text span size="sm" c="dimmed"> Each is launched separately.</Text>}
        </Text>
      )}
      <Group gap="xs" justify="flex-end">
        {stale && <Text size="sm" c="dimmed" role="status">The choices changed: what is below is of the earlier ones.</Text>}
        {launched && !stale && <Text size="sm" c="dimmed" role="status">Launched as shown: change a choice to preview another launch.</Text>}
        <Button size="xs" variant={stale ? "filled" : "default"} disabled={!known || (launched && !stale)} onClick={preview}>Preview again</Button>
      </Group>
      <Divider />
      {asked?.groups.map((group, index) => (
        <HostLaunch key={hostName(group.host)} path={path} mission={mission} group={group} split={asked.split} codeFrom={asked.codeFrom}
          at={asked.at} stale={stale} onRuns={index === 0 ? setRuns : undefined} onClose={onClose} onLaunched={onLaunched}
          onLaunching={(now) => setLaunching((before) => (Boolean(before[hostName(group.host)]) === now ? before : { ...before, [hostName(group.host)]: now }))} />
      ))}
      {(asked === null || asked.split) && (
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Close</Button>
        </Group>
      )}
    </Stack>
  );
}

/** One host's launch: its preview, what launching would do once that preview has no problem, and its Launch,
 * which runs it as shown; then the launch as it goes, in the same place, for as long as the choices previewed are
 * the ones it was started with (`onLaunching` says so). `split`: the mission's jobs run on several hosts, so it
 * launches only `group`'s. `stale`: of choices changed since, so not offered. */
function HostLaunch({ path, mission, group, split, codeFrom, at, stale, onRuns, onClose, onLaunched, onLaunching }: {
  path: string;
  mission: Mission;
  group: HostGroup;
  split: boolean;
  codeFrom: CodeFrom | null;
  at: number;
  stale: boolean;
  onRuns?: (runs: CodeFrom | null) => void;
  onClose: () => void;
  onLaunched?: () => void;
  onLaunching?: (launching: boolean) => void;
}) {
  const draft = previewDraft(path, mission, group, split, codeFrom);
  const preview = useDomainPost("/api/v1/mission-files/preview", draft);
  // Asked again with the same choices: read again (other choices are another question, read by themselves).
  const { refetch } = preview;
  const body = JSON.stringify(draft);
  const last = useRef({ at, body });
  useEffect(() => {
    if (last.current.at !== at && last.current.body === body) void refetch();
    last.current = { at, body };
  }, [at, body, refetch]);
  const shown = preview.data && !preview.isPlaceholderData ? preview.data : null;
  const problems = shown?.problems ?? [];
  const ready = shown !== null && problems.length === 0;
  const runs = shown?.code_from ?? null;
  useEffect(() => onRuns?.(runs), [onRuns, runs]);

  const plan = usePrepared("launch");
  const request = { mission_file: path, host: group.host, ...(split ? { jobs: group.jobs } : {}), ...(codeFrom ? { code_from: codeFrom } : {}) };
  // What it started: the launch (of these choices: previewed again as they are, it is still theirs), or first the
  // download of data this machine lacks (of that asking only).
  const [started, setStarted] = useState<{ operation: string; fetched: boolean; at: number; body: string } | null>(null);
  const launch = started && !started.fetched && started.body === body ? started.operation : null;
  const download = started?.fetched && started.at === at ? started.operation : null;
  const launching = launch !== null;
  useEffect(() => onLaunching?.(launching), [launching]); // eslint-disable-line react-hooks/exhaustive-deps
  // What launching would do, prepared for each preview that has no problem.
  useEffect(() => {
    if (stale || launch || download) return;
    if (ready) plan.ask(request);
    else plan.reset();
  }, [ready, shown, at]); // eslint-disable-line react-hooks/exhaustive-deps

  const where = hostName(group.host);
  const on = split ? ` on ${where}` : "";
  const heading = split && (
    <Text size="sm" fw={600}>
      On {where}: <Text span size="sm" fw={400}>job{group.jobs.length === 1 ? "" : "s"} {group.jobs.join(", ")}</Text>
    </Text>
  );
  const close = !split && <Button variant="default" onClick={onClose}>Close</Button>;
  if (launch) {
    return (
      <Stack gap="xs" aria-label={`The launch${on}`}>
        {heading}
        <OperationPanel operation={launch} onSucceeded={onLaunched} />
        {close && <Group justify="flex-end">{close}</Group>}
      </Stack>
    );
  }
  const waiting = preview.error ? "The preview failed" : problems.length ? "The preview has problems"
    : plan.preparing ? "Working out what it would do…" : "Previewing…";
  const held = stale ? "The choices changed: preview again" : preview.isFetching ? "Previewing…" : undefined;
  return (
    <Stack gap="xs" aria-label={split ? `Launch on ${where}` : undefined}>
      <Stack gap="xs" style={stale ? { opacity: 0.5 } : undefined}>
        {heading}
        {preview.isFetching && !shown && <Text size="sm" c="dimmed">Previewing…</Text>}
        {preview.error && <ErrorPanel error={preview.error} title="Preview failed" />}
        {shown && (
          <Stack gap="xs" aria-label={`Launch preview${on}`}>
            <Text size="sm">
              It would launch <Badge variant="light" tt="none">{plural(shown.experiments.length, "experiment")}</Badge>
              {shown.snapshot ? <> · the working tree as {shown.snapshot}</> : null}
            </Text>
            <Problems problems={problems} />
            <DataTable rows={shown.experiments} columns={experimentColumns()} rowKey={(row) => row.name}
              label={`Experiments${on}`} empty="No experiments to preview" maxHeight="18rem" />
          </Stack>
        )}
        {download ? (
          // The download, followed here; done, what launching would do is worked out again.
          <OperationPanel operation={download} onSucceeded={() => {
            setStarted(null);
            plan.ask(request);
          }} />
        ) : (
          <Stack gap="xs" aria-label={`Launch plan${on}`}>
            {plan.preparing && <Text size="sm" c="dimmed">Working out what it would do…</Text>}
            <PreparedPlan state={plan} />
          </Stack>
        )}
      </Stack>
      <Group justify="flex-end">
        {close}
        {!download && (
          <PreparedConfirm state={plan} size={split ? "xs" : undefined} label={split ? `Launch ${group.jobs.join(", ")} on ${where}` : "Launch"}
            waiting={waiting} held={held} onStarted={(operation, fetched) => setStarted({ operation, fetched, at, body })} />
        )}
      </Group>
    </Stack>
  );
}
