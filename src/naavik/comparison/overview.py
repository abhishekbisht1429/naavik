"""Launches seen at once (the mission page's overview: a mission's; the
Comparisons page's: those of the experiments chosen): their experiments
compared (`experiments.compare_experiments`: every configuration they ran,
across launches, placed and joined by `structure`, scored by an outcome over
its runs by `outcome`), and what is the launches' own: when each ran and at
which commit and file version, how it stands, the best so far after each, and
the analyses of their checkpoints (`analysed`)."""

from __future__ import annotations

import json
from dataclasses import dataclass, field, replace
from datetime import datetime
from typing import Any, Iterable, Mapping, Sequence

from naavik.comparison.checkpoint_paths import StartedFrom, launch_folders, started_from
from naavik.comparison.experiments import (  # noqa: F401  (theirs; kept importable from here)
    Compared, compare_experiments, experiment_statuses, receipts_dir_of)
from naavik.comparison.structure import (  # noqa: F401  (theirs; kept importable from here)
    FILE, SETTING, SEVERAL, Configuration, ConfigurationGraph, Link, Start, configuration_graph, configuration_keys,
    varied)
from naavik.comparison.outcome import (  # noqa: F401  (theirs; kept importable from here)
    ABOUT, BETTER, FAILED, FINISHED, LAST_N, ONE_RUN, QUEUED, READINGS, RUNNING, STOPPED, UNKNOWN, BestSoFar,
    ConfigurationScore, Outcome, Run, RunScore, Scored, Spread, Verdict, best_so_far, configuration_score,
    default_outcome, higher_is_better, pair_verdict, ranked, run_scores, run_state, scored)


# -- a mission's launches --------------------------------------------------------------------


@dataclass(frozen=True)
class LaunchFacts:
    """A launch of the overview: when, at which commit and file version, how
    it stands (as last observed), whether its runs are read here (where it
    ran, or a fetched copy), its experiments and the settings they differ in."""

    launch: str
    created: datetime | None
    commit: str | None
    mission_file_version: str | None
    state: str | None
    experiment_states: dict[str, int] | None
    host: str | None
    #: Its runs' data is here (where it ran, or a fetched copy); else fetch it.
    here: bool
    experiments: tuple[str, ...]
    #: The settings its configurations differ in (`ConfigurationGraph.facts`, by index).
    varied: tuple[int, ...] = ()
    problems: tuple[str, ...] = ()
    #: Its number among its file's launches, and its file version's (`BatchView.number`, `version_number`); of
    #: launches of more than one file, its number among them (the first launched 1: `numbered`).
    number: int | None = None
    version_number: int | None = None
    #: The file it was launched from, from its repository's root (None: its receipt records none).
    file: str | None = None
    #: The best configuration by its runs and those of the launches before it (None: none scored yet).
    best_so_far: BestSoFar | None = None


@dataclass(frozen=True)
class MissionOverview:
    """`mission_overview`'s answer."""

    #: The launches, the first launched first.
    launches: tuple[LaunchFacts, ...]
    graph: ConfigurationGraph
    #: Every metric the runs read here write, the most written first.
    tags: tuple[str, ...]
    #: The outcome scored by (the one asked; else `default_outcome`); None: no metric to score by.
    outcome: Outcome | None
    scored: Scored | None
    #: The runs `scored` is over, by experiment (`verdict` reads them again).
    runs: Mapping[str, Run] = field(default_factory=dict)
    #: Each run's state (`run_state`), by experiment.
    states: Mapping[str, str | None] = field(default_factory=dict)
    #: Each experiment's state as its launch's status says it (`timeout`, `cancelled`); None: not known.
    statuses: Mapping[str, str | None] = field(default_factory=dict)
    problems: tuple[str, ...] = ()
    #: The analyses of the launches' checkpoints (`analysed.analyses_of`; None: none asked of).
    analyses: Any = None
    #: The analysis outcome the configurations are scored by (`scored`), when one was asked and found.
    analysis: Any = None
    #: The configurations scored by `outcome` (as `scored` when no analysis outcome is asked).
    training_scored: Scored | None = None
    #: `training`, or `analysis`: the launches' own analyses (`analysed.analysis_overview`), their configurations
    #: placed on the training configurations they read.
    kind: str = "training"
    #: Of an analysis overview: each analysis experiment's value of the outcome at its checkpoint, and the checkpoint.
    experiment_values: Mapping[str, tuple[float | None, int | None]] = field(default_factory=dict)
    #: Of an analysis overview: each configuration's values along the checkpoints analysed, over its training runs
    #: (`analysed.AnalysedPoint`s).
    along: tuple[tuple, ...] = ()
    #: Of an analysis overview: each analysis experiment's training experiment and the checkpoint it analysed.
    sources: Mapping[str, tuple[str, int]] = field(default_factory=dict)
    #: The folder of each launch known here (by folder: its launch), to tell which checkpoint a value is the path of
    #: (`checkpoint_paths.checkpoint_of`).
    folders: Mapping[str, str] = field(default_factory=dict)
    #: The checkpoints each experiment was given that are known here (`checkpoint_paths.started_from`), by experiment.
    started_from: Mapping[str, tuple[StartedFrom, ...]] = field(default_factory=dict)
    #: Of an analysis overview: the training launches read, each with the file it was launched from and its number
    #: among that file's launches (the first 1).
    trained: tuple[tuple[str, str | None, int], ...] = ()
    #: Of an analysis mission: (how many of the training's configurations it read, of how many).
    training_read: tuple[int, int] | None = None
    #: Of an analysis overview: the quantity scored, the field read (None: its first), its entry (None: their mean).
    field: str | None = None
    part: str | None = None
    #: Of an analysis overview: what its analyses recorded (`presentation.AnalysisQuantity`), the most analyses first.
    quantities: tuple = ()

    def verdict(self, a: int, b: int) -> Verdict:
        """The verdict between any two of its configurations, by what they are scored by (`pair_verdict`)."""
        if self.scored is None:
            return Verdict(UNKNOWN)
        return pair_verdict(self.graph, self.runs, self.scored.outcome, a, b)


def launched_experiments(views: Sequence, only: Iterable[str] | None = None
                         ) -> tuple[dict[str, tuple[str, ...]], list[str]]:
    """Each of the launches `views`' experiments (graph ids, as its receipt records them), by launch; and what to
    know of those that record none. `only`: of them, those chosen (None: every one)."""
    from naavik.launcher.actions.file_and_launch_graph import experiment_node
    from naavik.launcher.services.receipt import recorded_experiments

    chosen = None if only is None else set(only)
    of_launch: dict[str, tuple[str, ...]] = {}
    problems = []
    for view in views:
        names = recorded_experiments(view.receipt)
        if not names:
            problems.append(f"{view.batch_id} was launched before receipts recorded its experiments' sessions: "
                            "it is not placed")
        its = tuple(experiment_node(view.batch_id, name) for name in names)
        of_launch[view.batch_id] = its if chosen is None else tuple(each for each in its if each in chosen)
    return of_launch, problems


def numbered(views: Sequence) -> dict[str, int | None]:
    """Each launch's number, as it is said beside the others (`views`, the first launched first): among its
    file's launches when they are all of one file (as that file's page numbers them), else among these."""
    if len({(view.repository, view.listed_file) for view in views}) > 1:
        return {view.batch_id: number for number, view in enumerate(views, 1)}
    return {view.batch_id: view.number for view in views}


def mission_compared(views: Sequence, *, fetched: str, outcome: Outcome | None = None,
                     reading: str = "mean_last_n", defaults="catalog", only: Iterable[str] | None = None) -> Compared:
    """The launches `views`' experiments compared (`compare_experiments`): what `mission_overview` is made of,
    for one who needs only that (a pair's verdict by the runs' own outcome)."""
    from naavik.launcher.services.batches import oldest_first

    views = oldest_first(view for view in views if view.receipt_path is not None)
    of_launch, _ = launched_experiments(views, only)
    return compare_experiments([experiment for names in of_launch.values() for experiment in names], views,
                               fetched=fetched, outcome=outcome, reading=reading, defaults=defaults)


def mission_overview(views: Sequence, *, fetched: str, outcome: Outcome | None = None,
                     reading: str = "mean_last_n", defaults="catalog", analysing: Sequence = (),
                     analysis: Any = None, only: Iterable[str] | None = None,
                     combines: Mapping | None = None, known: Sequence = ()) -> MissionOverview:
    """The overview of the launches `views` (`services.batches.BatchView`,
    with their last observations): their experiments' configurations, from
    their receipts, and their runs, read where they ran when that is here,
    else from their copies in `fetched` (a launch with neither is not here:
    its configurations placed, its runs not read): `compare_experiments`
    over all of them. `outcome`: what to score by (None: `default_outcome`
    of the metrics written, read by `reading`).
    `analysing`: launches (views) that may have analysed these launches'
    checkpoints (`analysed.analyses_of`; an analysis experiment of these
    launches' own is read as such too, never placed as a configuration);
    `analysis` (`analysed.AnalysisAsked`): score the configurations by that
    analysis outcome instead (`training_scored` keeps `outcome`'s).
    `only`: of the launches' experiments, those chosen (graph ids; None:
    every one): the launches may then be of any files (`numbered`).
    `known`: every launch known here, to tell which checkpoint of which
    launch an experiment started from (`MissionOverview.started_from`)."""
    from naavik.comparison.analysed import analyses_of, reading_at
    from naavik.launcher.services.batches import oldest_first

    views = oldest_first(view for view in views if view.receipt_path is not None)
    only = None if only is None else tuple(only)
    of_launch, problems = launched_experiments(views, only)
    numbers = numbered(views)
    compared = mission_compared(views, fetched=fetched, outcome=outcome, reading=reading, defaults=defaults,
                                only=only)
    graph, training, runs = compared.graph, compared.scored, compared.runs
    launches = [LaunchFacts(
        launch=view.batch_id, created=view.created, commit=commit_of(view.receipt),
        mission_file_version=view.mission_file_version, state=view.state,
        experiment_states=view.experiment_states,
        host=None if view.host is None else view.host.host,
        here=compared.here[view.batch_id], experiments=of_launch[view.batch_id],
        varied=varied(graph, of_launch[view.batch_id]), problems=compared.unread[view.batch_id],
        number=numbers[view.batch_id], version_number=view.version_number, file=view.listed_file) for view in views]
    found = analyses_of(graph, [view.batch_id for view in views], [*views, *analysing], fetched=fetched,
                        asked=analysis, combines=combines)
    shown, asked, over = training, None, runs
    if analysis is not None and found.asked is not None:
        asked, over = analysis, found.runs
        shown = scored(graph, over, Outcome(analysis.quantity, reading=reading_at(analysis.checkpoint),
                                            higher_is_better=analysis.higher_is_better))
    if shown is not None:
        launches = with_best_so_far(launches, graph, shown.outcome, _cumulated(launches, shown))
    folders = launch_folders([*views, *analysing, *known])
    return MissionOverview(
        launches=tuple(launches), graph=graph, tags=compared.tags, outcome=compared.outcome, scored=shown, runs=over,
        states=compared.states, statuses=compared.statuses,
        problems=tuple(problems) + compared.problems + found.problems, analyses=found, analysis=asked,
        training_scored=training, folders=folders,
        started_from=checkpoints_started_from(views, of_launch, folders))


def checkpoints_started_from(views: Sequence, of_launch: Mapping[str, Sequence[str]],
                             folders: Mapping[str, str]) -> dict[str, tuple[StartedFrom, ...]]:
    """The checkpoints each experiment of the launches `views` was given (`of_launch`: its experiments by launch;
    `folders`: the launches known, as `launch_folders` has them), by experiment; one given none is left out."""
    from naavik.comparison.effective import effective_configs
    from naavik.launcher.errors import HpcError
    from naavik.launcher.services.receipt import analysed_checkpoints

    found: dict[str, tuple[StartedFrom, ...]] = {}
    for view in views:
        try:
            configs = effective_configs(of_launch[view.batch_id], receipts_dir=receipts_dir_of(view))
        except HpcError:
            continue                    # what cannot be read of it is said where it is placed
        recorded = analysed_checkpoints(view.receipt)
        for config in configs:
            if started := started_from(config, folders, recorded.get(config.name)):
                found[config.experiment] = started
    return found


def with_best_so_far(launches: Sequence[LaunchFacts], graph: ConfigurationGraph, outcome: Outcome,
                     after: Iterable[Mapping[str, RunScore]]) -> list[LaunchFacts]:
    """`launches` (the first launched first), each with the best after it (`best_so_far`)."""
    return [replace(launch, best_so_far=best)
            for launch, best in zip(launches, best_so_far(graph, outcome, after))]


def _cumulated(launches: Sequence[LaunchFacts], made: Scored) -> Iterable[dict[str, RunScore]]:
    """After each launch, the readings of its experiments and those before."""
    readings = {run.experiment: run for run in made.runs}
    so_far: dict[str, RunScore] = {}
    for launch in launches:
        so_far.update({experiment: readings[experiment] for experiment in launch.experiments if experiment in readings})
        yield so_far


def commit_of(receipt: Mapping) -> str | None:
    """The commit a launch ran, as its receipt says it (None: it says none)."""
    commit = receipt.get("sha")
    return commit if isinstance(commit, str) and commit else None
