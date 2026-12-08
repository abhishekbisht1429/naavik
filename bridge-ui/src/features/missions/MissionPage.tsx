/** A mission: its file and every launch of it. What the file runs, launching it (previewed on request),
 * its launches with the version of the file each ran, and the file itself; Edit mission opens the
 * builder. Nothing is compiled on opening. */

import { Badge, Button, Code, Group, List, Paper, Stack, Text, Title } from "@mantine/core";
import { useState } from "react";

import { useDomain, useDomainPost } from "../../api/hooks";
import type { Model } from "../../api/models";
import { DataTable } from "../../ui/DataTable";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { AnchorLink, ButtonLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { campaignOf } from "../campaigns/campaigns";
import { MissionLaunches } from "../launches/MissionLaunches";
import { OperationAction } from "../operations/OperationAction";
import {
  addressLabel, addressOfRow, afterOf, baseFileOf, jobsOf, type Mission, recipeSessionsOf, recipesOf, rowsOf, valuesText,
} from "./draft";
import { experimentCount, plural, resourcesText, totalExperiments } from "./describe";
import { LaunchChoices, useLaunchChoices } from "./LaunchChoices";
import { experimentColumns, Problems } from "./MissionFilesPage";

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.ya?ml$/, "");
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Stack component="section" gap="xs" aria-label={title}>
      <Title order={4}>{title}</Title>
      {children}
    </Stack>
  );
}

function SessionLink({ path }: { path: string }) {
  return <AnchorLink to="/configs/$" params={{ _splat: path }} ff="monospace" size="sm">{path}</AnchorLink>;
}

/** Each job and its recipes, as the file says them: the sessions each runs, what it changes and varies,
 * the launch whose checkpoints it analyses; and the launches it runs after. */
function WhatItRuns({ mission }: { mission: Mission }) {
  const base = baseFileOf(mission);
  const after = afterOf(mission);
  const jobs = jobsOf(mission);
  const total = totalExperiments(jobs.map(([, job]) => job));
  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">
        Each launch makes experiments: a job is experiments that share their resources and run as one
        scheduler job, and each of its recipes says which experiments to make.
      </Text>
      {base && <Text size="sm">Its experiments start from the session file <SessionLink path={base} />.</Text>}
      {jobs.length === 0 ? <Text size="sm" c="dimmed">It has no jobs yet, so a launch makes nothing.</Text> : (
        <Text size="sm" aria-label="Experiments in all">
          {total === null ? `It makes experiments in ${plural(jobs.length, "job")}: how many depends on the checkpoints analysed.`
            : `It makes ${plural(total, "experiment")} in ${plural(jobs.length, "job")}.`}
        </Text>
      )}
      {jobs.map(([name, job]) => {
        const resources = resourcesText(job);
        return (
          <Paper key={name} withBorder p="sm" aria-label={`Job ${name}`}>
            <Text size="sm"><Text span size="sm" c="dimmed">Job </Text><Text span size="sm" fw={600}>{name}</Text></Text>
            <Text size="sm" c="dimmed">
              {resources ? `Each of its experiments gets ${resources}.` : "It gives its experiments no resources yet."}
            </Text>
            <List size="sm" spacing={4} mt={4}>
              {recipesOf(job).map((recipe, index) => {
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
                  <List.Item key={index} aria-label={`Recipe ${String(recipe.name ?? index + 1)}`}>
                    <Text size="sm" span c="dimmed">Recipe </Text>
                    <Text size="sm" span fw={500}>{String(recipe.name ?? `${index + 1}`)}</Text>
                    <Text size="sm" span c="dimmed">
                      {" "}({count === null ? "one experiment per checkpoint analysed" : plural(count, "experiment")}):
                    </Text>{" "}
                    {sessions.length ? <>the session file{sessions.length === 1 ? "" : "s"}{" "}
                      {sessions.map((path, at) => <span key={path}>{at ? ", " : ""}<SessionLink path={path} /></span>)}</>
                      : <Text size="sm" span>the session file above</Text>}
                    <Text size="sm" span>
                      {overrides > 0 ? `, with ${plural(overrides, "setting")} changed` : overrides === 0 && varies.length === 0 && !analyses ? ", unchanged" : ""}
                      {varies.length > 0 && `, varying ${varies.join("; ")}`}
                    </Text>
                    {analyses && (
                      <Text size="sm" span>, analysing the checkpoints of the launch{" "}
                        <AnchorLink to="/launches/$launch" params={{ launch: analyses }} ff="monospace" size="sm">{analyses}</AnchorLink>
                      </Text>
                    )}
                  </List.Item>
                );
              })}
            </List>
          </Paper>
        );
      })}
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

/** Launching the saved file: the host and code chosen, previewed when asked, launched once the preview
 * has no problem. */
function LaunchIt({ path, mission }: { path: string; mission: Mission }) {
  const choices = useLaunchChoices({ file: path, path, canRemember: true });
  const { host, codeFrom } = choices;
  const draft = { path, mission, host, ...(codeFrom ? { code_from: codeFrom } : {}) };
  const [asked, setAsked] = useState<typeof draft | null>(null);
  const preview = useDomainPost("/api/v1/mission-files/preview", asked);
  // A preview is of the choices it was asked with; changing them asks again.
  const current = asked !== null && JSON.stringify(asked) === JSON.stringify(draft);
  const problems = current ? preview.data?.problems ?? [] : [];
  const ready = current && preview.isSuccess && !preview.isPlaceholderData && problems.length === 0;
  return (
    <Stack gap="xs">
      <LaunchChoices choices={choices} runs={current ? preview.data?.code_from : null} />
      <Group gap="xs">
        <Button size="xs" variant="light" onClick={() => setAsked(draft)} loading={current && preview.isFetching}>
          Preview launch
        </Button>
        <OperationAction kind="launch" label="Launch" variant="filled" size="xs"
          request={{ mission_file: path, host, ...(codeFrom ? { code_from: codeFrom } : {}) }}
          disabled={!ready} disabledReason={current ? "Its preview has problems" : "Preview it first"} />
      </Group>
      {current && preview.error && <ErrorPanel error={preview.error} title="It cannot be previewed" />}
      {current && preview.data && !preview.isPlaceholderData && (
        <Stack gap="xs" aria-label="Launch preview">
          <Text size="sm">
            It would launch <Badge variant="light" tt="none">{preview.data.experiments.length} experiments</Badge>
            {preview.data.snapshot ? <> · the working tree as {preview.data.snapshot}</> : null}
          </Text>
          <Problems problems={problems} />
          <DataTable rows={preview.data.experiments} columns={experimentColumns()} rowKey={(row) => row.name}
            label="Experiments" empty="No experiments to preview" />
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
  return (
    <Stack>
      <Group justify="space-between" align="baseline">
        <Title order={3}>Mission · <Code fz="inherit">{name}</Code></Title>
        <AnchorLink to="/missions" size="sm">All missions</AnchorLink>
      </Group>
      <Text size="sm" c="dimmed">
        <Code>{file.path}</Code>
        {campaign && <> · campaign <AnchorLink to="/campaigns/$campaign" params={{ campaign: campaign.name }} size="sm">{campaign.name}</AnchorLink></>}
      </Text>
      {note && <Text size="sm">{note}</Text>}
      <Group gap="xs">
        <ButtonLink to="/missions/$" params={{ _splat: file.path }} search={{ edit: true }} size="xs">Edit mission</ButtonLink>
      </Group>
      <Section title="What it runs"><WhatItRuns mission={file.mission} /></Section>
      <Section title="Launch it"><LaunchIt path={file.path} mission={file.mission} /></Section>
      <Section title="Launches"><MissionLaunches file={file.path} currentVersion={file.version ?? null} /></Section>
      <details>
        <summary>Mission YAML</summary>
        <Code block>{file.text}</Code>
      </details>
    </Stack>
  );
}

export function MissionPage({ path }: { path: string }) {
  const file = useDomain("/api/v1/mission-files/{path}", { params: { path: { path } } }, { refetchOnWindowFocus: false });
  return <Loading query={file}>{(data) => <MissionDetails file={data} />}</Loading>;
}
