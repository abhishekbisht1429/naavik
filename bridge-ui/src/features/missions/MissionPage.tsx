/** A mission: its file and every launch of it, as one page. How its launches went (their overview, with the
 * list of them folded under its history), then what the file runs, with Preview launch at its end (the launch's
 * choices, what it would launch and do, in one box); Edit mission opens the builder. Nothing is compiled on
 * opening. */

import { Button, Code, Group, Stack, Text, Title, Tooltip } from "@mantine/core";
import { IconInfoCircle } from "@tabler/icons-react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef } from "react";

import { useDomain } from "../../api/hooks";
import type { Model } from "../../api/models";
import { ActionGlyph } from "../../ui/actionIcons";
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
import { fileNodeId, launchPage } from "../home/pages";
import { LaunchSession } from "../sessions/LaunchSession";
import {
  afterOf, baseFileOf, jobsOf, type Mission, recipesOf,
} from "./draft";
import { plural, resourcesText, totalExperiments } from "./describe";
import { JobTree, SessionLink } from "./JobTree";
import { GeneratedBadge } from "./launchedFiles";
import { missionName } from "./missionName";
import { RenameMission } from "./RenameMission";
import { PreviewLaunch } from "./LaunchDialog";
import { MissionOverview, OverviewGround } from "../comparisons/overview/MissionOverview";
import type { OverviewAt } from "../comparisons/overview/overviewAddress";

/** A heading with what it is about: `note` shown under it, `more` on its ⓘ. Titled as the overview's panels are:
 * the page's parts stand on the overview's ground. */
function Heading({ order, title, note, more, children }: {
  order: 3 | 5; title: string; note?: string; more?: string; children?: React.ReactNode;
}) {
  const Titled = `h${order}` as const;
  return (
    <div>
      <div className="mo-panel-head" style={{ alignItems: "center" }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Titled className="mo-title" style={{ margin: 0 }}>{title}</Titled>
          {more && (
            <Tooltip label={more} multiline w={320}>
              <IconInfoCircle size={14} aria-label={`About ${title}`} className="mo-dim" />
            </Tooltip>
          )}
        </span>
        {children}
      </div>
      {note && <div className="mo-note" style={{ textAlign: "left" }}>{note}</div>}
    </div>
  );
}

/** A part of the page, bordered in its `tone`: its heading, what it is on its ⓘ (`more`), and `actions`
 * beside it; then its content. */
function Panel({ title, more, actions, children }: {
  title: string; more: string; actions?: React.ReactNode; children: React.ReactNode;
}) {
  return (
    <section className="mo-panel" aria-label={title}>
      <Stack gap="sm">
        <Heading order={3} title={title} more={more}>{actions}</Heading>
        {children}
      </Stack>
    </section>
  );
}

/** What the mission file says: its session file, and each job with its resources and the experiments
 * its recipes make (the sessions each runs, what it changes and varies, the launch whose checkpoints it
 * analyses); and the launches it runs after. Read from the file alone, nothing compiled. */
function MissionSummary({ mission, experiments }: {
  mission: Mission;
  /** How many experiments each recipe makes, by job (the bridge's count). */
  experiments: Model<"MissionFileView">["recipe_experiments"];
}) {
  const base = baseFileOf(mission);
  const after = afterOf(mission);
  const jobs = jobsOf(mission);
  const total = totalExperiments(jobs.flatMap(([name]) => experiments[name] ?? []));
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
          const count = totalExperiments(experiments[name] ?? []);
          return (
            <section key={name} className="mo-subpanel" aria-label={`Job ${name}`}>
              <Stack gap={6}>
                <Group gap="xs" align="baseline">
                  <h6 className="mo-mono" style={{ margin: 0, fontSize: 13 }}>{name}</h6>
                  <Text size="xs" c="dimmed">
                    {resources ? `each experiment: ${resources}` : "no resources set for its experiments yet"}
                  </Text>
                  <Text size="xs" c="dimmed" aria-label={`Experiments of ${name}`}>
                    · {plural(recipes.length, "recipe")} · {count === null
                      ? "how many experiments depends on the checkpoints analysed" : plural(count, "experiment")}
                  </Text>
                </Group>
                <JobTree name={name} job={job} experiments={experiments[name] ?? []} />
              </Stack>
            </section>
          );
        })}
      </Stack>
      {after.length > 0 && (
        <Text size="sm">
          A launch of it starts only once these launches succeeded:{" "}
          {after.map((id, index) => (
            <span key={id}>{index ? ", " : ""}<AnchorLink {...launchPage(id)} ff="monospace" size="sm">{id}</AnchorLink></span>
          ))}
        </Text>
      )}
    </Stack>
  );
}

/** The parts of a mission's page an address can name (`?tab=`, from when they were tabs): its launches' list
 * unfolded ("launches"), its file's summary in view ("file"); "overview": the page as it opens. */
export type MissionTab = "overview" | "launches" | "file";

const LAUNCHES_ARE = "All launches of this mission, newest first. Each ran the mission file as it was then: its version (v1, v2, …) says which, and two can be compared.";

function MissionDetails({ file, tab, at, onAt }: {
  file: Model<"MissionFileView">; tab?: MissionTab; at?: OverviewAt; onAt?: (at: OverviewAt) => void;
}) {
  // Its overview once it has a launch (or an address names a part of it); never launched, its launches say so.
  const launched = useDomain("/api/v1/missions", { params: { query: { launched_file: file.path, limit: 1 } } }, { refetchOnWindowFocus: false });
  const overviewed = tab !== undefined || (launched.data?.items.length ?? 0) > 0;
  const settled = overviewed || !launched.isPending;
  const campaigns = useDomain("/api/v1/campaigns", {});
  const campaign = campaignOf(campaigns.data ?? [], file.path);
  const name = missionName(file.path, typeof file.mission.name === "string" ? file.mission.name : null);
  const note = typeof file.mission.note === "string" ? file.mission.note : null;
  const generatedFrom = file.generated_from ?? null;
  const queries = useQueryClient();
  const navigate = useNavigate();
  // Its summary, the page's last part: where New launch and the ring's middle lead, and an address that names the file.
  const summary = useRef<HTMLDivElement>(null);
  const toSummary = useCallback(() => summary.current?.scrollIntoView({ behavior: "smooth", block: "start" }), []);
  useEffect(() => {
    if (tab === "file" && settled) toSummary();
  }, [tab, settled, toSummary]);
  const launches = (onHoverLaunch?: (launch: string | null) => void) => (
    <MissionLaunches file={file.path} currentVersion={file.version ?? null} onHoverLaunch={onHoverLaunch} />
  );
  return (
    <Stack>
      {campaign
        ? <BackLink to="/campaigns/$campaign" params={{ campaign: campaign.name }} parentNamed>Back to campaign {campaign.name}</BackLink>
        : <BackLink to="/missions" parentNamed>Back to missions</BackLink>}
      <Group gap="sm" align="baseline" justify="space-between">
        <Group gap="sm" align="baseline">
          <Title order={3}>Mission · <Code fz="inherit">{name}</Code></Title>
          {generatedFrom
            ? <GeneratedBadge />
            : (
              <>
                <RenameMission path={file.path} name={name} onRenamed={(path) => void navigate({ to: "/missions/$", params: { _splat: path }, replace: true })} />
                <DeleteButton targets={{ files: [file.path] }} label={fileName(file.path)}
                  onDeleted={() => void navigate({ to: "/missions", replace: true })} />
                <LocalGraphButton around={fileNodeId(file.path)} name={name} />
              </>
            )}
        </Group>
        <Tooltip label="To what the mission file runs, and launching it">
          <Button size="xs" leftSection={<ActionGlyph action="launch" />} onClick={toSummary}>New launch</Button>
        </Tooltip>
      </Group>
      {/* Each pencil beside what it renames: the mission's name above, its file here. */}
      <Group gap={6} align="center" c="dimmed" fz="sm">
        <Code>{file.path}</Code>
        {!generatedFrom && (
          <RenameFile path={file.path} label="Rename the file" onRenamed={(path) => void navigate({ to: "/missions/$", params: { _splat: path }, replace: true })} />
        )}
        {campaign && <> · campaign <AnchorLink to="/campaigns/$campaign" params={{ campaign: campaign.name }} size="sm">{campaign.name}</AnchorLink></>}
      </Group>
      {note && <Text size="sm">{note}</Text>}
      {generatedFrom && (
        <Text size="sm" aria-label="Generated from">
          Generated from the session file <SessionLink path={generatedFrom} /> each time it is launched by itself.
        </Text>
      )}
      {/* One ground for the whole page: the overview's panels (or, never launched, its launches), then its summary. */}
      <OverviewGround>
      {!settled ? null : overviewed ? (
        <MissionOverview file={file.path} name={name} at={at} onAt={onAt}
          launches={launches} launchesOpen={tab === "launches"} onGround />
      ) : (
        <Panel title="Launches" more={LAUNCHES_ARE}><div className="mo-list">{launches()}</div></Panel>
      )}
      <div ref={summary} style={{ scrollMarginTop: 12 }}>
        <Panel title="Mission summary"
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
                <ButtonLink to="/missions/$" params={{ _splat: file.path }} search={{ edit: true }} size="xs" variant="default">Edit mission</ButtonLink>
              )}
            </Group>
          }>
          <MissionSummary mission={file.mission} experiments={file.recipe_experiments} />
          <details>
            <summary>{generatedFrom ? "Generated mission YAML" : "Mission YAML"}</summary>
            <Code block>{file.text}</Code>
          </details>
          {/* Launching it: a box of its own, with the host and code picked there, what it would launch and do. */}
          <Group justify="flex-end" role="group" aria-label="Launching it">
            {generatedFrom
              ? <LaunchGenerated session={generatedFrom} />
              : <PreviewLaunch path={file.path} mission={file.mission} onLaunched={() => void queries.invalidateQueries()} />}
          </Group>
        </Panel>
      </div>
      </OverviewGround>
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

export function MissionPage({ path, tab, at, onAt }: {
  path: string; tab?: MissionTab;
  /** Where its overview opens, and what it says of where it is now (written back to the address). */
  at?: OverviewAt; onAt?: (at: OverviewAt) => void;
}) {
  const file = useDomain("/api/v1/mission-files/{path}", { params: { path: { path } } }, { refetchOnWindowFocus: false });
  return <Loading query={file}>{(data) => <MissionDetails file={data} tab={tab} at={at} onAt={onAt} />}</Loading>;
}
