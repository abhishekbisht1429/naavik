"""Analyses of a mission's launches' checkpoints, as values of its
configurations (the mission page's overview): each analysis mission that
read them (`source_missions`), what it recorded (its quantities), each
combination of its own settings it ran (an analysis configuration of its
own: its own seed left out), each configuration's values along training
(a point per checkpoint analysed: over its training seeds and the
analysis's own), and, for the one asked, a run per training experiment
to score the configurations by (`overview.scored`: a configuration's value
at its latest checkpoint analysed, or its best; two compared at the
latest checkpoint both have).

The values are `presentation.analysis_values`' (each analysis reduced over
its samples as its quantities declare, its newest repeat standing); an
entry of a family or tensor asked, else their mean."""

from __future__ import annotations

import json
import math
import statistics
import dataclasses
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Mapping, Sequence

from naavik.comparison.effective import EffectiveConfig
from naavik.comparison.overview import FINISHED, ConfigurationGraph, Run, Spread

#: Which checkpoint a configuration's value is at: its latest analysed, or its best.
CHECKPOINTS = ("latest", "best")


@dataclass(frozen=True)
class AnalysisAsked:
    """An outcome from analyses: `quantity` as the analyses of the mission
    file `file` recorded it, with their own settings `settings` (its own
    seed left out), its `entry` (of a family or tensor; None: their mean),
    read as `field` (`mean`, `min`, `max`, `last`; None: its role's first)
    at each configuration's `checkpoint` (`latest` or `best`)."""

    file: str | None
    quantity: str
    settings: Mapping[str, Any] = dataclasses.field(default_factory=dict)
    entry: str | None = None
    field: str | None = None
    checkpoint: str = "latest"
    higher_is_better: bool = True

    def __post_init__(self):
        if self.checkpoint not in CHECKPOINTS:
            raise ValueError(f"an analysis outcome's checkpoint is one of {', '.join(CHECKPOINTS)}; "
                             f"got {self.checkpoint!r}")


@dataclass(frozen=True)
class AnalysisEntry:
    """What may be asked of the analyses of one mission file: a quantity it
    recorded with one combination of its own settings, and how many of the
    configurations were analysed with it."""

    file: str | None
    quantity: str
    #: `scalar`, `family`, `tensor` or `summary`; its entries (a family's keys, a tensor's labels).
    kind: str
    entries: tuple[str, ...]
    #: `sample` or `progress`, and the fields it may be read as.
    role: str
    fields: tuple[str, ...]
    #: The analysis's own settings, by name (its own seed left out).
    settings: tuple[tuple[str, Any], ...]
    configurations: int


@dataclass(frozen=True)
class AnalysedPoint:
    """A configuration's value at one checkpoint (its training iteration): over its training seeds and the
    analysis's own seeds."""

    iteration: int
    value: Spread


@dataclass(frozen=True)
class Analysed:
    """One configuration as one analysis configuration (`entry`, of the quantity its mission shows) found it,
    along training; and the analysis experiments that did."""

    configuration: int
    entry: int
    points: tuple[AnalysedPoint, ...]
    analyses: tuple[str, ...]
    launches: tuple[str, ...]


@dataclass(frozen=True)
class AnalysisMission:
    """A mission file whose launches analysed these: its launches (the first first), those read here (the rest:
    fetch them), the launches each read, and the quantity `Analyses.analysed` shows of it."""

    file: str | None
    launches: tuple[str, ...]
    here: tuple[str, ...]
    reads: tuple[tuple[str, tuple[str, ...]], ...]
    quantity: str | None
    problems: tuple[str, ...] = ()


@dataclass(frozen=True)
class Analyses:
    """`analyses_of`'s answer."""

    missions: tuple[AnalysisMission, ...] = ()
    entries: tuple[AnalysisEntry, ...] = ()
    analysed: tuple[Analysed, ...] = ()
    #: The entry asked (None: none asked, or none such).
    asked: int | None = None
    #: The entry asked's runs (by training experiment), its points at the checkpoints analysed.
    runs: Mapping[str, Run] = dataclasses.field(default_factory=dict)
    problems: tuple[str, ...] = ()


def is_analysis(config: EffectiveConfig) -> bool:
    """Whether `config` runs an analysis session (`session_type: analysis`)."""
    session = config.session if isinstance(config.session, dict) else {}
    sessions = session.get("sessions")
    entry = sessions[0] if isinstance(sessions, list) and sessions and isinstance(sessions[0], dict) else session
    return str(entry.get("session_type", "training")).strip() == "analysis"


def _same(value: Any) -> Any:
    """A setting's value as two equal ones share it (1 and 1.0 alike)."""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    return value


def own_settings(settings: Mapping[str, Any], seeds: set[str] = frozenset()) -> tuple[tuple[str, Any], ...]:
    """An analysis's own settings, by name, its own seeds left out, in order."""
    return tuple(sorted((name, value) for name, value in settings.items() if name not in seeds))


def _key(settings: Sequence[tuple[str, Any]]) -> str:
    return json.dumps([(name, _same(value)) for name, value in settings], sort_keys=True, default=repr)


def analyses_of(graph: ConfigurationGraph, launches: Sequence[str], views: Sequence, *, fetched: str,
                asked: AnalysisAsked | None = None) -> Analyses:
    """The analyses of `launches` (whose experiments `graph` placed) among
    `views` (`BatchView`s; those whose `source_missions` name one of them),
    by mission file, read where they ran or from their copies in `fetched`;
    `asked`: the entry to give runs of (to score by)."""
    from naavik.launcher.actions.file_and_launch_graph import experiment_node
    from naavik.presentation import PresentationError, Selection, analysis_quantities, analysis_values
    from naavik.reporting.events import Point
    from naavik.reporting.sessions import ReportError
    from naavik.reporting.sources import NotFetched, mission_sources

    ours, placed = set(launches), set(graph.experiments)
    groups: dict[str | None, list[tuple[Any, tuple[str, ...]]]] = {}
    seen: set[str] = set()
    for view in sorted(views, key=lambda each: (each.created is None, each.created or datetime.min, each.batch_id)):
        reads = tuple(launch for launch in (view.source_missions or ()) if launch in ours)
        if reads and view.receipt_path is not None and view.batch_id not in seen:
            seen.add(view.batch_id)
            groups.setdefault(view.launched_file, []).append((view, reads))

    missions, entries, analysed, problems = [], [], [], []
    runs: dict[str, Run] = {}
    asked_index = None
    for file, members in groups.items():
        here, notes, receipts = [], [], []
        for view, _ in members:
            try:
                mission_sources([view.receipt_path], fetched=fetched)
                here.append(view.batch_id)
                receipts.append(str(view.receipt_path))
            except NotFetched:
                pass
            except ReportError as error:
                notes.append(f"{view.batch_id}: its analyses cannot be read: {error}")
        shown = None
        if here:
            selection = Selection(launches=tuple(receipts), fetched=fetched)
            try:
                found = analysis_quantities(selection)
            except PresentationError as error:
                notes.append(f"its analyses cannot be read: {error}")
                found = None
            if found is not None and found.quantities:
                seeds = {setting.name for setting in found.settings if setting.of == "analysis" and setting.seed}
                combos: dict[str, tuple[tuple[tuple[str, Any], ...], set[int]]] = {}
                for run in found.runs:
                    experiment = experiment_node(run.launch, run.experiment)
                    if experiment not in placed:
                        continue
                    for each in run.analysed_with or ():
                        own = own_settings(each.settings, seeds)
                        combos.setdefault(_key(own), (own, set()))[1].add(graph.node_of(experiment))
                    if not run.analysed_with:
                        combos.setdefault(_key(()), ((), set()))[1].add(graph.node_of(experiment))
                quantities = sorted(found.quantities, key=lambda quantity: (-quantity.analyses, quantity.name))
                order = sorted(combos, key=lambda key: (-len(combos[key][1]), key))
                index_of: dict[tuple[str, str], int] = {}
                for quantity in quantities:
                    for key in order:
                        own, nodes = combos[key]
                        index_of[(quantity.name, key)] = len(entries)
                        entries.append(AnalysisEntry(file, quantity.name, quantity.kind, tuple(quantity.entries),
                                                     quantity.role, tuple(quantity.fields), own, len(nodes)))
                mine = asked is not None and asked.file == file and any(
                    quantity.name == asked.quantity for quantity in quantities)
                shown = asked.quantity if mine else quantities[0].name
                if mine and (asked.quantity, _key(own_settings(asked.settings))) in index_of:
                    asked_index = index_of[(asked.quantity, _key(own_settings(asked.settings)))]
                try:
                    values = analysis_values(selection, shown, field=asked.field if mine else None,
                                             entry=asked.entry if mine else None)
                except PresentationError as error:
                    notes.append(f"its {shown} cannot be read: {error}")
                    values = None
                if values is not None:
                    made, asked_runs = _placed(graph, values.cells, seeds, placed, experiment_node,
                                               {key: index_of[(shown, key)] for key in order},
                                               _key(own_settings(asked.settings)) if mine else None)
                    analysed += made
                    for experiment, points in asked_runs.items():
                        runs[experiment] = Run(experiment, FINISHED, tuple(
                            Point(step=iteration, value=value, wall_time=0.0) for iteration, value in points))
        missions.append(AnalysisMission(
            file=file, launches=tuple(view.batch_id for view, _ in members), here=tuple(here),
            reads=tuple((view.batch_id, reads) for view, reads in members), quantity=shown, problems=tuple(notes)))
        problems += [f"{file or 'an analysis mission'}: {note}" for note in notes]
    return Analyses(tuple(missions), tuple(entries), tuple(analysed), asked_index, runs, tuple(problems))


def _placed(graph, cells, seeds, placed, experiment_node, entry_of: Mapping[str, int], asked: str | None):
    """`cells` (`AnalysisCell`s) as each configuration's values along training, by analysis configuration; and the
    `asked` analysis configuration's points by training experiment (each checkpoint's value: over its analyses)."""
    by_analysis: dict[tuple, list[float]] = {}           # (own, node, checkpoint, experiment, session) -> its entries
    made_by: dict[tuple, tuple[set, set]] = {}
    for cell in cells:
        if cell.value is None or not math.isfinite(cell.value):
            continue
        experiment = experiment_node(cell.launch, cell.experiment)
        own = _key(own_settings(cell.settings, seeds))
        if experiment not in placed or own not in entry_of:
            continue
        node = graph.node_of(experiment)
        by_analysis.setdefault((own, node, cell.checkpoint, experiment, cell.session_id), []).append(cell.value)
        analyses, launches = made_by.setdefault((own, node), (set(), set()))
        analyses.add(experiment_node(cell.analysis_launch, cell.analysis_experiment))
        launches.add(cell.analysis_launch)
    at_point: dict[tuple, list[float]] = {}
    of_run: dict[tuple, list[float]] = {}
    for (own, node, checkpoint, experiment, _), values in by_analysis.items():
        value = statistics.fmean(values)                  # an analysis's entries: their mean
        at_point.setdefault((own, node, checkpoint), []).append(value)
        if own == asked:
            of_run.setdefault((experiment, checkpoint), []).append(value)
    points: dict[tuple, list[AnalysedPoint]] = {}
    for (own, node, checkpoint), values in sorted(at_point.items(), key=lambda item: item[0][2]):
        points.setdefault((own, node), []).append(AnalysedPoint(checkpoint, Spread.of(values)))
    made = tuple(Analysed(node, entry_of[own], tuple(found), tuple(sorted(made_by[(own, node)][0])),
                          tuple(sorted(made_by[(own, node)][1])))
                 for (own, node), found in sorted(points.items(), key=lambda item: (item[0][1], entry_of[item[0][0]])))
    runs: dict[str, list[tuple[int, float]]] = {}
    for (experiment, checkpoint), values in sorted(of_run.items(), key=lambda item: item[0][1]):
        runs.setdefault(experiment, []).append((checkpoint, statistics.fmean(values)))
    return made, runs
