/** What a launch of a mission file is made with beside the file: the host and the code it runs, kept
 * per file in this browser when asked. The mission page offers them all; the builder, the host it
 * previews the file for. */

import { Checkbox, Group, Select, Stack, Text } from "@mantine/core";
import { useMemo, useState } from "react";

import { useDomain } from "../../api/hooks";
import { CODE } from "../sessions/LaunchSession";
import { keepMissionChoices, type MissionLaunchChoices, readMissionChoices } from "../sessions/launchChoices";
import { hostGroups } from "./hostGroups";

export type CodeFrom = keyof typeof CODE;

export interface LaunchChoiceState {
  /** The host picked (null: the default host). */
  host: string | null;
  /** Where its code comes from, picked for this launch (null: as the file says). */
  codeFrom: CodeFrom | null;
  /** A host per job that does not run on `host` (job -> host). */
  jobHosts: Record<string, string>;
  /** The hosts file's hosts. */
  hosts: ReturnType<typeof useHosts>;
  hostNames: string[];
  /** Whether a host was picked here (else the remembered or suggested one is taken). */
  hostPicked: boolean;
  suggestionListed: boolean;
  remember: boolean;
  canRemember: boolean;
  rememberFailed: boolean;
  setHost: (host: string | null) => void;
  setCodeFrom: (code: CodeFrom | null) => void;
  /** Run `job` on `host` (null: on the launch host). */
  setJobHost: (job: string, host: string | null) => void;
  setRemember: (remember: boolean) => void;
}

function useHosts() {
  return useDomain("/api/v1/hosts", {});
}

/** The choices for launches of the file `file` (null: a new one, nothing remembered for it), saved at
 * `path` once `canRemember`; `suggestedHost` until one is picked, when the hosts file lists it. */
export function useLaunchChoices({ file, path, canRemember, suggestedHost = null }: {
  file: string | null;
  path: string;
  canRemember: boolean;
  suggestedHost?: string | null;
}): LaunchChoiceState {
  // undefined: none picked yet (the remembered or suggested host when listed, else the default).
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const [pickedCode, setPickedCode] = useState<CodeFrom | null | undefined>(undefined);
  const [pickedJobHosts, setPickedJobHosts] = useState<Record<string, string> | undefined>(undefined);
  const [remembered, setRemembered] = useState<{ key: string; value: boolean } | null>(null);
  const [rememberFailed, setRememberFailed] = useState(false);
  const repository = useDomain("/api/v1/meta", {}, { staleTime: Infinity }).data?.repository;
  const kept = useMemo(() => (repository && file ? readMissionChoices(repository, file) : null), [repository, file]);
  const rememberKey = JSON.stringify([repository, file]);
  const remember = remembered?.key === rememberKey ? remembered.value : kept !== null;
  const hosts = useHosts();
  const hostNames = (hosts.data?.items ?? []).map((item) => item.name);
  const suggestionListed = suggestedHost !== null && hostNames.includes(suggestedHost);
  const rememberedHost = kept?.host && hostNames.includes(kept.host) ? kept.host : null;
  const host = picked !== undefined ? picked : rememberedHost ?? (suggestionListed ? suggestedHost : null);
  const codeFrom = pickedCode !== undefined ? pickedCode : kept?.code_from ?? null;
  const jobHosts = pickedJobHosts ?? kept?.job_hosts ?? {};
  const allowed = Boolean(repository && canRemember);
  const store = (choices: MissionLaunchChoices | null) => {
    if (!repository || !allowed) return false;
    try {
      keepMissionChoices(repository, path, choices);
      setRememberFailed(false);
      return true;
    } catch {
      setRememberFailed(true);
      return false;
    }
  };
  return {
    host, codeFrom, jobHosts, hosts, hostNames, hostPicked: picked !== undefined, suggestionListed, remember,
    canRemember: allowed, rememberFailed,
    setHost: (value) => {
      setPicked(value);
      if (remember) store({ host: value, code_from: codeFrom, job_hosts: jobHosts });
    },
    setCodeFrom: (value) => {
      setPickedCode(value);
      if (remember) store({ host, code_from: value, job_hosts: jobHosts });
    },
    setJobHost: (job, value) => {
      const { [job]: _dropped, ...others } = jobHosts;
      const next = value === null ? others : { ...others, [job]: value };
      setPickedJobHosts(next);
      if (remember) store({ host, code_from: codeFrom, job_hosts: next });
    },
    setRemember: (value) => {
      if (store(value ? { host, code_from: codeFrom, job_hosts: jobHosts } : null)) setRemembered({ key: rememberKey, value });
    },
  };
}

/** The host of `choices` alone, under `label`: what the builder previews the file for. */
export function HostChoice({ choices, label }: { choices: LaunchChoiceState; label: string }) {
  return (
    <Select
      label={label}
      placeholder="the default host"
      clearable
      data={choices.hostNames}
      value={choices.host}
      onChange={choices.setHost}
    />
  );
}

/** The host, the code to run and whether to remember them; `runs`: where the code comes from as the file
 * says (`code_to_run`), when known. */
export function LaunchChoices({ choices, runs }: { choices: LaunchChoiceState; runs?: CodeFrom | null }) {
  return (
    <>
      <Group align="end">
        <HostChoice choices={choices} label="Launch host" />
        <Select
          label="Code override for this launch"
          placeholder={runs ? `${CODE[runs]} (code_to_run)` : "Use the saved preference or default"}
          clearable
          w={285}
          data={Object.entries(CODE).map(([value, label]) => ({ value, label }))}
          value={choices.codeFrom}
          onChange={(value) => choices.setCodeFrom(value as CodeFrom | null)}
        />
        <Checkbox label="Remember these choices" checked={choices.remember} disabled={!choices.canRemember}
          onChange={(event) => choices.setRemember(event.currentTarget.checked)} />
      </Group>
      {choices.rememberFailed && <Text role="status" size="sm" c="red">This browser could not save the choices.</Text>}
    </>
  );
}

/** A host per job of `jobs`, each "the same as the launch host" until another is picked, folded away
 * under what they come to: all on the launch host, or split across hosts. */
export function JobHostChoices({ choices, jobs }: { choices: LaunchChoiceState; jobs: string[] }) {
  const groups = hostGroups(jobs, choices.host, choices.jobHosts, choices.hostNames);
  const launchHost = choices.host ?? "the default host";
  const summary = groups.length > 1 ? `split across ${groups.length} hosts` : `all on ${launchHost}`;
  // Open at first when the jobs are split (remembered so), then as the user leaves it.
  const [open, setOpen] = useState(groups.length > 1);
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <Text span size="sm">Hosts per job ({summary})</Text>
      </summary>
      <Stack gap={4} mt={4} aria-label="Hosts per job">
        <Text size="xs" c="dimmed">
          A job given another host is launched there, as a launch of its own; the jobs on one host are launched together.
        </Text>
        {jobs.map((job) => {
          const picked = choices.jobHosts[job];
          return (
            <Group key={job} gap="xs" align="center">
              <Text size="sm" w={140} ff="monospace" style={{ overflowWrap: "anywhere" }}>{job}</Text>
              <Select
                aria-label={`Host for job ${job}`}
                size="xs"
                w={260}
                placeholder={`same as the launch host (${launchHost})`}
                clearable
                data={choices.hostNames}
                value={picked !== undefined && choices.hostNames.includes(picked) ? picked : null}
                onChange={(value) => choices.setJobHost(job, value)}
              />
            </Group>
          );
        })}
      </Stack>
    </details>
  );
}
