/** A mission: its file and every launch of it. What the file runs, launching it (previewed on request),
 * its launches with the version of the file each ran, and the file itself; Edit mission opens the
 * builder. Nothing is compiled on opening. */

import { Badge, Button, Code, Divider, Group, List, Paper, Stack, Text, Title, Tooltip } from "@mantine/core";
import { IconInfoCircle } from "@tabler/icons-react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";

import { useDomain, useDomainPost } from "../../api/hooks";
import type { Model } from "../../api/models";
import { DataTable } from "../../ui/DataTable";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { AnchorLink, BackLink, ButtonLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { campaignOf } from "../campaigns/campaigns";
import { MissionLaunches } from "../launches/MissionLaunches";
import { VersionTag } from "../launches/VersionHistory";
import { HistoryButton } from "../configs/ConfigHistory";
import { RenameFile } from "../configs/RenameFile";
import { fileName } from "../components/SharedFile";
import { DeleteButton } from "../deletions/DeleteButton";
import { LocalGraphButton } from "../home/LocalGraph";
import { fileNodeId } from "../home/pages";
import { LaunchSession } from "../sessions/LaunchSession";
import type { Tone } from "../../ui/theme";
import { OperationAction } from "../operations/OperationAction";
import {
  addressLabel, addressOfRow, afterOf, baseFileOf, jobsOf, type Mission, type Recipe, recipeSessionsOf, recipesOf, rowsOf, valuesText,
} from "./draft";
import { experimentCount, plural, resourcesText, totalExperiments } from "./describe";
import { groupsText, type HostGroup, hostGroups, hostName } from "./hostGroups";
import { GeneratedBadge } from "./launchedFiles";
import { type CodeFrom, JobHostChoices, LaunchChoices, useLaunchChoices } from "./LaunchChoices";
import { experimentColumns, Problems } from "./MissionFilesPage";

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.ya?ml$/, "");
}

/** A heading with what it is about: `note` shown under it, `more` on its ⓘ. */
function Heading({ order, title, note, more, toned = false, children }: {
  order: 3 | 4 | 5 | 6; title: string; note?: string; more?: string; toned?: boolean; children?: React.ReactNode;
}) {
  return (
    <Stack gap={0}>
      <Group justify="space-between" align="center" gap="xs">
        <Group gap={6} align="center">
          <Title order={order} data-toned={toned || undefined}>{title}</Title>
          {more && (
            <Tooltip label={more} multiline w={320}>
              <IconInfoCircle size={16} aria-label={`About ${title}`} style={{ opacity: 0.7 }} />
            </Tooltip>
          )}
        </Group>
        {children}
      </Group>
      {note && <Text size="xs" c="dimmed">{note}</Text>}
    </Stack>
  );
}

/** A part of the page, bordered in its `tone`: its heading, what it is on its ⓘ (`more`), and `actions`
 * beside it; then its content. */
function Panel({ title, tone, more, actions, children }: {
  title: string; tone: Tone; more: string; actions?: React.ReactNode; children: React.ReactNode;
}) {
  return (
    <Paper component="section" withBorder p="md" radius="md" aria-label={title} data-tone={tone}>
      <Stack gap="sm">
        <Heading order={3} title={title} more={more} toned>{actions}</Heading>
        {children}
      </Stack>
    </Paper>
  );
}

/** A session file, opening its canvas (`/configs/$` would edit it as fields). */
function SessionLink({ path }: { path: string }) {
  return <AnchorLink to="/sessions/$" params={{ _splat: path }} ff="monospace" size="sm">{path}</AnchorLink>;
}

/** What the mission file says: its session file, and each job with its resources and the experiments
 * its recipes make (the sessions each runs, what it changes and varies, the launch whose checkpoints it
 * analyses); and the launches it runs after. Read from the file alone, nothing compiled. */
function MissionSummary({ mission }: { mission: Mission }) {
  const base = baseFileOf(mission);
  const after = afterOf(mission);
  const jobs = jobsOf(mission);
  const total = totalExperiments(jobs.map(([, job]) => job));
  return (
    <Stack gap="md">
      <Stack gap={4} aria-label="Session file">
        <Heading order={5} title="Session file" note="The base session config for this mission."
          more="Every recipe runs this session file unless it names its own; a recipe's overrides and vary rows change it." />
        {base ? <Text size="sm"><SessionLink path={base} /></Text> : <Text size="sm" c="dimmed">none: each recipe names its own</Text>}
      </Stack>
      <Stack gap="xs" aria-label="Jobs">
        <Heading order={5} title="Jobs" note="The jobs under this mission."
          more="A job is experiments that share their resources and run as one scheduler job; each of its recipes says which experiments to make." />
        {jobs.length === 0 ? <Text size="sm" c="dimmed">No jobs yet: launching does nothing.</Text> : (
          <Text size="sm" aria-label="Experiments in all">
            {total === null ? `Experiments in ${plural(jobs.length, "job")}: how many depends on the checkpoints analysed.`
              : `${plural(total, "experiment")} in ${plural(jobs.length, "job")}.`}
          </Text>
        )}
        {jobs.map(([name, job]) => {
          const resources = resourcesText(job);
          const recipes = recipesOf(job);
          const count = totalExperiments([job]);
          return (
            <Paper key={name} withBorder p="sm" aria-label={`Job ${name}`} data-tone="violet">
              <Stack gap={6}>
                <Group gap="xs" align="baseline">
                  <Title order={6} ff="monospace">{name}</Title>
                  <Text size="xs" c="dimmed">
                    {resources ? `each experiment: ${resources}` : "no resources set for its experiments yet"}
                  </Text>
                </Group>
                <Text size="sm" fw={500}>
                  Experiments ({count === null ? "one per checkpoint analysed, in part" : count})
                </Text>
                <List size="sm" spacing={4}>
                  {recipes.map((recipe, index) => <RecipeLine key={index} recipe={recipe} index={index} />)}
                </List>
              </Stack>
            </Paper>
          );
        })}
      </Stack>
      {after.length > 0 && (
        <Text size="sm">
          A launch of it starts only once these launches succeeded:{" "}
          {after.map((id, index) => (
            <span key={id}>{index ? ", " : ""}<AnchorLink to="/launches/$launch" params={{ launch: id }} ff="monospace" size="sm">{id}</AnchorLink></span>
          ))}
        </Text>
      )}
    </Stack>
  );
}

/** One recipe in words: how many experiments, from which session file, what it changes and varies. */
function RecipeLine({ recipe, index }: { recipe: Recipe; index: number }) {
  const sessions = recipeSessionsOf(recipe);
  const count = experimentCount(recipe);
  const varies = rowsOf(recipe, "vary").map((row) => {
    const address = addressOfRow(row);
    return `${address ? addressLabel(address) : "?"} over ${valuesText(row.values)}`;
  });
  const overrides = rowsOf(recipe, "overrides").length;
  const source = recipe.from_mission;
  const analyses = source && typeof source === "object" && "id" in source ? String((source as { id: unknown }).id) : null;
  return (
    <List.Item aria-label={`Recipe ${String(recipe.name ?? index + 1)}`}>
      <Text size="sm" span c="dimmed">Recipe </Text>
      <Text size="sm" span fw={500}>{String(recipe.name ?? `${index + 1}`)}</Text>
      <Text size="sm" span c="dimmed">
        {" "}({count === null ? "one experiment per checkpoint analysed" : plural(count, "experiment")}):
      </Text>{" "}
      {sessions.length ? <>the session file{sessions.length === 1 ? "" : "s"}{" "}
        {sessions.map((path, at) => <span key={path}>{at ? ", " : ""}<SessionLink path={path} /></span>)}</>
        : <Text size="sm" span>the session file above</Text>}
      <Text size="sm" span>
        {overrides > 0 ? `, with ${plural(overrides, "setting")} changed` : varies.length === 0 && !analyses ? ", unchanged" : ""}
        {varies.length > 0 && `, varying ${varies.join("; ")}`}
      </Text>
      {analyses && (
        <Text size="sm" span>, analysing the checkpoints of the launch{" "}
          <AnchorLink to="/launches/$launch" params={{ launch: analyses }} ff="monospace" size="sm">{analyses}</AnchorLink>
        </Text>
      )}
    </List.Item>
  );
}

/** The preview of `group`'s launch of the file at `path` (`split`: only its jobs). */
function previewDraft(path: string, mission: Mission, group: HostGroup, split: boolean, codeFrom: CodeFrom | null) {
  return { path, mission, host: group.host, ...(split ? { jobs: group.jobs } : {}), ...(codeFrom ? { code_from: codeFrom } : {}) };
}

/** Launching the saved file: the host and code chosen, and a host per job when some run elsewhere;
 * previewed when asked, each host's jobs launched once its preview has no problem: one launch per host. */
function LaunchIt({ path, mission }: { path: string; mission: Mission }) {
  const choices = useLaunchChoices({ file: path, path, canRemember: true });
  const { codeFrom } = choices;
  const jobs = jobsOf(mission).map(([name]) => name);
  const groups = hostGroups(jobs, choices.host, choices.jobHosts, choices.hostNames);
  const split = groups.length > 1;
  const key = JSON.stringify(groups.map((group) => previewDraft(path, mission, group, split, codeFrom)));
  const [asked, setAsked] = useState<string | null>(null);
  const [runs, setRuns] = useState<CodeFrom | null>(null);
  // A preview is of the choices it was asked with; changing them asks again.
  const current = asked === key;
  const previewButton = (
    <Button size="xs" variant="light" onClick={() => setAsked(key)}>Preview launch</Button>
  );
  return (
    <Stack gap="xs">
      <LaunchChoices choices={choices} runs={current ? runs : null} />
      {jobs.length > 1 && <JobHostChoices choices={choices} jobs={jobs} />}
      {jobs.length > 1 && (
        <Text size="sm" aria-label="What Launch makes">
          {groupsText(groups)}
          {split && <Text span size="sm" c="dimmed"> Each is launched separately.</Text>}
        </Text>
      )}
      {split && <Group gap="xs">{previewButton}</Group>}
      {groups.map((group, index) => (
        <HostLaunch key={hostName(group.host)} path={path} mission={mission} group={group} split={split} asked={current}
          codeFrom={codeFrom} previewButton={split ? null : previewButton} onRuns={index === 0 ? setRuns : undefined} />
      ))}
    </Stack>
  );
}

/** One host's launch: its preview (once asked) and its Launch, enabled when that preview has no
 * problem; `split`: the mission's jobs run on several hosts, so it launches only `group`'s jobs. */
function HostLaunch({ path, mission, group, split, asked, codeFrom, previewButton, onRuns }: {
  path: string;
  mission: Mission;
  group: HostGroup;
  split: boolean;
  asked: boolean;
  codeFrom: CodeFrom | null;
  previewButton: ReactNode;
  onRuns?: (runs: CodeFrom | null) => void;
}) {
  const preview = useDomainPost("/api/v1/mission-files/preview", asked ? previewDraft(path, mission, group, split, codeFrom) : null);
  const problems = asked ? preview.data?.problems ?? [] : [];
  const ready = asked && preview.isSuccess && !preview.isPlaceholderData && problems.length === 0;
  const runs = asked && preview.data && !preview.isPlaceholderData ? preview.data.code_from ?? null : null;
  useEffect(() => onRuns?.(runs), [onRuns, runs]);
  const where = hostName(group.host);
  const launch = (
    <OperationAction kind="launch" variant="filled" size="xs"
      label={split ? `Launch ${group.jobs.join(", ")} on ${where}` : "Launch"}
      request={{ mission_file: path, host: group.host, ...(split ? { jobs: group.jobs } : {}), ...(codeFrom ? { code_from: codeFrom } : {}) }}
      disabled={!ready} disabledReason={asked ? (preview.isFetching ? "Previewing…" : "Preview has problems") : "Preview first"} />
  );
  return (
    <Stack gap="xs" aria-label={split ? `Launch on ${where}` : undefined}>
      {split ? (
        <Group justify="space-between" align="center">
          <Text size="sm" fw={600}>
            On {where}: <Text span size="sm" fw={400}>job{group.jobs.length === 1 ? "" : "s"} {group.jobs.join(", ")}</Text>
          </Text>
          {launch}
        </Group>
      ) : (
        <Group gap="xs">{previewButton}{launch}</Group>
      )}
      {asked && preview.isFetching && !preview.data && <Text size="sm" c="dimmed">Previewing…</Text>}
      {asked && preview.error && <ErrorPanel error={preview.error} title="Preview failed" />}
      {asked && preview.data && !preview.isPlaceholderData && (
        <Stack gap="xs" aria-label={split ? `Launch preview on ${where}` : "Launch preview"}>
          <Text size="sm">
            It would launch <Badge variant="light" tt="none">{plural(preview.data.experiments.length, "experiment")}</Badge>
            {preview.data.snapshot ? <> · the working tree as {preview.data.snapshot}</> : null}
          </Text>
          <Problems problems={problems} />
          <DataTable rows={preview.data.experiments} columns={experimentColumns()} rowKey={(row) => row.name}
            label={split ? `Experiments on ${where}` : "Experiments"} empty="No experiments to preview" />
        </Stack>
      )}
    </Stack>
  );
}

function MissionDetails({ file }: { file: Model<"MissionFileView"> }) {
  const campaigns = useDomain("/api/v1/campaigns", {});
  const campaign = campaignOf(campaigns.data ?? [], file.path);
  const name = typeof file.mission.name === "string" && file.mission.name ? file.mission.name : nameOf(file.path);
  const note = typeof file.mission.note === "string" ? file.mission.note : null;
  const generatedFrom = file.generated_from ?? null;
  const queries = useQueryClient();
  const navigate = useNavigate();
  return (
    <Stack>
      {campaign
        ? <BackLink to="/campaigns/$campaign" params={{ campaign: campaign.name }}>Back to campaign {campaign.name}</BackLink>
        : <BackLink to="/missions">Back to missions</BackLink>}
      <Group gap="sm" align="baseline">
        <Title order={3}>Mission · <Code fz="inherit">{name}</Code></Title>
        {generatedFrom
          ? <GeneratedBadge />
          : (
            <>
              <RenameFile path={file.path} onRenamed={(path) => void navigate({ to: "/missions/$", params: { _splat: path } })} />
              <DeleteButton targets={{ files: [file.path] }} label={fileName(file.path)}
                onDeleted={() => void navigate({ to: "/missions" })} />
              <LocalGraphButton around={fileNodeId(file.path)} name={fileName(file.path)} />
            </>
          )}
      </Group>
      <Text size="sm" c="dimmed">
        <Code>{file.path}</Code>
        {campaign && <> · campaign <AnchorLink to="/campaigns/$campaign" params={{ campaign: campaign.name }} size="sm">{campaign.name}</AnchorLink></>}
      </Text>
      {note && <Text size="sm">{note}</Text>}
      {generatedFrom && (
        <Text size="sm" aria-label="Generated from">
          Generated from the session file <SessionLink path={generatedFrom} /> each time it is launched by itself.
        </Text>
      )}
      <Panel title="Mission summary" tone="primary"
        more={generatedFrom
          ? "The mission file a launch of the session file by itself generates now, with no choices of its own: the project's run defaults. Each launch's own choices (GPUs, time limit, overrides) are on its launch page."
          : "What the mission file says to run, read from the file as it is now."}
        actions={
          <Group gap="xs">
            <VersionTag file={file.path} currentVersion={file.version ?? null} versionOf={generatedFrom ? "session file" : "mission file"} />
            {!generatedFrom && (
              <HistoryButton kind="mission-files" file={file.path} onRestored={() => queries.invalidateQueries()} />
            )}
            {generatedFrom ? (
              <>
                <ButtonLink to="/configs/$" params={{ _splat: generatedFrom }} size="xs" variant="light">Edit session file</ButtonLink>
                <ButtonLink to="/missions/new" search={{ from: generatedFrom, openedFrom: "mission" }} size="xs">Save as a mission file</ButtonLink>
              </>
            ) : (
              <ButtonLink to="/missions/$" params={{ _splat: file.path }} search={{ edit: true }} size="xs">Edit mission</ButtonLink>
            )}
          </Group>
        }>
        <MissionSummary mission={file.mission} />
        <details>
          <summary>{generatedFrom ? "Generated mission YAML" : "Mission YAML"}</summary>
          <Code block>{file.text}</Code>
        </details>
      </Panel>
      <Divider size="md" my="sm" label="Launching it" labelPosition="center" data-tone="highlight" />
      {generatedFrom ? (
        <Panel title="New launch" tone="highlight"
          more="Launch the session file by itself, with the host, GPUs, time limit and code you pick: naavik generates the launch's mission file.">
          <LaunchGenerated session={generatedFrom} />
        </Panel>
      ) : (
        <Panel title="New launch" tone="highlight" more="Launch the mission file as it is committed (or your working tree), on a host you pick.">
          <LaunchIt path={file.path} mission={file.mission} />
        </Panel>
      )}
      <Panel title="Launches" tone="highlight"
        more="All launches of this mission, newest first. Each ran the mission file as it was then: its version (v1, v2, …) says which, and two can be compared.">
        <MissionLaunches file={file.path} currentVersion={file.version ?? null} />
      </Panel>
    </Stack>
  );
}

/** New launch of a generated mission file: its session file launched by itself, asked the session's
 * launch choices (host, GPUs, time limit, code, note) as on the session's page. */
function LaunchGenerated({ session }: { session: string }) {
  const view = useDomain("/api/v1/configs/{path}", { params: { path: { path: session } } }, { refetchOnWindowFocus: false });
  return (
    <Loading query={view}>
      {(data) => (
        <Group gap="sm">
          <LaunchSession edit={{ base_file: data.path, sources: data.sources.map(({ path, sha256 }) => ({ path, sha256 })), overrides: [] }} />
          <Text size="sm" c="dimmed">choose host, GPUs, time limit and code, then preview</Text>
        </Group>
      )}
    </Loading>
  );
}

export function MissionPage({ path }: { path: string }) {
  const file = useDomain("/api/v1/mission-files/{path}", { params: { path: { path } } }, { refetchOnWindowFocus: false });
  return <Loading query={file}>{(data) => <MissionDetails file={data} />}</Loading>;
}
