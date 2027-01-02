/** A mission's launches at once (the mission page's Overview), or the
 * experiments picked on the Comparisons page (of any missions): the header
 * with the outcome and launches picked for the whole page, how the mission
 * went (a column per launch), the configurations on the mission ring or as a
 * tree with the one selected beside them, and what each setting does or
 * every experiment across the settings. Hovering a launch lights its
 * configurations; a configuration selected anywhere is selected everywhere.
 * On a mission's page, Compare turns picking on: a leaf or a dot clicked is
 * picked into the comparison tray (`picking/`) in place of being selected. */

import { SegmentedControl } from "@mantine/core";
import { useElementSize, useMediaQuery } from "@mantine/hooks";
import { keepPreviousData } from "@tanstack/react-query";
import { type CSSProperties, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useDomain } from "../../../api/hooks";
import { useKept, useRemembered } from "../../../ui/kept";
import { ApiError } from "../../../api/client";
import { Loading } from "../../../ui/Loading";
import { SplitHandle } from "../../../ui/SplitHandle";
import { missionKindColour } from "../../home/homeGraphStyle";
import "./overview.css";
import {
  BEST_COLOUR, configurationNames, launchesFile, launchNumbers as numbersOf, ofKey, type Overview, type OverviewAsked,
  type OverviewOf, overviewQuery, scoredBy, scoreFormat,
} from "./overview";
import { readingShort } from "../sidesSay";
import type { OverviewAt } from "./overviewAddress";
import { askingEntry, shownEntry } from "./analyses";
import { ResultsLinks } from "./ResultsLinks";
import { OverviewHeader } from "./OverviewHeader";
import { ConfigurationTree } from "./ConfigurationTree";
import { EveryExperiment } from "./EveryExperiment";
import { LaunchesFold, launchesSaid } from "./LaunchesFold";
import { FoldedStrip } from "./PanelFold";
import { PathSteps } from "./PathSteps";
import { goesOn, shownRuns } from "./runStates";
import { StateHide } from "./StateHide";
import { RingGraph } from "./RingGraph";
import { SelectedAnalysis } from "./SelectedAnalysis";
import { SelectedConfiguration } from "./SelectedConfiguration";
import { SharedConfiguration } from "./SharedConfiguration";
import { SettingEffects } from "./SettingEffects";
import { layoutOf } from "../layoutOf";
import { SidesFrame, SidesKey, SplitOffer } from "./SidesFrame";
import { LAYOUT_PARTS } from "./sidesLayouts";
import { type SidesAsked, type SidesRead, useSidesCompared } from "./sidesCompared";
import { Timeline, TimelineLegend } from "./Timeline";
import { TrainingVsAnalysis } from "./TrainingVsAnalysis";
import { WhatItRecorded } from "./WhatItRecorded";
import { plural } from "../../missions/describe";
import { useConfigurationPicking } from "../picking/configurations";
import { PickTray } from "../picking/PickTray";

export function MissionOverview({ file, ...rest }: Omit<Parameters<typeof ExperimentsOverview>[0], "of"> & { file: string }) {
  return <ExperimentsOverview of={file} {...rest} />;
}

/** The overview's ground: one dark block its panels stand on, in every theme. A page that stands panels of its own
 * with the overview's (a mission's page: its summary) draws the ground itself and puts both on it. */
export function OverviewGround({ children }: { children: ReactNode }) {
  return <div className="mission-overview" style={{ "--mo-best": BEST_COLOUR } as CSSProperties}>{children}</div>;
}

/** The overview of a mission file's launches, or of the experiments targets name (`of`); `name`: what the ring's
 * middle and the tree's root call them. */
export function ExperimentsOverview({ of, name, at = NOWHERE, onAt, launches, launchesOpen, onGround = false, sidesAsked, standing }: {
  of: OverviewOf; name: string;
  /** How its launches stand, as its page follows them (any text, another once one stands otherwise; null: not known
   * yet): the overview, dear to read, is read again when it changes, and every `SCORED_AGAIN_MS` while a run goes on
   * (what it is scored by grows). Not given: it is read once. */
  standing?: string | null;
  /** The sides picked to compare (the Comparisons page's): two or more are drawn on the one ring, each in its
   * colour, the pairs compared joined, and the side read against the baseline beside it. */
  sidesAsked?: SidesAsked;
  /** It stands on its page's ground (an `OverviewGround` the page draws, with more of the page on it): it draws none. */
  onGround?: boolean;
  /** Where it opens (its page's address: a link's); `onAt`: where it is now, for the address. */
  at?: OverviewAt; onAt?: (at: OverviewAt) => void;
  /** A mission's launches as its page lists them (told the launch a row of it is hovered at, which the overview
   * lights): folded under its history (`launchesOpen`: the address names the list, so unfolded). The list does not
   * wait for the overview: where that cannot be read, it stands for the history. */
  launches?: (onHoverLaunch?: (launch: string | null) => void) => ReactNode; launchesOpen?: boolean;
}) {
  const keptBy = ofKey(of);
  // Remembered by the browser: what was asked (the address says what it is scored by, when it does), and every
  // launch it has, as last read whole (some of them asked, they are what the launches picker counts and offers).
  const [asked, setAsked] = useRemembered<OverviewAsked>(`missionOverview:asked:${keptBy}`, {});
  // What the address scores it by (a link's, or one copied), over what was kept; a choice here goes to the address.
  const addressed = at.scored ? JSON.stringify(at.scored) : null;
  useEffect(() => {
    if (at.scored) setAsked((now) => (JSON.stringify(scoredOf(now)) === addressed ? now : { ...at.scored, launches: now.launches }));
  }, [addressed]); // eslint-disable-line react-hooks/exhaustive-deps
  const ask = (next: OverviewAsked, also: OverviewAt = {}) => {
    setAsked(next);
    onAt?.({ scored: scoredOf(next), ...also });
  };
  const query = useMemo(() => overviewQuery(of, asked), [keptBy, asked]); // eslint-disable-line react-hooks/exhaustive-deps
  const overview = useDomain("/api/v1/missions/overview", { params: { query } },
    { refetchOnWindowFocus: false, placeholderData: keepPreviousData,
      refetchInterval: ({ state }) => (standing !== undefined && state.data?.experiments.some(goesOn) ? SCORED_AGAIN_MS : false) });
  const stood = useRef<string | null>(null);
  useEffect(() => {
    if (standing === undefined || standing === null || standing === stood.current) return;
    // The first it is told goes with the overview just read.
    if (stood.current !== null) void overview.refetch();
    stood.current = standing;
  }, [standing]); // eslint-disable-line react-hooks/exhaustive-deps
  // What was remembered asks for what the bridge now refuses (a launch since deleted, a quantity no longer
  // recorded): asked again as the address says, so the page is never stuck on what a browser remembers.
  const refused = overview.error instanceof ApiError && overview.error.status >= 400 && overview.error.status < 500;
  useEffect(() => {
    if (refused && Object.keys(asked).length > 0 && JSON.stringify(scoredOf(asked)) !== addressed) setAsked(at.scored ?? {});
  }, [refused]); // eslint-disable-line react-hooks/exhaustive-deps
  const [allLaunches, setAllLaunches] = useRemembered<string[]>(`missionOverview:launches:${keptBy}`, []);
  useEffect(() => {
    if (!overview.data || overview.isPlaceholderData || asked.launches?.length) return;
    const all = overview.data.launches.map((launch) => launch.launch);
    setAllLaunches((now) => (now.length === all.length && now.every((launch, at) => launch === all[at]) ? now : all));
  }, [overview.data, overview.isPlaceholderData, asked.launches, setAllLaunches]);
  // Scored by the analysis the address names (its first entry not only of progress), once its entries are listed.
  const byAnalysis = useRef<string | null>(null);
  useEffect(() => {
    if (!at.analysis || byAnalysis.current === at.analysis || !overview.data) return;
    const entries = overview.data.analysis_entries.filter((entry) => entry.file === at.analysis);
    const entry = entries.find((each) => each.role !== "progress") ?? entries[0];
    if (!entry) return;
    byAnalysis.current = at.analysis;
    if (asked.analysis?.file !== at.analysis) ask({ ...asked, analysis: askingEntry(entry, asked.analysis) }, { analysis: undefined });
    else onAt?.({ analysis: undefined });
  }, [at.analysis, overview.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const fold = (said: ReactNode, onHoverLaunch?: (launch: string | null) => void) => launches && (
    <LaunchesFold keptBy={keptBy} said={said} addressed={launchesOpen}>{launches(onHoverLaunch)}</LaunchesFold>
  );
  // Nothing of it to draw (not read, or no launch in it): its launches' list stands for its history, once that is known.
  const none = !overview.data || !!overview.error || (overview.data.launches.length === 0 && !asked.launches?.length);
  // Sides to compare though nothing picked has a run to draw (files nobody ran): read without the ring.
  const ringless = !!sidesAsked && sidesAsked.sides.length > 1 && none && !overview.isPending;
  // On its page's ground its panels are that ground's own; else it draws the ground.
  return (
    <div className={onGround ? undefined : "mission-overview"} aria-label="Mission overview" aria-busy={overview.isFetching || undefined}
      style={onGround ? { display: "contents" } : { "--mo-best": BEST_COLOUR } as CSSProperties}>
      <Loading query={overview}>
        {(data) => none
          ? <span className="mo-dim">{typeof of === "string" ? "No launch of this mission is read here yet."
            : ringless ? "Nothing picked has a run here to draw on the ring: the sides are read without it."
              : "Nothing picked is an experiment of a launch here."}</span>
          : <Drawn overview={data} of={of} name={name} asked={asked} onAsk={ask} allLaunches={allLaunches}
            at={at} onAt={onAt} fold={fold} sidesAsked={sidesAsked} />}
      </Loading>
      {ringless && <SidesAlone asked={sidesAsked} />}
      {none && launches && !overview.isPending && (
        <section className="mo-panel" aria-label="Mission history">
          <div className="mo-panel-head"><span className="mo-title">Mission history</span></div>
          {fold("Its launches")}
        </section>
      )}
    </div>
  );
}

/** How often the overview of launches followed is read again while one of their runs goes on, for its scores. */
const SCORED_AGAIN_MS = 60_000;
const NOWHERE: OverviewAt = {};
const NO_NAMES: readonly string[] = [];
const NO_NUMBERS: ReadonlyMap<string, number> = new Map();

/** The parts the layout of the side in focus puts round the ring (null: no side is read). */
function partsOf(read: SidesRead | null) {
  return read ? LAYOUT_PARTS[layoutOf(read.answer, read.focus)] : null;
}

/** Sides compared where there is no ring to draw them on: what is compared, and what the layout of the side read
 * against the baseline shows without one. */
function SidesAlone({ asked }: { asked: SidesAsked }) {
  const sides = useSidesCompared(asked, null, NO_NAMES, NO_NUMBERS);
  const parts = partsOf(sides.read);
  const given = sides.read ? { read: sides.read, overview: null, asked, onSelect: NOTHING } : null;
  return (
    <>
      <SidesFrame asked={asked} sides={sides} />
      {given && parts?.Above && <parts.Above {...given} />}
      {given && parts?.Beside && <parts.Beside {...given} />}
    </>
  );
}

const NOTHING = () => {};

/** Under "Training vs analysis": the results pages of the analysis shown, a link per training launch it read. */
function AnalysisResults({ overview, launchNumbers }: { overview: Overview; launchNumbers: ReadonlyMap<string, number> }) {
  const entry = shownEntry(overview);
  const file = entry === null ? null : overview.analysis_entries[entry]?.file;
  return file ? <div style={{ padding: "4px 2px" }}><ResultsLinks overview={overview} file={file} launchNumbers={launchNumbers} /></div> : null;
}

/** What `asked` scores by (all of it but its launches, the page's own); none: undefined. */
function scoredOf({ launches: _, ...scored }: OverviewAsked): OverviewAt["scored"] {
  return Object.keys(scored).length ? scored : undefined;
}

type Bottom = "effects" | "experiments" | "analysis" | "recorded";

const BOTTOM_TITLES: Record<Bottom, string> = {
  effects: "What each setting does", experiments: "Every experiment across the settings", analysis: "Training vs analysis",
  recorded: "What its analyses recorded",
};

function Drawn({ overview, of, name, asked, onAsk, allLaunches, at, onAt, fold, sidesAsked }: {
  overview: Overview; of: OverviewOf; name: string; asked: OverviewAsked; onAsk: (asked: OverviewAsked) => void;
  allLaunches: string[]; at: OverviewAt; onAt?: (at: OverviewAt) => void; sidesAsked?: SidesAsked;
  /** The mission's launches as a list, folded under the timeline: given the line that says what they come to, and
   * told the launch a row of it is hovered at. */
  fold: (said: ReactNode, onHoverLaunch: (launch: string | null) => void) => ReactNode;
}) {
  // What its choices are kept by; the mission file it is of (null: of experiments picked, of any files).
  const keptBy = ofKey(of);
  const mission = typeof of === "string" ? of : null;
  // What the launches' panel is called: a mission's history, or that of the launches picked.
  const history = mission ? "Mission history" : "Launch history";
  const names = useMemo(() => configurationNames(overview), [overview]);
  const numbers = useMemo(() => numbersOf(overview), [overview]);
  // The sides compared (the Comparisons page's; none: an overview as ever).
  const sides = useSidesCompared(sidesAsked, overview, names, numbers);
  const [chosen, setChosen] = useKept<number | null>(`missionOverview:chosen:${keptBy}`, null);
  // What every configuration shares, selected in place of a configuration (the ring's middle, the tree's root): kept
  // as the configuration selected is, which stays the one the rest of the page is of.
  const [sharedChosen, setSharedChosen] = useKept<boolean>(`missionOverview:shared:${keptBy}`, false);
  const [hoveredLaunch, setHoveredLaunch] = useState<string | null>(null);
  // The launch the address lights (a launch page's link): lit until another is hovered, or it is let go.
  const pinnedLaunch = at.launch && overview.launches.some((launch) => launch.launch === at.launch) ? at.launch : null;
  const litLaunch = hoveredLaunch ?? pinnedLaunch;
  const [comparing, setComparing] = useState(false);
  // Picking configurations into the comparison tray (see below): one way of clicking a configuration at a time.
  const [pickingOn, setPickingOn] = useState(false);
  const compareWith = useCallback(() => {
    setPickingOn(false);
    setComparing((on) => !on);
  }, []);
  // The configuration compared with the selected one, in place under it.
  const [compared, setCompared] = useState<number | null>(null);
  // The configurations as a tree or as the mission ring: the tree, unless the reader chose (remembered per
  // overview). Sides compared are drawn on the ring (the joins of the pairs are only there): it is what is shown of
  // them until the reader chooses.
  const [viewChosen, setView] = useRemembered<"graph" | "tree" | null>(`missionOverview:view:${keptBy}`, null);
  // Missions compared are their launches' runs: a tree, a leaf a run (the layout says so).
  const splitBy = partsOf(sides.read)?.splitBy;
  const view = viewChosen ?? (sides.on && !splitBy ? "graph" : "tree");
  // The states hidden (by name), remembered per overview: their runs are not shown on the ring nor the tree (a
  // configuration with none left shown: faint).
  const [hiddenStates, setHiddenStates] = useRemembered<string[]>(`missionOverview:hidden:${keptBy}`, []);
  const shownOf = useMemo(() => shownRuns(overview.configurations.length, overview.experiments, hiddenStates),
    [overview.configurations.length, overview.experiments, hiddenStates]);
  // The panel beside the ring folded to a strip at its side (the ring takes its room): remembered per overview.
  // Missions compared start with it folded (the tree of their runs takes the room); what is selected opens it.
  const [foldedChosen, setFolded] = useRemembered<boolean | null>(`missionOverview:selectedFolded:${keptBy}`, null);
  const folded = foldedChosen ?? !!splitBy;
  const foldPanel = useCallback(() => setFolded(true), [setFolded]);
  // An analysis mission's own page: its configurations on the training it read, what its analyses recorded.
  const analysisMission = overview.kind === "analysis";
  const colour = missionKindColour(analysisMission ? "analysis" : "training");
  const [kept, setBottom] = useRemembered<Bottom>(`missionOverview:bottom:${keptBy}`, analysisMission ? "recorded" : "effects");
  // Training vs analysis only while something is analysed; what its analyses recorded only of an analysis mission.
  const analysed = overview.analysed.length > 0;
  const bottom: Bottom = (kept === "analysis" && !analysed) || (kept === "recorded" && !analysisMission) ? "effects" : kept;
  const fallback = overview.best ?? overview.configurations.findIndex((configuration) => configuration.experiments.length > 0);
  const selected = chosen !== null && chosen < overview.configurations.length ? chosen : fallback >= 0 ? fallback : null;
  // What the layout of the side read against the baseline puts round the ring.
  const parts = partsOf(sides.read);
  const lit = useMemo(() => {
    // A launch hovered or lit by the address; else what the layout lights (a part among the rest of its whole).
    if (litLaunch === null) return (sides.read && parts?.lit?.(sides.read)) ?? null;
    return new Set(overview.configurations.flatMap((configuration, index) => (configuration.launches.includes(litLaunch) ? [index] : [])));
  }, [litLaunch, overview.configurations, sides.read, parts]);
  // The configuration the address selects (by its key, or by one of its experiments): selected once it is drawn.
  useEffect(() => {
    const index = at.experiment
      ? overview.experiments.find((experiment) => `${experiment.launch}/${experiment.name}` === at.experiment)?.configuration
      : at.configuration ? overview.configurations.findIndex((configuration) => configuration.key === at.configuration) : undefined;
    if (index !== undefined && index >= 0) setChosen(index);
  }, [at.experiment, at.configuration, overview.experiments, overview.configurations, setChosen]);
  // What the address selects: what they share, or (naming a configuration and not that) a configuration.
  useEffect(() => {
    if (at.shared) setSharedChosen(true);
    else if (at.experiment || at.configuration) setSharedChosen(false);
  }, [at.shared, at.experiment, at.configuration, setSharedChosen]);

  const select = (index: number) => {
    if (comparing && selected !== null && index !== selected) {
      setComparing(false);
      setCompared(index);
      return;
    }
    setCompared(null);
    setChosen(index);
    setSharedChosen(false);
    if (splitBy) setFolded(false);
    onAt?.({ configuration: overview.configurations[index]?.key, experiment: undefined, shared: undefined });
  };
  const selectShared = () => {
    setComparing(false);
    setCompared(null);
    setSharedChosen(true);
    if (splitBy) setFolded(false);
    onAt?.({ shared: true });
  };
  // The configuration the ring and the tree mark as selected: none while what they share is.
  const marked = sharedChosen ? null : selected;
  // Picking configurations for comparison (not where sides are compared already: the Comparisons page): while it is
  // on, a click on a leaf or a dot picks it into the tray (or takes it out) in place of selecting it.
  const picks = useConfigurationPicking(overview, names, pickingOn && !sidesAsked);
  const picking = sidesAsked ? undefined : picks.picking;
  const clicked = picking?.on ? picks.toggle : select;
  const togglePicking = () => {
    setComparing(false);
    setPickingOn((on) => !on);
  };

  // The launches' list under the timeline, kept as drawn while the overview is (a launch hovered draws it no more).
  const launchesList = useMemo(() => fold(launchesSaid(overview, numbers),
    // A launch the overview does not draw (not among those shown) lights nothing.
    (launch) => setHoveredLaunch(launch !== null && overview.launches.some((drawn) => drawn.launch === launch) ? launch : null)),
  [fold, overview, numbers]);
  // What a launch hovered (on the timeline) does not change, kept as drawn: lighting its configurations draws only them.
  const header = useMemo(() => (
    <OverviewHeader overview={overview} file={mission} keptBy={keptBy} asked={asked} onAsk={onAsk} allLaunches={allLaunches} launchNumbers={numbers} />
  ), [overview, mission, keptBy, asked, onAsk, allLaunches, numbers]);
  // The mission file the selected one's launches are of: where it is launched again.
  const selectedFile = mission ?? (selected === null ? null : launchesFile(overview, overview.configurations[selected]!.launches));
  // Where sides are read, their verdict is the first panel beside the ring: the control that folds them is on it.
  const foldSelected = parts?.Beside ? undefined : foldPanel;
  const shown = useMemo(() => (sharedChosen ? <SharedConfiguration overview={overview} onFold={foldSelected} /> : selected === null ? null : analysisMission ? (
    <SelectedAnalysis overview={overview} asked={asked} index={selected} names={names} launchNumbers={numbers} file={selectedFile}
      comparing={comparing} onCompare={compareWith} compared={compared} onCloseCompare={() => setCompared(null)} onFold={foldSelected} />
  ) : (
    <SelectedConfiguration overview={overview} asked={asked} index={selected} names={names} launchNumbers={numbers} file={selectedFile}
      comparing={comparing} onCompare={compareWith} compared={compared} onCloseCompare={() => setCompared(null)} onFold={foldSelected} />
  )), [sharedChosen, selected, analysisMission, overview, asked, names, numbers, selectedFile, comparing, compareWith, compared, foldSelected]);
  // What the folded panel's strip says: the side read against the baseline, what every configuration shares, or the
  // configuration selected and its score.
  const foldedSays = () => {
    if (sides.read) {
      const { answer, labels, focus, format } = sides.read;
      const against = answer.against[focus];
      return `${labels[focus]} against ${labels[answer.baseline]}${against ? ` · ${readingShort(against, answer.sides[focus]!.cells, format)}` : ""}`;
    }
    if (sharedChosen) return "shared";
    if (selected === null) return "";
    const score = overview.configurations[selected]!.score;
    const format = scoreFormat(overview.configurations.flatMap((each) => (each.score ? [each.score.mean] : [])));
    return `${names[selected]} · ${score ? format(score.mean) : scoredBy(overview).unscored}`;
  };

  const historyPanel = (
    <section className="mo-panel" aria-label={history}>
      <div className="mo-panel-head">
        <span className="mo-title">{history}</span>
        <TimelineLegend />
      </div>
      <Timeline label={history} overview={overview} launchNumbers={numbers} hoveredLaunch={hoveredLaunch} onHoverLaunch={setHoveredLaunch}
        onSelectConfiguration={select} />
      {launchesList}
    </section>
  );

  return (
    <>
      {header}
      {overview.problems.length > 0 && (
        <details className="mo-dim" style={{ fontSize: 12 }}>
          <summary>{plural(overview.problems.length, "note")} on what is drawn</summary>
          <ul style={{ margin: "4px 0" }}>{overview.problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>
        </details>
      )}
      {/* Sides compared: what is compared first, then the layout's own drawing (the mission files); the history is
          over the configurations, as on a mission's page. */}
      {sidesAsked && (sides.on || sidesAsked.onRemove) && <SidesFrame asked={sidesAsked} sides={sides} />}
      {sidesAsked && sides.read && parts?.Above && <parts.Above read={sides.read} overview={overview} asked={sidesAsked} onSelect={select} />}
      {historyPanel}
      {sidesAsked && !sides.on && <SplitOffer asked={sidesAsked} sides={sides} />}
      <SplitPanes keptBy={keptBy} start={(
        <section className="mo-panel" aria-label="Configurations">
          <div className="mo-panel-head">
            <span className="mo-title">{analysisMission ? "Analysis configurations" : "Configurations"} · {view === "tree" ? "tree" : "mission ring"}</span>
            <span className="mo-note" style={{ flex: 1, textAlign: "right" }}>
              {view === "tree"
                ? "a column per setting they differ in · a leaf per configuration · drag a heading to split by it earlier or later"
                : analysisMission ? "on the training configurations it read · its own changes further out"
                : overview.analysis
                  ? `coloured by an analysis of their checkpoints · the structure as with ${overview.outcome?.tag ?? "their runs"}`
                  : "each ring: how many settings changed from its own starting dot · hover a dot for what it changes"}
              {litLaunch ? ` · launch #${numbers.get(litLaunch)} lit` : ""}
              {pinnedLaunch && !hoveredLaunch && onAt && (
                <> · <button type="button" className="mo-link" onClick={() => onAt({ launch: undefined })}>show every launch</button></>
              )}
              {overview.path_note ? ` · ${overview.path_note}` : ""}
            </span>
            {picking && (
              <button type="button" className="mo-button" style={{ padding: "2px 10px", alignSelf: "center" }} aria-pressed={picking.on}
                data-active={picking.on || undefined} onClick={togglePicking}
                title={picking.on ? "Leave picking: a click selects a configuration again (what is picked stays in the tray)"
                  : "Pick as many configurations as you want to compare: a click on one picks it"}>Compare</button>
            )}
            <SegmentedControl size="xs" value={view} onChange={(value) => setView(value as "graph" | "tree")} aria-label="Configurations as"
              data={[{ value: "tree", label: "Tree" }, { value: "graph", label: "Graph" }]} />
          </div>
          {picking && <PickTray picking={picking.on} hint="click a configuration to pick it" onDone={() => setPickingOn(false)} />}
          <StateHide configurations={overview.configurations.length} experiments={overview.experiments} hidden={hiddenStates} onChange={setHiddenStates}
            notRun={view === "graph"} />
          {sides.read && <SidesKey read={sides.read} view={view} />}
          {view === "tree" ? (
            <ConfigurationTree overview={overview} mission={name} colour={colour} names={names}
              launchNumbers={numbers} selected={marked} onSelect={clicked} lit={lit} shown={shownOf} sides={sides.ring}
              onRoot={selectShared} rootSelected={sharedChosen} picking={picking} splitBy={splitBy} />
          ) : (
            <>
              <RingGraph overview={overview} names={names} launchNumbers={numbers} mission={name} colour={colour}
                selected={marked} onSelect={clicked} lit={lit} shown={shownOf} onMiddle={selectShared} middleSelected={sharedChosen} sides={sides.ring}
                picking={picking} />
              <PathSteps overview={overview} names={names} selected={marked} onSelect={select} />
            </>
          )}
        </section>
      )} end={sidesAsked && sides.read && parts?.Beside ? (
        // The side read against the baseline, and under it the configuration selected on the ring: as tall as the
        // ring's panel, the two scroll as one (the first has the fold control, so the keyboard reaches it).
        <div className="mo-side-column" role="region" aria-label="Beside the configurations">
          <parts.Beside read={sides.read} overview={overview} asked={sidesAsked} onSelect={select} onFold={foldPanel} />{shown}
        </div>
      ) : shown} strip={folded ? <FoldedStrip said={foldedSays()} onOpen={() => setFolded(false)} /> : null} />
      <section className="mo-panel" aria-label="The settings">
        <div className="mo-panel-head">
          <span className="mo-title">{BOTTOM_TITLES[bottom]}</span>
          <span className="mo-note" style={{ flex: 1, textAlign: "right" }}>
            {bottom === "recorded"
              ? `${selected !== null ? names[selected] : "the selected"} · every quantity, not only the outcome`
              : bottom === "experiments"
              ? "a line per experiment · drag along an axis to keep a part of it, click it to let go"
              : bottom === "analysis" ? "does the analysis agree with the runs' own outcome? · a dot clicked selects it"
                : "a dot per configuration · a line joins two that differ only in that setting (the rest held equal)"}
          </span>
          <SegmentedControl size="xs" value={bottom} onChange={(value) => setBottom(value as Bottom)} aria-label="The settings as"
            data={[...(analysisMission ? [{ value: "recorded", label: "What its analyses recorded" }] : []),
              { value: "effects", label: "What each setting does" }, { value: "experiments", label: "Every experiment" },
              ...(analysed ? [{ value: "analysis", label: "Training vs analysis" }] : [])]} />
        </div>
        {bottom === "recorded" ? (
          <WhatItRecorded file={mission} name={selected !== null ? names[selected]! : "it"} outcome={overview.outcome?.tag ?? null}
            experiments={selected !== null ? overview.configurations[selected]!.experiments : []} />
        ) : bottom === "analysis" ? (
          <>
            <TrainingVsAnalysis overview={overview} names={names} selected={selected} onSelect={select} lit={lit} />
            <AnalysisResults overview={overview} launchNumbers={numbers} />
          </>
        ) : bottom === "experiments" ? (
          <EveryExperiment overview={overview} mission={name} keptBy={keptBy} names={names} launchNumbers={numbers} selected={selected}
            onSelect={select} lit={lit} />
        ) : (
          <SettingEffects overview={overview} names={names} selected={selected} onSelect={select} lit={lit} />
        )}
      </section>
    </>
  );
}

/** The configurations (ring or tree, `start`) and the selected one beside them (`end`; null: none), side by side
 * with a handle between them that shares their width. What they hold is drawn by the page and given: the handle
 * dragged draws this again (their columns), not the page, and the drawings lay themselves out once it rests.
 * `strip`: the panel beside them is folded, and this narrow strip stands for it at their side (they take its room). */
function SplitPanes({ keptBy, start, end, strip = null }: { keptBy: string; start: ReactNode; end: ReactNode | null; strip?: ReactNode | null }) {
  const folded = end !== null && strip !== null;
  const split = usePanesSplit(keptBy, end !== null && !folded);
  return (
    <div className="mo-middle" ref={split.ref} data-folded={folded || undefined} style={split.columns ? { gridTemplateColumns: split.columns } : undefined}>
      {start}
      {folded ? strip : (
        <>
          {end !== null && split.handle && <SplitHandle {...split.handle} />}
          {end}
        </>
      )}
    </div>
  );
}

/** The room shared by the configurations (ring or tree) and the selected one beside it: the selected one's width
 * set with a handle between them, kept per overview (`keptBy`) while the page is open; side by side only where wide. */
const SELECTED_LEAST = 300;
const CONFIGURATIONS_LEAST = 600;
/** As they share it unless set: the configurations 1.65 to the selected one's 1. */
const SELECTED_SHARE = 1 / 2.65;

function usePanesSplit(keptBy: string, selected: boolean) {
  const { ref, width } = useElementSize();
  const side = useMediaQuery("(min-width: 1101px)", true);
  const [kept, setKept] = useRemembered<number | null>(`missionOverview:selectedWidth:${keptBy}`, null);
  if (!selected || !side || !width) return { ref, columns: undefined, handle: null };
  const max = Math.max(SELECTED_LEAST, width - CONFIGURATIONS_LEAST);
  const value = Math.max(SELECTED_LEAST, Math.min(max, kept ?? Math.round(width * SELECTED_SHARE)));
  return {
    ref,
    columns: `minmax(0, 1fr) 12px ${value}px`,
    handle: { label: "Width of the selected configuration", value, min: SELECTED_LEAST, max, edge: "start" as const,
      onChange: setKept, onReset: () => setKept(null) },
  };
}
