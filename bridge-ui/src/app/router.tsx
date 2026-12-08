/** The control room's pages, by address. A route reads its address
 * (params, search) and hands it to its page, which knows nothing of the
 * router beyond its links. */

import { createRootRoute, createRoute, createRouter, lazyRouteComponent, Outlet, redirect } from "@tanstack/react-router";
import { Text } from "@mantine/core";
import { lazy, Suspense, useContext } from "react";

import { CampaignPage } from "../features/campaigns/CampaignPage";
import { CampaignsPage } from "../features/campaigns/CampaignsPage";
import { ComparisonsPage } from "../features/comparisons/ComparisonsPage";
import type { ExperimentRef } from "../features/sessionData/compare";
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
import { MissionRunDiffPage, RunDiffPage } from "../features/runs/RunDiffPage";
import { MissionRunPage, RunPage } from "../features/runs/RunPage";
import { HostSettingsPage } from "../features/settings/SettingsForm";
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
  path: "/", staticData: { title: () => "Campaigns", kind: "campaigns" },
  beforeLoad: () => {
    throw redirect({ to: "/campaigns" });
  },
});

const campaigns = createRoute({
  getParentRoute: () => root,
  path: "/campaigns", staticData: { title: () => "Campaigns", kind: "campaigns" },
  component: CampaignsPage,
});

const campaign = createRoute({
  getParentRoute: () => root,
  path: "/campaigns/$campaign", staticData: { title: ({ params }) => `Campaign · ${params.campaign}`, kind: "campaign" },
  component: function Campaign() {
    const { campaign: name } = campaign.useParams();
    return <CampaignPage key={name} name={name} />;
  },
});

const missions = createRoute({
  getParentRoute: () => root,
  path: "/missions", staticData: { title: () => "Missions", kind: "missions" },
  validateSearch: missionFilters,
  component: function Missions() {
    const navigate = missions.useNavigate();
    return <MissionsPage filters={missions.useSearch()} onFilters={(search) => navigate({ search })} />;
  },
});

const annotated = createRoute({
  getParentRoute: () => root,
  path: "/annotations", staticData: { title: () => "Starred & tagged", kind: "annotations" },
  validateSearch: annotationFilters,
  component: function Annotated() {
    const navigate = annotated.useNavigate();
    return <AnnotationsPage filters={annotated.useSearch()} onFilters={(search) => navigate({ search })} />;
  },
});

const mission = createRoute({
  getParentRoute: () => root,
  path: "/missions/$mission", staticData: { title: ({ params }) => `Mission · ${params.mission}`, kind: "mission" },
  validateSearch: (search: Record<string, unknown>): { setup?: string; analyseExperiment?: string } => ({
    setup: typeof search.setup === "string" && search.setup ? search.setup : undefined,
    analyseExperiment: typeof search.analyseExperiment === "string" && search.analyseExperiment ? search.analyseExperiment : undefined,
  }),
  component: function Mission() {
    const { mission: name } = mission.useParams();
    const { setup, analyseExperiment } = mission.useSearch();
    return <MissionPage key={name} mission={name} openSetup={setup} analyseExperiment={analyseExperiment} />;
  },
});

const experiment = createRoute({
  getParentRoute: () => root,
  path: "/missions/$mission/experiments/$", staticData: { title: ({ params }) => `Experiment · ${params._splat}`, kind: "experiment" },
  component: function Experiment() {
    const params = experiment.useParams();
    return <ExperimentPage key={`${params.mission}/${params._splat}`} mission={params.mission} experiment={params._splat ?? ""} />;
  },
});

const components = createRoute({
  getParentRoute: () => root, path: "/components", staticData: { title: () => "Components", kind: "components" }, component: ComponentsPage,
});

const ComponentCanvasPage = lazyRouteComponent(
  () => import("../features/components/ComponentCanvasPage"), "ComponentCanvasPage",
);

const componentCanvas = createRoute({
  getParentRoute: () => root, path: "/components/$instance/$",
  staticData: { title: ({ params }) => `Component · ${params.instance}`, kind: "components" },
  validateSearch: (search: Record<string, unknown>): { componentsPackage?: string; sessionType?: "analysis" } => ({
    componentsPackage: typeof search.componentsPackage === "string" ? search.componentsPackage : undefined,
    sessionType: search.sessionType === "analysis" ? "analysis" as const : undefined,
  }),
  component: function ComponentCanvas() {
    const { instance, _splat: file = "" } = componentCanvas.useParams();
    const { componentsPackage, sessionType } = componentCanvas.useSearch();
    return <ComponentCanvasPage key={`${file}:${instance}`} file={file} instance={instance}
      componentsPackage={componentsPackage} sessionType={sessionType} />;
  },
});

const SharedFileCanvasPage = lazyRouteComponent(
  () => import("../features/components/ComponentCanvasPage"), "SharedFileCanvasPage",
);

function canvasFocus(search: Record<string, unknown>): { focus?: string } {
  return { focus: typeof search.focus === "string" ? search.focus : undefined };
}

const sharedFileCanvas = createRoute({
  getParentRoute: () => root, path: "/component-files/$",
  staticData: { title: ({ params }) => `Components · ${params._splat}`, kind: "components" },
  validateSearch: canvasFocus,
  component: function SharedFileCanvas() {
    const file = sharedFileCanvas.useParams()._splat ?? "";
    return <SharedFileCanvasPage key={file} file={file} focus={sharedFileCanvas.useSearch().focus} />;
  },
});

const run = createRoute({
  getParentRoute: () => root,
  path: "/runs/$run", staticData: { title: ({ params }) => `Run record · ${params.run}`, kind: "run" },
  component: function Run() {
    return <RunPage run={run.useParams().run} />;
  },
});

const missionRun = createRoute({
  getParentRoute: () => root,
  path: "/missions/$mission/runs/$run", staticData: { title: ({ params }) => `Run record · ${params.run}`, kind: "run" },
  component: function MissionRun() {
    const { mission: of, run: shown } = missionRun.useParams();
    return <MissionRunPage mission={of} run={shown} />;
  },
});

const diffSearch = (search: Record<string, unknown>): { all_keys?: true } =>
  search.all_keys === true || search.all_keys === "1" || search.all_keys === "true" ? { all_keys: true } : {};

const missionDiff = createRoute({
  getParentRoute: () => root,
  path: "/missions/$mission/runs/$left/diff/$right",
  staticData: { title: ({ params }) => `Diff · ${params.left} ↔ ${params.right}`, kind: "run-diff" },
  validateSearch: diffSearch,
  component: function MissionDiff() {
    const params = missionDiff.useParams();
    const navigate = missionDiff.useNavigate();
    return (
      <MissionRunDiffPage
        {...params}
        allKeys={!!missionDiff.useSearch().all_keys}
        onAllKeys={(allKeys) => navigate({ search: allKeys ? { all_keys: true } : {} })}
      />
    );
  },
});

const diff = createRoute({
  getParentRoute: () => root,
  path: "/runs/$left/diff/$right", staticData: { title: ({ params }) => `Diff · ${params.left} ↔ ${params.right}`, kind: "run-diff" },
  validateSearch: diffSearch,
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
  path: "/comparisons", staticData: { title: () => "Comparisons", kind: "comparisons" },
  validateSearch: comparisonSearch,
  component: function Compare() {
    const navigate = compare.useNavigate();
    return <ComparisonsPage search={compare.useSearch()} onSearch={(search) => navigate({ search })} />;
  },
});

// Loaded (with ECharts) when first shown.
const DataComparisonPage = lazy(() => import("../features/sessionData/DataComparisonPage"));

/** An experiment named in a search parameter (`{mission, experiment}`); null when it is not one. */
function experimentRef(value: unknown): ExperimentRef | null {
  const given = value as Partial<ExperimentRef> | null;
  return typeof given?.mission === "string" && typeof given.experiment === "string"
    ? { mission: given.mission, experiment: given.experiment } : null;
}

const dataComparison = createRoute({
  getParentRoute: () => root,
  path: "/data-comparison", staticData: { title: () => "Recorded data compared", kind: "data-comparison" },
  validateSearch: (search: Record<string, unknown>): { a: ExperimentRef | null; b: ExperimentRef | null } => ({
    a: experimentRef(search.a), b: experimentRef(search.b),
  }),
  component: function DataComparison() {
    const { a, b } = dataComparison.useSearch();
    return (
      <Suspense fallback={<Text size="sm" c="dimmed">loading the charts…</Text>}>
        <DataComparisonPage a={a} b={b} />
      </Suspense>
    );
  },
});

const hosts = createRoute({ getParentRoute: () => root, path: "/hosts", staticData: { title: () => "Hosts", kind: "hosts" }, component: HostsPage });

const host = createRoute({
  getParentRoute: () => root,
  path: "/hosts/$host", staticData: { title: ({ params }) => `Host · ${params.host}`, kind: "host" },
  component: function Host() {
    const { host: name } = host.useParams();
    return <HostPage key={name} host={name} />;
  },
});

const hostSettings = createRoute({
  getParentRoute: () => root,
  path: "/hosts/$host/settings", staticData: { title: ({ params }) => `Settings · ${params.host}`, kind: "host-settings" },
  component: function HostSettings() {
    const { host: name } = hostSettings.useParams();
    return <HostSettingsPage key={name} host={name} />;
  },
});

const operations = createRoute({ getParentRoute: () => root, path: "/operations", staticData: { title: () => "Action history", kind: "operations" }, component: OperationsPage });

const operation = createRoute({
  getParentRoute: () => root,
  path: "/operations/$operation", staticData: { title: ({ params }) => `Operation · ${params.operation}`, kind: "operation" },
  component: function Operation() {
    const { operation: id } = operation.useParams();
    return <OperationPage key={id} operation={id} />;
  },
});

// A splat may be empty: the list is the index of /configs, so that
// `/configs` is the list and not the editor of no file.
const configs = createRoute({ getParentRoute: () => root, path: "/configs", staticData: { title: () => "Session files", kind: "session-files" } });

const configList = createRoute({ getParentRoute: () => configs, path: "/", staticData: { title: () => "Session files", kind: "session-files" }, component: ConfigsPage });

const config = createRoute({
  getParentRoute: () => configs,
  path: "$", staticData: { title: ({ params }) => `Config · ${params._splat}`, kind: "session" },
  component: function Config() {
    const file = config.useParams()._splat ?? "";
    return <EditorPage key={file} file={file} />;
  },
});

// A session, opened as its canvas (/configs/$ edits it as fields).
const session = createRoute({
  getParentRoute: () => root,
  validateSearch: canvasFocus,
  path: "/sessions/$", staticData: { title: ({ params }) => `Session · ${params._splat}`, kind: "session" },
  component: function Session() {
    const file = session.useParams()._splat ?? "";
    return <SessionPage key={file} file={file} focus={session.useSearch().focus} />;
  },
});

// As /configs: the list is the index, so a splat is always a file.
const missionFiles = createRoute({ getParentRoute: () => root, path: "/mission-files", staticData: { title: () => "Mission configs", kind: "mission-files" } });

const missionFileList = createRoute({ getParentRoute: () => missionFiles, path: "/", staticData: { title: () => "Mission configs", kind: "mission-files" }, component: MissionFilesPage });

const newMissionFile = createRoute({
  getParentRoute: () => missionFiles,
  path: "new", staticData: { title: () => "New mission config", kind: "new-mission" },
  // `analyse` and `picks` (experiment -> iterations): a new analysis
  // mission over another mission's checkpoints, previewed first for `host`
  // (the one it was launched with). Picks of any other shape are kept as
  // null, for the page to say so. `analyse` with `afterIt`: an analysis of
  // that mission when it ends (run after it), no checkpoint picked.
  validateSearch: (search: Record<string, unknown>): {
    from: string; analyse?: string; picks?: Picks | null; afterIt?: boolean; host?: string;
  } => ({
    from: typeof search.from === "string" ? search.from : "",
    ...(typeof search.analyse === "string"
      ? search.afterIt === true ? { analyse: search.analyse, afterIt: true } : { analyse: search.analyse, picks: picksOrNull(search.picks) }
      : {}),
    ...(typeof search.host === "string" ? { host: search.host } : {}),
  }),
  component: function NewMissionFile() {
    const search = newMissionFile.useSearch();
    return <NewMissionFilePage key={JSON.stringify(search)} {...search} />;
  },
});

const missionFile = createRoute({
  getParentRoute: () => missionFiles,
  path: "$", staticData: { title: ({ params }) => `Mission config · ${params._splat}`, kind: "mission-file" },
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
  componentCanvas,
  sharedFileCanvas,
  missions,
  annotated,
  mission,
  experiment,
  missionRun, missionDiff,
  run,
  diff,
  compare,
  dataComparison,
  hosts,
  host,
  hostSettings,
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
