/** The control room's pages, by address. A route reads its address
 * (params, search) and hands it to its page, which knows nothing of the
 * router beyond its links. */

import { createRootRoute, createRoute, createRouter, lazyRouteComponent, Navigate, Outlet, redirect } from "@tanstack/react-router";
import { Text } from "@mantine/core";
import { lazy, Suspense, useContext } from "react";

import { CampaignPage, campaignTab } from "../features/campaigns/CampaignPage";
import { CampaignsPage } from "../features/campaigns/CampaignsPage";
import { ComparisonsPage } from "../features/comparisons/ComparisonsPage";
import type { ExperimentRef } from "../features/sessionData/compare";
import { ComponentsPage } from "../features/components/ComponentsPage";
import { DeletedPage, deletedSearch } from "../features/deletions/DeletedPage";
import { comparisonSearch } from "../features/comparisons/search";
import { ConfigsPage, EditorPage } from "../features/configs/EditorPage";
import { ExperimentPage } from "../features/experiments/ExperimentPage";
import { HomePage } from "../features/home/HomePage";
import { HostPage, HostsPage } from "../features/hosts/HostsPage";
import { MissionFilePage, MissionFilesPage, NewMissionFilePage, type OpenedFrom } from "../features/missions/MissionFilesPage";
import { MissionPage, type MissionTab } from "../features/missions/MissionPage";
import { overviewAt, type OverviewAt } from "../features/missions/overview/overviewAddress";
import { annotationFilters, AnnotationsPage } from "../features/annotations/AnnotationsPage";
import { type AgainRecipe, againOrNull, type CheckpointRule, type Picks, picksOrNull, ruleOrNull } from "../features/missions/draft";
import { launchFilters } from "../features/launches/filters";
import { LaunchPage } from "../features/launches/LaunchPage";
import { AnalysisResultsPage } from "../features/launches/AnalysisResultsPage";
import { LaunchesPage } from "../features/launches/LaunchesPage";
import { OperationPage, OperationsPage } from "../features/operations/OperationsPage";
import { MissionRunDiffPage, RunDiffPage } from "../features/runs/RunDiffPage";
import { MissionRunPage, RunPage } from "../features/runs/RunPage";
import { HostSettingsPage } from "../features/settings/SettingsForm";
import { SessionPage } from "../features/sessions/SessionPage";
import { KeptStore } from "../ui/kept";
import { campaignRingId, experimentNodeId, fileNodeId, launchNodeId } from "../features/home/pages";
import type { Places } from "../features/home/places";
import { experimentName, launchName } from "../features/launches/launchIds";
import { missionName } from "../features/missions/missionName";
import type { PageLink, PageMatch } from "./pageData";
import { InPageTab } from "./PageTabs";
import { NotFound, Shell } from "./Shell";

/** The control room's frame; in a page tab, the page alone. */
function Root() {
  return <KeptStore>{useContext(InPageTab) ? <Outlet /> : <Shell />}</KeptStore>;
}

const root = createRootRoute({ component: Root, notFoundComponent: NotFound, staticData: { title: () => "No such page" } });

/** A file's name without its folder and ending. */
const fileName = (path = "") => path.replace(/^.*\//, "").replace(/\.ya?ml$/, "");
/** A mission page's name: its mission's (`missionName`: the file's `name`, else its file's). */
const missionPage = ({ params }: PageMatch, places: Places) => `Mission ${missionName(params._splat ?? "", places.nameOf(params._splat ?? ""))}`;

/** The dot a page is on the map (`RouteTitle.dot`): its launch's, or its file's. */
const launchDot = ({ params }: PageMatch) => launchNodeId(params.launch ?? "");
const fileDot = ({ params }: PageMatch) => fileNodeId(params._splat ?? "");

/** What a page belongs to (`RouteTitle.above`): the launch in its address, */
const itsLaunch = ({ params }: PageMatch): PageLink => ({ to: "/launches/$launch", params: { launch: params.launch ?? "" } });

/** the campaign its file is in, */
function itsCampaign({ params }: PageMatch, places: Places): PageLink | null | undefined {
  const campaign = places.campaignOf(params._splat ?? "");
  return campaign ? { to: "/campaigns/$campaign", params: { campaign } } : (campaign as null | undefined);
}

/** or, of a mission being made, what it was opened from: the launch it analyses, else the session it is made from
 * (or that one's generated mission, or campaign). */
function openedOver({ search }: PageMatch, places: Places): PageLink | null | undefined {
  if (typeof search.analyse === "string") return itsLaunch({ params: { launch: search.analyse }, search: {} });
  if (typeof search.from !== "string" || search.from === "") return null;
  const params = { _splat: search.from };
  if (search.openedFrom === "campaign") return itsCampaign({ params, search: {} }, places);
  return { to: search.openedFrom === "mission" ? "/missions/$" : "/sessions/$", params };
}

// The entry page: the repository's files and launches as one graph.
const home = createRoute({
  getParentRoute: () => root,
  path: "/", staticData: { title: () => "Home", kind: "home" },
  component: HomePage,
});

const campaigns = createRoute({
  getParentRoute: () => root,
  path: "/campaigns", staticData: { title: () => "Campaigns", kind: "campaigns" },
  component: CampaignsPage,
});

const campaign = createRoute({
  getParentRoute: () => root,
  path: "/campaigns/$campaign", staticData: { title: ({ params }) => `Campaign · ${params.campaign}`, kind: "campaign", name: ({ params }) => `Campaign ${params.campaign}`, dot: ({ params }) => campaignRingId(params.campaign ?? "") },
  validateSearch: campaignTab,
  component: function Campaign() {
    const { campaign: name } = campaign.useParams();
    const navigate = campaign.useNavigate();
    // The tab replaces the address's: back from a page opened here returns to the tab it was on.
    return <CampaignPage key={name} name={name} tab={campaign.useSearch().tab ?? "missions"}
      onTab={(tab) => void navigate({ search: { tab: tab === "missions" ? undefined : tab }, replace: true })} />;
  },
});

const launches = createRoute({
  getParentRoute: () => root,
  path: "/launches", staticData: { title: () => "Launches", kind: "launches" },
  validateSearch: launchFilters,
  component: function Launches() {
    const navigate = launches.useNavigate();
    return <LaunchesPage filters={launches.useSearch()} onFilters={(search) => navigate({ search })} />;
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

const launch = createRoute({
  getParentRoute: () => root,
  path: "/launches/$launch",
  staticData: {
    title: ({ params }) => `Launch · ${params.launch}`, kind: "launch",
    name: ({ params }, places) => launchName(params.launch ?? "", places.analyses(params.launch ?? "") ?? false),
    above: ({ params }, places) => places.ofLaunch(params.launch ?? ""), dot: launchDot,
  },
  validateSearch: (search: Record<string, unknown>): { setup?: string; analyseExperiment?: string } => ({
    setup: typeof search.setup === "string" && search.setup ? search.setup : undefined,
    analyseExperiment: typeof search.analyseExperiment === "string" && search.analyseExperiment ? search.analyseExperiment : undefined,
  }),
  component: function Launch() {
    const { launch: name } = launch.useParams();
    const { setup, analyseExperiment } = launch.useSearch();
    return <LaunchPage key={name} mission={name} openSetup={setup} analyseExperiment={analyseExperiment} />;
  },
});

const launchAnalysis = createRoute({
  getParentRoute: () => root,
  path: "/launches/$launch/analysis", staticData: { title: ({ params }) => `Launch · ${params.launch}`, kind: "launch", above: itsLaunch, dot: launchDot },
  validateSearch: (search: Record<string, unknown>): { experiment?: string } => ({
    experiment: typeof search.experiment === "string" && search.experiment ? search.experiment : undefined,
  }),
  // An address from before the run tree: the launch page's run phase selects and analyses its checkpoints now.
  component: function LaunchAnalysis() {
    const { launch: name } = launchAnalysis.useParams();
    const { experiment } = launchAnalysis.useSearch();
    return <Navigate to="/launches/$launch" params={{ launch: name }} search={experiment ? { analyseExperiment: experiment } : {}} replace />;
  },
});

const launchAnalysisResults = createRoute({
  getParentRoute: () => root,
  path: "/launches/$launch/analysis/results",
  staticData: { title: ({ params }) => `Analysis results · ${params.launch}`, kind: "launch", name: () => "Analysis results", above: itsLaunch, dot: launchDot },
  validateSearch: (search: Record<string, unknown>): { file: string; launches?: string[] } => {
    const launches = Array.isArray(search.launches) ? search.launches.filter((item): item is string => typeof item === "string" && item !== "") : [];
    return { file: typeof search.file === "string" ? search.file : "", ...(launches.length ? { launches } : {}) };
  },
  component: function LaunchAnalysisResults() {
    const { launch: name } = launchAnalysisResults.useParams();
    const { file, launches: shown } = launchAnalysisResults.useSearch();
    return <AnalysisResultsPage key={`${name} ${file}`} launch={name} file={file} launches={shown} />;
  },
});

const experiment = createRoute({
  getParentRoute: () => root,
  path: "/launches/$launch/experiments/$",
  staticData: {
    title: ({ params }) => `Experiment · ${params._splat}`, kind: "experiment", above: itsLaunch,
    dot: ({ params }) => experimentNodeId(params.launch ?? "", params._splat ?? ""),
    name: ({ params }) => `Experiment ${experimentName(params._splat ?? "")}`,
  },
  component: function Experiment() {
    const params = experiment.useParams();
    return <ExperimentPage key={`${params.launch}/${params._splat}`} mission={params.launch} experiment={params._splat ?? ""} />;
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
  staticData: { title: ({ params }) => `Component · ${params.instance}`, kind: "components", name: ({ params }) => `Component ${params.instance}`, above: itsCampaign, dot: fileDot },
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
  staticData: { title: ({ params }) => `Components · ${params._splat}`, kind: "components", name: ({ params }) => `Components ${fileName(params._splat)}`, above: itsCampaign, dot: fileDot },
  validateSearch: canvasFocus,
  component: function SharedFileCanvas() {
    const file = sharedFileCanvas.useParams()._splat ?? "";
    return <SharedFileCanvasPage key={file} file={file} focus={sharedFileCanvas.useSearch().focus} />;
  },
});

const run = createRoute({
  getParentRoute: () => root,
  path: "/runs/$run", staticData: { title: ({ params }) => `Run record · ${params.run}`, kind: "run", name: () => "Run record" },
  component: function Run() {
    return <RunPage run={run.useParams().run} />;
  },
});

const launchRun = createRoute({
  getParentRoute: () => root,
  path: "/launches/$launch/runs/$run", staticData: { title: ({ params }) => `Run record · ${params.run}`, kind: "run", name: () => "Run record", above: itsLaunch, dot: launchDot },
  component: function LaunchRun() {
    const { launch: of, run: shown } = launchRun.useParams();
    return <MissionRunPage mission={of} run={shown} />;
  },
});

const diffSearch = (search: Record<string, unknown>): { all_keys?: true } =>
  search.all_keys === true || search.all_keys === "1" || search.all_keys === "true" ? { all_keys: true } : {};

const launchDiff = createRoute({
  getParentRoute: () => root,
  path: "/launches/$launch/runs/$left/diff/$right",
  staticData: { title: ({ params }) => `Diff · ${params.left} ↔ ${params.right}`, kind: "run-diff", name: () => "Runs compared", above: itsLaunch, dot: launchDot },
  validateSearch: diffSearch,
  component: function LaunchDiff() {
    const { launch: of, ...params } = launchDiff.useParams();
    const navigate = launchDiff.useNavigate();
    return (
      <MissionRunDiffPage
        mission={of}
        {...params}
        allKeys={!!launchDiff.useSearch().all_keys}
        onAllKeys={(allKeys) => navigate({ search: allKeys ? { all_keys: true } : {} })}
      />
    );
  },
});

const diff = createRoute({
  getParentRoute: () => root,
  path: "/runs/$left/diff/$right", staticData: { title: ({ params }) => `Diff · ${params.left} ↔ ${params.right}`, kind: "run-diff", name: () => "Runs compared" },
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
      <Suspense fallback={<Text size="sm" c="dimmed">Loading…</Text>}>
        <DataComparisonPage a={a} b={b} />
      </Suspense>
    );
  },
});

const hosts = createRoute({ getParentRoute: () => root, path: "/hosts", staticData: { title: () => "Hosts", kind: "hosts" }, component: HostsPage });

const host = createRoute({
  getParentRoute: () => root,
  path: "/hosts/$host",
  staticData: { title: ({ params }) => `Host · ${params.host}`, kind: "host", name: ({ params }) => `Host ${params.host}`, above: () => ({ to: "/hosts" }) },
  component: function Host() {
    const { host: name } = host.useParams();
    return <HostPage key={name} host={name} />;
  },
});

const hostSettings = createRoute({
  getParentRoute: () => root,
  path: "/hosts/$host/settings",
  staticData: {
    title: ({ params }) => `Settings · ${params.host}`, kind: "host-settings", name: () => "Settings",
    above: ({ params }) => ({ to: "/hosts/$host", params: { host: params.host ?? "" } }),
  },
  component: function HostSettings() {
    const { host: name } = hostSettings.useParams();
    return <HostSettingsPage key={name} host={name} />;
  },
});

const deleted = createRoute({
  getParentRoute: () => root,
  path: "/deleted", staticData: { title: () => "Deleted", kind: "deleted" },
  validateSearch: deletedSearch,
  component: function Deleted() {
    const navigate = deleted.useNavigate();
    return <DeletedPage opened={deleted.useSearch().deletion}
      onOpen={(deletion) => void navigate({ search: { deletion }, replace: true })} />;
  },
});

const operations = createRoute({ getParentRoute: () => root, path: "/operations", staticData: { title: () => "Action history", kind: "operations" }, component: OperationsPage });

const operation = createRoute({
  getParentRoute: () => root,
  path: "/operations/$operation",
  staticData: { title: ({ params }) => `Operation · ${params.operation}`, kind: "operation", name: () => "Action", above: () => ({ to: "/operations" }) },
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
  path: "$",
  staticData: {
    title: ({ params }) => `Config · ${params._splat}`, kind: "session", name: ({ params }) => `Fields of ${fileName(params._splat)}`,
    above: ({ params }) => ({ to: "/sessions/$", params: { _splat: params._splat ?? "" } }), dot: fileDot,
  },
  component: function Config() {
    const file = config.useParams()._splat ?? "";
    return <EditorPage key={file} file={file} />;
  },
});

// A session, opened as its canvas (/configs/$ edits it as fields).
const session = createRoute({
  getParentRoute: () => root,
  validateSearch: canvasFocus,
  path: "/sessions/$",
  staticData: { title: ({ params }) => `Session · ${params._splat}`, kind: "session", name: ({ params }) => `Session ${fileName(params._splat)}`, above: itsCampaign, dot: fileDot },
  component: function Session() {
    const file = session.useParams()._splat ?? "";
    return <SessionPage key={file} file={file} focus={session.useSearch().focus} />;
  },
});

/** A mission file's path, as `/missions/$` takes it: one ending in `.yaml`
 * or `.yml`. Anything else under `/missions/` is a launch's address from
 * before launches had their own (`/launches/...`). */
export function isMissionFilePath(path: string): boolean {
  return /\.ya?ml$/.test(path);
}

// As /configs: the list is the index, so a splat is a file (or an earlier launch address).
const missions = createRoute({ getParentRoute: () => root, path: "/missions", staticData: { title: () => "Missions", kind: "missions" } });

const missionList = createRoute({
  getParentRoute: () => missions, path: "/", staticData: { title: () => "Missions", kind: "missions" },
  // `/missions?...` listed launches before: a filtered address goes where they are now.
  beforeLoad: ({ search }) => {
    if (Object.keys(search).length) throw redirect({ to: "/launches", search: launchFilters(search) });
  },
  component: MissionFilesPage,
});

const newMission = createRoute({
  getParentRoute: () => missions,
  path: "new", staticData: { title: () => "New mission", kind: "new-mission", above: openedOver },
  // `analyse` and `picks` (experiment -> iterations): a new analysis
  // mission over a launch's checkpoints, previewed first for `host`
  // (the one it was launched with). Picks of any other shape are kept as
  // null, for the page to say so. `analyse` with `afterIt`: an analysis of
  // that launch when it ends (run after it), no checkpoint picked. `analyse`
  // with `rule` (and `experiments`, none: every one): the checkpoints a rule
  // chooses, the rule kept in the mission file (null when it is not one).
  // `openedFrom`: where it was opened from, but a launch's run tree (`OpenedFrom`; none: the session).
  validateSearch: (search: Record<string, unknown>): {
    from: string; analyse?: string; picks?: Picks | null; rule?: CheckpointRule | null; experiments?: string[];
    afterIt?: boolean; host?: string; openedFrom?: OpenedFrom;
  } => ({
    from: typeof search.from === "string" ? search.from : "",
    ...(typeof search.analyse === "string"
      ? search.afterIt === true ? { analyse: search.analyse, afterIt: true }
        : search.rule !== undefined ? {
          analyse: search.analyse, rule: ruleOrNull(search.rule),
          ...(Array.isArray(search.experiments) && search.experiments.every((item) => typeof item === "string")
            ? { experiments: search.experiments as string[] } : {}),
        }
        : { analyse: search.analyse, picks: picksOrNull(search.picks) }
      : {}),
    ...(typeof search.host === "string" ? { host: search.host } : {}),
    ...(search.openedFrom === "campaign" || search.openedFrom === "mission" || search.openedFrom === "session"
      ? { openedFrom: search.openedFrom } : {}),
  }),
  component: function NewMission() {
    const search = newMission.useSearch();
    return <NewMissionFilePage key={JSON.stringify(search)} {...search} />;
  },
});

const mission = createRoute({
  getParentRoute: () => missions,
  path: "$", staticData: { title: ({ params }) => `Mission · ${params._splat}`, kind: "mission", name: missionPage, above: itsCampaign, dot: fileDot },
  // `edit`: the builder, on the file (`again`: with that recipe added, the mission overview's Launch again with...);
  // else the mission's page.
  // The overview's own (`OverviewAt`: the configuration selected, the launch lit, what it is scored by), on its tab.
  validateSearch: (search: Record<string, unknown>): { edit?: true; again?: AgainRecipe; tab?: MissionTab } & OverviewAt => {
    if (!(search.edit === true || search.edit === "true")) {
      const tab: { tab?: MissionTab } = search.tab === "overview" || search.tab === "launches" || search.tab === "file" ? { tab: search.tab } : {};
      return search.tab === undefined || search.tab === "overview" ? { ...tab, ...overviewAt(search) } : tab;
    }
    const again = againOrNull(search.again);
    return again ? { edit: true, again } : { edit: true };
  },
  beforeLoad: ({ params, location }) => {
    const path = params._splat ?? "";
    if (!isMissionFilePath(path)) throw redirect({ href: `/launches/${path}${location.searchStr}${location.hash ? `#${location.hash}` : ""}` });
  },
  component: function Mission() {
    const path = mission.useParams()._splat ?? "";
    const { edit, again, tab, ...search } = mission.useSearch();
    const navigate = mission.useNavigate();
    const at = overviewAt(search);
    return edit ? <MissionFilePage key={`${path}${again ? JSON.stringify(again) : ""}`} path={path} again={again} />
      : <MissionPage key={path} path={path} tab={tab} onTab={(next) => void navigate({ search: { tab: next }, replace: true })}
        at={at} onAt={(next) => void navigate({ search: (now) => ({ ...now, tab: "overview", ...next }), replace: true })} />;
  },
});

// The mission files' earlier addresses.
const earlierMissionFiles = createRoute({ getParentRoute: () => root, path: "/mission-files", staticData: { title: () => "Missions", kind: "missions" } });

const earlierMissionFileList = createRoute({
  getParentRoute: () => earlierMissionFiles, path: "/", staticData: { title: () => "Missions", kind: "missions" },
  beforeLoad: () => {
    throw redirect({ to: "/missions" });
  },
});

const earlierNewMission = createRoute({
  getParentRoute: () => earlierMissionFiles, path: "new", staticData: { title: () => "New mission", kind: "new-mission" },
  beforeLoad: ({ location }) => {
    throw redirect({ href: `/missions/new${location.searchStr}` });
  },
});

const earlierMissionFile = createRoute({
  getParentRoute: () => earlierMissionFiles, path: "$", staticData: { title: ({ params }) => `Mission · ${params._splat}`, kind: "mission", name: missionPage, above: itsCampaign, dot: fileDot },
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/missions/$", params: { _splat: params._splat ?? "" } });
  },
});

export const routeTree = root.addChildren([
  home,
  campaigns,
  campaign,
  components,
  componentCanvas,
  sharedFileCanvas,
  launches,
  annotated,
  launch,
  launchAnalysis,
  launchAnalysisResults,
  experiment,
  launchRun, launchDiff,
  run,
  diff,
  compare,
  dataComparison,
  hosts,
  host,
  hostSettings,
  operations,
  operation,
  deleted,
  configs.addChildren([configList, config]),
  session,
  missions.addChildren([missionList, newMission, mission]),
  earlierMissionFiles.addChildren([earlierMissionFileList, earlierNewMission, earlierMissionFile]),
]);

export const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
