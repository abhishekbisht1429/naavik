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
  return (
    <Stack gap="sm">
      {base && <Text size="sm">from the session file <SessionLink path={base} /></Text>}
      {jobs.length === 0 && <Text size="sm" c="dimmed">no jobs</Text>}
      {jobs.map(([name, job]) => (
        <Paper key={name} withBorder p="sm" aria-label={`Job ${name}`}>
          <Text size="sm" fw={600}>{name}</Text>
          <List size="sm" spacing={4}>
            {recipesOf(job).map((recipe, index) => {
              const sessions = recipeSessionsOf(recipe);
              const varies = rowsOf(recipe, "vary").map((row) => {
                const address = addressOfRow(row);
                return `${address ? addressLabel(address) : "?"} in ${valuesText(row.values)}`;
              });
              const overrides = rowsOf(recipe, "overrides").length;
              const source = recipe.from_mission;
              const analyses = source && typeof source === "object" && "id" in source ? String((source as { id: unknown }).id) : null;
              return (
                <List.Item key={index}>
                  <Text size="sm" span fw={500}>{String(recipe.name ?? `recipe ${index + 1}`)}</Text>
                  {": "}
                  {sessions.length ? sessions.map((path, at) => <span key={path}>{at ? ", " : ""}<SessionLink path={path} /></span>)
                    : <Text size="sm" span c="dimmed">the base session</Text>}
                  {overrides > 0 && <Text size="sm" span c="dimmed"> · {overrides} override{overrides === 1 ? "" : "s"}</Text>}
                  {varies.length > 0 && <Text size="sm" span> · varies {varies.join("; ")}</Text>}
                  {analyses && (
                    <Text size="sm" span> · analyses the checkpoints of{" "}
                      <AnchorLink to="/launches/$launch" params={{ launch: analyses }} ff="monospace" size="sm">{analyses}</AnchorLink>
                    </Text>
                  )}
                </List.Item>
              );
            })}
          </List>
        </Paper>
      ))}
      {after.length > 0 && (
        <Text size="sm">
          runs after{" "}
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
