/** The control room's pages, by address. A route reads its address
 * (params, search) and hands it to its page, which knows nothing of the
 * router beyond its links. */

import { createRootRoute, createRoute, createRouter, Outlet, redirect } from "@tanstack/react-router";
import { useContext } from "react";

import { CampaignPage } from "../features/campaigns/CampaignPage";
import { CampaignsPage } from "../features/campaigns/CampaignsPage";
import { ComparisonsPage } from "../features/comparisons/ComparisonsPage";
import { ComponentsPage } from "../features/components/ComponentsPage";
import { comparisonSearch } from "../features/comparisons/search";
import { ConfigsPage, EditorPage } from "../features/configs/EditorPage";
import { ExperimentPage } from "../features/experiments/ExperimentPage";
import { HostPage, HostsPage } from "../features/hosts/HostsPage";
import { MissionFilePage, MissionFilesPage, NewMissionFilePage } from "../features/missionFiles/MissionFilesPage";
import { annotationFilters, AnnotationsPage } from "../features/annotations/AnnotationsPage";
import { type Picks, picksOrNull } from "../features/missionFiles/draft";
import { missionFilters } from "../features/missions/filters";
import { MissionPage } from "../features/missions/MissionPage";
import { MissionsPage } from "../features/missions/MissionsPage";
import { OperationPage, OperationsPage } from "../features/operations/OperationsPage";
import { RunDiffPage } from "../features/runs/RunDiffPage";
import { RunPage } from "../features/runs/RunPage";
import { RunsPage } from "../features/runs/RunsPage";
import { SessionPage } from "../features/sessions/SessionPage";
import { InPageTab } from "./PageTabs";
import { NotFound, Shell } from "./Shell";

/** The control room's frame; in a page tab, the page alone. */
function Root() {
  return useContext(InPageTab) ? <Outlet /> : <Shell />;
}

const root = createRootRoute({ component: Root, notFoundComponent: NotFound, staticData: { title: () => "No such page" } });

// The entry page: the repository's campaigns.
const home = createRoute({
  getParentRoute: () => root,
  path: "/", staticData: { title: () => "Campaigns" },
  beforeLoad: () => {
    throw redirect({ to: "/campaigns" });
  },
});

const campaigns = createRoute({
  getParentRoute: () => root,
  path: "/campaigns", staticData: { title: () => "Campaigns" },
  component: CampaignsPage,
});

const campaign = createRoute({
  getParentRoute: () => root,
  path: "/campaigns/$campaign", staticData: { title: ({ params }) => `Campaign · ${params.campaign}` },
  component: function Campaign() {
    const { campaign: name } = campaign.useParams();
    return <CampaignPage key={name} name={name} />;
  },
});

const missions = createRoute({
  getParentRoute: () => root,
  path: "/missions", staticData: { title: () => "Missions" },
  validateSearch: missionFilters,
  component: function Missions() {
    const navigate = missions.useNavigate();
    return <MissionsPage filters={missions.useSearch()} onFilters={(search) => navigate({ search })} />;
  },
});

const annotated = createRoute({
  getParentRoute: () => root,
  path: "/annotations", staticData: { title: () => "Starred & tagged" },
  validateSearch: annotationFilters,
  component: function Annotated() {
    const navigate = annotated.useNavigate();
    return <AnnotationsPage filters={annotated.useSearch()} onFilters={(search) => navigate({ search })} />;
  },
});

const mission = createRoute({
  getParentRoute: () => root,
  path: "/missions/$mission", staticData: { title: ({ params }) => `Mission · ${params.mission}` },
  component: function Mission() {
    return <MissionPage mission={mission.useParams().mission} />;
  },
});

const experiment = createRoute({
  getParentRoute: () => root,
  path: "/missions/$mission/experiments/$", staticData: { title: ({ params }) => `Experiment · ${params._splat}` },
  component: function Experiment() {
    const params = experiment.useParams();
    return <ExperimentPage key={`${params.mission}/${params._splat}`} mission={params.mission} experiment={params._splat ?? ""} />;
  },
});

const components = createRoute({
  getParentRoute: () => root, path: "/components", staticData: { title: () => "Components" }, component: ComponentsPage,
});

const runs = createRoute({ getParentRoute: () => root, path: "/runs", staticData: { title: () => "Run records" }, component: RunsPage });

const run = createRoute({
  getParentRoute: () => root,
  path: "/runs/$run", staticData: { title: ({ params }) => `Run record · ${params.run}` },
  component: function Run() {
    return <RunPage run={run.useParams().run} />;
  },
});

const diff = createRoute({
  getParentRoute: () => root,
  path: "/runs/$left/diff/$right", staticData: { title: ({ params }) => `Diff · ${params.left} ↔ ${params.right}` },
  validateSearch: (search: Record<string, unknown>): { all_keys?: true } =>
    search.all_keys === true || search.all_keys === "1" || search.all_keys === "true" ? { all_keys: true } : {},
  component: function Diff() {
    const { left, right } = diff.useParams();
    const navigate = diff.useNavigate();
    return (
      <RunDiffPage
        left={left}
        right={right}
        allKeys={!!diff.useSearch().all_keys}
        onAllKeys={(allKeys) => navigate({ search: allKeys ? { all_keys: true } : {} })}
      />
    );
  },
});

const compare = createRoute({
  getParentRoute: () => root,
  path: "/comparisons", staticData: { title: () => "Comparisons" },
  validateSearch: comparisonSearch,
  component: function Compare() {
    const navigate = compare.useNavigate();
    return <ComparisonsPage search={compare.useSearch()} onSearch={(search) => navigate({ search })} />;
  },
});

const hosts = createRoute({ getParentRoute: () => root, path: "/hosts", staticData: { title: () => "Hosts" }, component: HostsPage });

const host = createRoute({
  getParentRoute: () => root,
  path: "/hosts/$host", staticData: { title: ({ params }) => `Host · ${params.host}` },
  component: function Host() {
    const { host: name } = host.useParams();
    return <HostPage key={name} host={name} />;
  },
});

const operations = createRoute({ getParentRoute: () => root, path: "/operations", staticData: { title: () => "Operations" }, component: OperationsPage });

const operation = createRoute({
  getParentRoute: () => root,
  path: "/operations/$operation", staticData: { title: ({ params }) => `Operation · ${params.operation}` },
  component: function Operation() {
    const { operation: id } = operation.useParams();
    return <OperationPage key={id} operation={id} />;
  },
});

// A splat may be empty: the list is the index of /configs, so that
// `/configs` is the list and not the editor of no file.
const configs = createRoute({ getParentRoute: () => root, path: "/configs", staticData: { title: () => "Session files" } });

const configList = createRoute({ getParentRoute: () => configs, path: "/", staticData: { title: () => "Session files" }, component: ConfigsPage });

const config = createRoute({
  getParentRoute: () => configs,
  path: "$", staticData: { title: ({ params }) => `Config · ${params._splat}` },
  component: function Config() {
    const file = config.useParams()._splat ?? "";
    return <EditorPage key={file} file={file} />;
  },
});

// A session, opened as its canvas (/configs/$ edits it as fields).
const session = createRoute({
  getParentRoute: () => root,
  path: "/sessions/$", staticData: { title: ({ params }) => `Session · ${params._splat}` },
  component: function Session() {
    const file = session.useParams()._splat ?? "";
    return <SessionPage key={file} file={file} />;
  },
});

// As /configs: the list is the index, so a splat is always a file.
const missionFiles = createRoute({ getParentRoute: () => root, path: "/mission-files", staticData: { title: () => "Mission files" } });

const missionFileList = createRoute({ getParentRoute: () => missionFiles, path: "/", staticData: { title: () => "Mission files" }, component: MissionFilesPage });

const newMissionFile = createRoute({
  getParentRoute: () => missionFiles,
  path: "new", staticData: { title: () => "New mission" },
  // `analyse` and `picks` (experiment -> iterations): a new analysis
  // mission over another mission's checkpoints, previewed first for `host`
  // (the one it was launched with). Picks of any other shape are kept as
  // null, for the page to say so.
  validateSearch: (search: Record<string, unknown>): { from: string; analyse?: string; picks?: Picks | null; host?: string } => ({
    from: typeof search.from === "string" ? search.from : "",
    ...(typeof search.analyse === "string" ? { analyse: search.analyse, picks: picksOrNull(search.picks) } : {}),
    ...(typeof search.host === "string" ? { host: search.host } : {}),
  }),
  component: function NewMissionFile() {
    const search = newMissionFile.useSearch();
    return <NewMissionFilePage key={JSON.stringify(search)} {...search} />;
  },
});

const missionFile = createRoute({
  getParentRoute: () => missionFiles,
  path: "$", staticData: { title: ({ params }) => `Mission file · ${params._splat}` },
  component: function MissionFile() {
    const path = missionFile.useParams()._splat ?? "";
    return <MissionFilePage key={path} path={path} />;
  },
});

export const routeTree = root.addChildren([
  home,
  campaigns,
  campaign,
  components,
  missions,
  annotated,
  mission,
  experiment,
  runs,
  run,
  diff,
  compare,
  hosts,
  host,
  operations,
  operation,
  configs.addChildren([configList, config]),
  session,
  missionFiles.addChildren([missionFileList, newMissionFile, missionFile]),
]);

export const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
