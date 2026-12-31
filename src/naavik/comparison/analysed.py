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

import logging
import math
import statistics
import dataclasses
from dataclasses import dataclass
from typing import Any, Mapping, Sequence

from naavik.comparison.effective import EffectiveConfig, is_analysis
from naavik.comparison.outcome import (
    FINISHED, Outcome, Run, Spread, configuration_score, higher_is_better, ranked, run_scores)
from naavik.comparison.structure import ConfigurationGraph
from naavik.comparison.checkpoint_paths import launch_folders
from naavik.reporting.config_paths import same_value
from naavik.reporting.summary import ABSENT
from naavik.comparison.settings_apart import Version, settings_apart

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
    #: Those of its settings that name it among its mission's entries (`settings_apart`: what varies within a
    #: version), and its version (an index into its mission's `versions`; None: its mission has one).
    named: tuple[tuple[str, Any], ...] = ()
    version: int | None = None
    #: How the quantity is combined over an analysis's batches (`presentation.AnalysisQuantity.combine`): the value
    #: it is read as when no field is asked. None: nothing says one, and a configuration is not scored by it.
    combine: str | None = None


@dataclass(frozen=True)
class AnalysedPoint:
    """A configuration's value at one checkpoint (its training iteration): over its training seeds and the
    analysis's own seeds."""

    iteration: int
    value: Spread


@dataclass(frozen=True)
class Analysed:
    """One configuration as one analysis configuration (`entry`, of the quantity its mission shows) found it,
    along training; and the analysis experiments that did. And its score by them, as an outcome from analyses scores
    it (each training run at its checkpoint, the latest analysed or the best as asked, then over the runs), whatever
    the page is scored by."""

    configuration: int
    entry: int
    points: tuple[AnalysedPoint, ...]
    analyses: tuple[str, ...]
    launches: tuple[str, ...]
    score: Spread | None = None
    #: The checkpoint (its training iteration) `score` is read at; None: its runs' are not one.
    iteration: int | None = None
    #: Its place by `score` among the configurations its entry analysed, 1 the best.
    rank: int | None = None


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
    #: The versions of its analyses (`settings_apart`: what its code, config and the leaves it has fix), in the
    #: order first met; none when it has one.
    versions: tuple[Version, ...] = ()
    #: The analysis session files its analyses of `quantity` ran, by name (none: not known, or a launch that ran one
    #: names none): what a results page is of.
    files: tuple[str, ...] = ()
    #: Each of `launches`' number among the file's (`BatchView.number`; None: not numbered).
    numbers: tuple[int | None, ...] = ()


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


def quantity_order(quantity) -> tuple:
    """The order analyses' quantities are offered in, the first an outcome by default: those with one value per
    analysis (no entries to pick from) first, then those the most analyses recorded, then by name."""
    return (bool(quantity.entries), -quantity.analyses, quantity.name)


def own_settings(settings: Mapping[str, Any], seeds: set[str] = frozenset()) -> tuple[tuple[str, Any], ...]:
    """An analysis's own settings, by name, its own seeds left out, in order."""
    return tuple(sorted((name, value) for name, value in settings.items() if name not in seeds))


def _key(settings: Sequence[tuple[str, Any]]) -> str:
    return same_value(settings)


def _asked_key(settings: Mapping[str, Any], combos: Mapping[str, tuple]) -> str:
    """The key of the combination of an analysis's own settings `settings` asks for: by all its settings, or by
    those it has (a setting a session lacks, `ABSENT`, left out of either), when that tells one combination."""
    key = _key(own_settings(settings))
    if key in combos:
        return key
    had = lambda pairs: _key([(name, value) for name, value in pairs  # noqa: E731
                              if not (isinstance(value, str) and value == ABSENT)])
    wanted = had(own_settings(settings))
    matching = [each for each in combos if had(combos[each][0]) == wanted]
    return matching[0] if len(matching) == 1 else key


def scoring(quantity) -> bool:
    """Whether a quantity's combine strategy gives one value per analysis (what a configuration is scored by)."""
    from naavik.quantities import REDUCING_COMBINES

    return quantity.combine in REDUCING_COMBINES


def analyses_of(graph: ConfigurationGraph, launches: Sequence[str], views: Sequence, *, fetched: str,
                asked: AnalysisAsked | None = None, combines: Mapping | None = None) -> Analyses:
    """The analyses of `launches` (whose experiments `graph` placed) among
    `views` (`BatchView`s; those whose `source_missions` name one of them),
    by mission file, read where they ran or from their copies in `fetched`;
    `asked`: the entry to give runs of (to score by); `combines`: the
    combine strategies chosen where results are shown
    (`presentation.analyses.Combines`). Unasked, a mission's analyses are
    shown by the first quantity whose strategy gives a value per analysis:
    by none when no quantity has one."""
    from naavik.launcher.actions.file_and_launch_graph import experiment_node
    from naavik.launcher.services.batches import oldest_first
    from naavik.presentation import CombineNotChosen, PresentationError, Selection, analysis_quantities, analysis_values
    from naavik.reporting.events import Point
    from naavik.reporting.sessions import ReportError
    from naavik.reporting.sources import NotFetched, mission_sources

    ours, placed = set(launches), set(graph.experiments)
    groups: dict[str | None, list[tuple[Any, tuple[str, ...]]]] = {}
    seen: set[str] = set()
    for view in oldest_first(views):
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
        shown, versions, files = None, (), ()
        if here:
            # One analysis mission's data that cannot be read takes back what it added and says so; the page stands.
            kept = (len(entries), len(analysed), dict(runs), asked_index)
            try:
                selection = Selection(launches=tuple(receipts), fetched=fetched)
                try:
                    found = analysis_quantities(selection, combines=combines)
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
                    quantities = sorted((each for each in found.quantities if each.kind != "table"), key=quantity_order)
                    # What names each combination: what varies within a version; and each one's version.
                    apart = settings_apart([dict(combos[key][0]) for key in combos])
                    told = {key: (apart.named_in(dict(combos[key][0])), apart.version_of[index])
                            for index, key in enumerate(combos)}
                    versions = apart.versions
                    order = sorted(combos, key=lambda key: (-len(combos[key][1]), key))
                    index_of: dict[tuple[str, str], int] = {}
                    for quantity in quantities:
                        for key in order:
                            own, nodes = combos[key]
                            index_of[(quantity.name, key)] = len(entries)
                            entries.append(AnalysisEntry(file, quantity.name, quantity.kind, tuple(quantity.entries),
                                                         quantity.role, tuple(quantity.fields), own, len(nodes),
                                                         named=told[key][0], version=told[key][1],
                                                         combine=quantity.combine))
                    mine = asked is not None and asked.file == file and any(
                        quantity.name == asked.quantity for quantity in quantities)
                    shown = asked.quantity if mine else next((each.name for each in quantities if scoring(each)), None)
                    asked_key = _asked_key(asked.settings, combos) if mine else None
                    if mine and (asked.quantity, asked_key) in index_of:
                        asked_index = index_of[(asked.quantity, asked_key)]
                    values = None
                    try:
                        if shown is not None:
                            values = analysis_values(selection, shown, field=asked.field if mine else None,
                                                     entry=asked.entry if mine else None, combines=combines)
                    except CombineNotChosen as error:
                        notes.append(f"not scored by it: {error}")
                    except PresentationError as error:
                        notes.append(f"its {shown} cannot be read: {error}")
                    if values is not None:
                        files = tuple(sorted({cell.file for cell in values.cells if cell.file}))
                        made, runs_of = _placed(graph, values.cells, seeds, placed, experiment_node,
                                                {key: index_of[(shown, key)] for key in order}, Point)
                        outcome = Outcome(shown, reading=reading_at("latest" if asked is None else asked.checkpoint),
                                          higher_is_better=asked.higher_is_better if mine else higher_is_better(shown))
                        analysed += _with_scores(graph, made, runs_of, outcome)
                        runs.update(runs_of.get(index_of.get((shown, asked_key)), {}))
            except Exception as error:  # noqa: BLE001 (its data is anyone's: any failure reading it is said, not raised)
                del entries[kept[0]:], analysed[kept[1]:]
                runs.clear()
                runs.update(kept[2])
                asked_index, shown, versions, files = kept[3], None, (), ()
                notes.append(f"its analyses cannot be read: {type(error).__name__}: {error}")
                logging.getLogger(__name__).warning("the analyses of %s cannot be read", file, exc_info=True)
        missions.append(AnalysisMission(
            file=file, launches=tuple(view.batch_id for view, _ in members), here=tuple(here),
            reads=tuple((view.batch_id, reads) for view, reads in members), quantity=shown, problems=tuple(notes),
            versions=versions, files=files, numbers=tuple(view.number for view, _ in members)))
        problems += [f"{file or 'an analysis mission'}: {note}" for note in notes]
    return Analyses(tuple(missions), tuple(entries), tuple(analysed), asked_index, runs, tuple(problems))


def reading_at(checkpoint: str) -> str:
    """How a run whose points are its checkpoints analysed is read at its `latest` or its `best` (`Outcome.reading`)."""
    return "last" if checkpoint == "latest" else "best"


def _with_scores(graph, analysed: Sequence[Analysed], runs_of: Mapping[int, Mapping[str, Run]],
                 outcome: Outcome) -> list[Analysed]:
    """`analysed`, each scored by `outcome` over its entry's runs (`runs_of`, by training experiment), and ranked
    among its entry's."""
    made: dict[tuple[int, int], Analysed] = {}
    for entry in dict.fromkeys(item.entry for item in analysed):
        readings = run_scores(graph, runs_of.get(entry, {}), outcome)
        mine = [item for item in analysed if item.entry == entry]
        scores = [configuration_score(graph.nodes[item.configuration], readings) for item in mine]
        for place, index in enumerate(ranked(scores, outcome), 1):
            node = mine[index].configuration
            at = {readings[experiment].value_step for experiment in graph.nodes[node].experiments} - {None}
            made[(entry, node)] = dataclasses.replace(mine[index], score=scores[index], rank=place,
                                                      iteration=at.pop() if len(at) == 1 else None)
    return [made.get((item.entry, item.configuration), item) for item in analysed]


def along_checkpoints(graph, runs: Mapping[str, Run]) -> tuple[tuple[AnalysedPoint, ...], ...]:
    """Each configuration of an analysis mission's `graph` along training: at each checkpoint analysed, over its
    training runs (`runs`: a run per training run, a point per checkpoint)."""
    made = []
    for node in graph.nodes:
        at: dict[int, list[float]] = {}
        for experiment in node.experiments:
            for point in (runs[experiment].points or ()) if experiment in runs else ():
                at.setdefault(point.step, []).append(point.value)
        made.append(tuple(AnalysedPoint(iteration, Spread.of(values)) for iteration, values in sorted(at.items())))
    return tuple(made)


def _placed(graph, cells, seeds, placed, experiment_node, entry_of: Mapping[str, int], Point):
    """`cells` (`AnalysisCell`s) as each configuration's values along training, by analysis configuration; and each
    analysis configuration's (its entry's) runs by training experiment (each checkpoint's value: over its analyses)."""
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
        of_run.setdefault((entry_of[own], experiment, checkpoint), []).append(value)
    points: dict[tuple, list[AnalysedPoint]] = {}
    for (own, node, checkpoint), values in sorted(at_point.items(), key=lambda item: item[0][2]):
        points.setdefault((own, node), []).append(AnalysedPoint(checkpoint, Spread.of(values)))
    made = tuple(Analysed(node, entry_of[own], tuple(found), tuple(sorted(made_by[(own, node)][0])),
                          tuple(sorted(made_by[(own, node)][1])))
                 for (own, node), found in sorted(points.items(), key=lambda item: (item[0][1], entry_of[item[0][0]])))
    along: dict[tuple[int, str], list] = {}
    for (entry, experiment, checkpoint), values in sorted(of_run.items(), key=lambda item: item[0][2]):
        along.setdefault((entry, experiment), []).append(
            Point(step=checkpoint, value=statistics.fmean(values), wall_time=0.0))
    runs: dict[int, dict[str, Run]] = {}
    for (entry, experiment), found in along.items():
        runs.setdefault(entry, {})[experiment] = Run(experiment, FINISHED, tuple(found))
    return made, runs


# -- an analysis mission's own page -----------------------------------------------------------------


def analysis_graph(training: ConfigurationGraph, own: ConfigurationGraph, read: Mapping[str, str]) -> ConfigurationGraph:
    """The analysis configurations: each of the analyses' own configurations (`own`, theirs apart from what
    they analysed: `configuration_graph(..., apart_checkpoints=True)`) on each training configuration it read
    (of `training`; `read`: each analysis experiment's training experiment). A starting point is a pair: a
    training session file as written and an analysis session file as written (and one for each training
    starting point no analysis read: not analysed, no experiment); its level the training's and its own
    changes; linked to those it differs from least, the training's settings (`sources`) and its own alike."""
    import numpy as np

    from naavik.comparison.config import Fact, value_key
    from naavik.comparison.effective import LAUNCH
    from naavik.comparison.structure import Configuration, Start, linked

    problems = list(training.problems) + list(own.problems)
    placed = set(training.experiments)
    pairs: dict[tuple[int, int], list[str]] = {}
    unplaced = []
    for experiment in own.experiments:
        trained = read.get(experiment)
        if trained is None or trained not in placed:
            unplaced.append(experiment)
            continue
        pairs.setdefault((training.node_of(trained), own.node_of(experiment)), []).append(experiment)
    if unplaced:
        problems.append(f"{len(unplaced)} analysis experiment{'s are' if len(unplaced) > 1 else ' is'} not placed: "
                        "what it analysed is not known here (its run not here, or not run)")
    if not own.starts:
        return ConfigurationGraph(experiments=(), seeds=(), facts=(), common=(), shared=(), starts=(), nodes=(),
                                  links=(), problems=tuple(problems))
    keys = list(pairs)
    start_keys = sorted({(training.nodes[t].start, own.nodes[o].start) for t, o in keys})
    read_starts = {start for start, _ in start_keys}
    start_keys += [(index, 0) for index in range(len(training.starts)) if index not in read_starts]
    start_keys.sort()
    start_node = {}
    for index, (t_start, o_start) in enumerate(start_keys):
        key = (training.starts[t_start].node, own.starts[o_start].node)
        if key not in pairs:
            pairs[key] = []
            keys.append(key)
        start_node[index] = keys.index(key)
    start_index = {key: index for index, key in enumerate(start_keys)}
    width = len(training.facts)

    def values_of(facts, side):
        return [Fact(fact.component, fact.path, tuple(fact.values[key[side]] for key in keys)) for fact in facts]

    every = values_of(training.facts, 0) + values_of(own.facts, 1)
    of_training = [True] * width + [False] * len(own.facts)
    written = [training.starts[t].written + own.starts[o].written for t, o in start_keys]
    node_start = [start_index[(training.nodes[t].start, own.nodes[o].start)] for t, o in keys]
    kept = [index for index, fact in enumerate(every)
            if len({value_key(value) for value in fact.values}
                   | {value_key(values[index]) for values in written}) > 1]
    renumber = {old: new for new, old in enumerate(kept)}
    facts = [every[index] for index in kept]
    dropped = [index for index in range(len(every)) if index not in renumber]
    shared = values_of(training.shared, 0) + values_of(own.shared, 1) + [every[index] for index in dropped]
    shared_sources = [True] * len(training.shared) + [False] * len(own.shared) + [of_training[index] for index in dropped]

    codes: dict[str, int] = {}

    def code(value) -> int:
        return codes.setdefault(value_key(value), len(codes))

    def filled(value) -> bool:
        return value.present and value.origin is not None and value.origin.kind == LAUNCH and value.origin.as_written is None

    count, columns = len(keys), len(facts)
    matrix = np.array([[code(fact.values[node]) for fact in facts] for node in range(count)], dtype=np.int64).reshape(count, columns)
    written_matrix = np.array([[code(written[node_start[node]][index]) for index in kept] for node in range(count)],
                              dtype=np.int64).reshape(count, columns)
    launch_filled = np.array([[filled(fact.values[node]) for fact in facts] for node in range(count)], dtype=bool).reshape(count, columns)
    hollow = np.array([not pairs[key] for key in keys], dtype=bool)
    start_of = np.array(node_start, dtype=np.int64)
    level = np.array([training.nodes[t].level + own.nodes[o].level - 1 for t, o in keys], dtype=np.int64)
    links, parents = linked(matrix, written_matrix, launch_filled, hollow, start_of, level, start_node)

    nodes = tuple(Configuration(
        experiments=tuple(pairs[(t, o)]), start=node_start[index], level=int(level[index]),
        changes=tuple(renumber[change] for change in (*training.nodes[t].changes, *(width + each for each in own.nodes[o].changes))
                      if change in renumber),
        parent=parents[index]) for index, (t, o) in enumerate(keys))
    starts = tuple(Start(
        session_file=own.starts[o].session_file, commit=own.starts[o].commit, version=own.starts[o].version,
        node=start_node[index], written=tuple(written[index][old] for old in kept),
        source=training.starts[t].session_file, source_version=training.starts[t].version)
        for index, (t, o) in enumerate(start_keys))
    common = tuple(len({value_key(start.written[index]) for start in starts}) <= 1 for index in range(columns))
    experiments = tuple(experiment for experiment in own.experiments if experiment not in set(unplaced))
    seed_of = dict(zip(own.experiments, own.seeds))
    return ConfigurationGraph(
        experiments=experiments, seeds=tuple(seed_of[experiment] for experiment in experiments), facts=tuple(facts),
        common=common, shared=tuple(shared), starts=starts, nodes=nodes, links=links,
        defaults_filled=training.defaults_filled and own.defaults_filled, problems=tuple(problems),
        sources=tuple(of_training[index] for index in kept), shared_sources=tuple(shared_sources))


def analysis_overview(views: Sequence, *, fetched: str, training_views: Sequence = (), quantity: str | None = None,
                      field: str | None = None, part: str | None = None, checkpoint: str = "latest",
                      higher_is_better: bool | None = None, defaults="catalog", only=None,
                      combines: Mapping | None = None):
    """The overview of an analysis mission's launches `views` (`BatchView`s): their analysis configurations
    placed on the training configurations they read (`analysis_graph`; the training launches among
    `training_views`), scored by `quantity` (None: of those whose combine strategy gives a value per analysis,
    the one most analyses recorded; none of them: not scored) read as `field` (None: by its combine strategy,
    as it is recorded or chosen in `combines`) of `part`,
    at each configuration's `checkpoint` (`latest` analysed, or `best`): a run per training run read, its
    values along the checkpoints analysed (over the analysis's own seeds and repeats). What each analysed is
    known from its run's record: an analysis whose run is not here (fetch it) is not placed. `only`: of the
    launches' experiments, those chosen (`overview.launched_experiments`)."""
    from naavik.comparison import parts_of
    from naavik.comparison.effective import effective_configs
    from naavik.comparison.outcome import higher_is_better as as_named, run_state, scored
    from naavik.comparison.experiments import experiment_statuses, receipts_dir_of
    from naavik.comparison.overview import (
        LaunchFacts, MissionOverview, checkpoints_started_from, commit_of, launched_experiments, numbered,
        with_best_so_far)
    from naavik.comparison.structure import configuration_graph, varied
    from naavik.launcher.actions.file_and_launch_graph import experiment_node
    from naavik.launcher.errors import HpcError
    from naavik.launcher.services.batches import oldest_first
    from naavik.launcher.services.receipt import recorded_experiments
    from naavik.presentation import CombineNotChosen, PresentationError, Selection, analysis_quantities, analysis_values
    from naavik.presentation.selecting import settings_of
    from naavik.reporting.events import Point
    from naavik.reporting.sessions import ReportError
    from naavik.reporting.sources import NotFetched, mission_sources

    if checkpoint not in CHECKPOINTS:
        raise ValueError(f"an analysis outcome's checkpoint is one of {', '.join(CHECKPOINTS)}; got {checkpoint!r}")
    views = oldest_first(view for view in views if view.receipt_path is not None)
    problems: list[str] = []
    of_launch, _ = launched_experiments(views, only)
    placed = {experiment for names in of_launch.values() for experiment in names}
    numbers = numbered(views)
    configs = []
    for view in views:
        try:
            configs += effective_configs(of_launch[view.batch_id], receipts_dir=receipts_dir_of(view))
        except HpcError as error:
            problems.append(f"{view.batch_id} is not placed: {error}")
    own = configuration_graph(configs, defaults=defaults, apart_checkpoints=True)

    here, receipts, notes = set(), [], {}
    for view in views:
        try:
            mission_sources([view.receipt_path], fetched=fetched)
            here.add(view.batch_id)
            receipts.append(str(view.receipt_path))
        except NotFetched:
            pass
        except ReportError as error:
            notes[view.batch_id] = [f"its runs cannot be read: {error}"]
    selection = Selection(launches=tuple(receipts), fetched=fetched)
    read: dict[str, str] = {}
    checkpoints: dict[str, int] = {}
    quantities = []
    if receipts:
        try:
            for analysed in settings_of(selection)[2]:
                if analysed.launch is None or analysed.experiment is None:
                    continue
                experiment = experiment_node(analysed.launch, analysed.experiment)
                if experiment not in placed:
                    continue                                   # not one of those chosen
                read[experiment] = experiment_node(*analysed.trained)
                checkpoints[experiment] = analysed.checkpoint
            quantities = sorted((each for each in analysis_quantities(selection, combines=combines).quantities
                                 if each.kind != "table"), key=quantity_order)
        except PresentationError as error:
            problems.append(f"the analyses cannot be read: {error}")

    trained_ids = sorted({parts_of(value)[0] for value in read.values()})
    by_id = {view.batch_id: view for view in training_views if view.receipt_path is not None}
    trained = tuple((launch, by_id[launch].launched_file if launch in by_id else None,
                     (by_id[launch].number if launch in by_id else None) or 0)
                    for launch in trained_ids)
    t_configs = []
    # Every launch of the training files read, so the training configurations it did not read stand too.
    files = {by_id[launch].launched_file for launch in trained_ids if launch in by_id} - {None}
    placed = [launch for launch, view in by_id.items() if launch in trained_ids or view.launched_file in files]
    for launch in [launch for launch in trained_ids if launch not in by_id]:
        problems.append(f"{launch}, whose checkpoints were analysed, is not known here: its configurations are not placed")
    for view in oldest_first(by_id[launch] for launch in placed):
        launch = view.batch_id
        try:
            t_configs += effective_configs([experiment_node(launch, name) for name in recorded_experiments(view.receipt)],
                                           receipts_dir=receipts_dir_of(view))
        except HpcError as error:
            problems.append(f"{launch} is not placed: {error}")
    training = configuration_graph([config for config in t_configs if not is_analysis(config)], defaults=defaults)
    graph = analysis_graph(training, own, read)
    known = set(training.experiments)
    training_read = (len({training.node_of(trained) for trained in read.values() if trained in known}), len(training.nodes))

    tags = tuple(each.name for each in quantities)
    name = quantity if quantity in tags else next((each.name for each in quantities if scoring(each)), None)
    outcome = runs = None
    values: dict[str, tuple[float | None, int | None]] = {}
    if name is not None:
        wanted = next(each for each in quantities if each.name == name)
        outcome = Outcome(name, reading=reading_at(checkpoint),
                          higher_is_better=higher_is_better if higher_is_better is not None else as_named(name))
        try:
            found = analysis_values(selection, name, field=field, entry=part, combines=combines)
        except CombineNotChosen as error:
            problems.append(f"not scored by it: {error}")
            found = None
        except PresentationError as error:
            problems.append(f"its {name} cannot be read: {error}")
            found = None
        cells = [] if found is None else found.cells
        runs = _analysis_runs(graph, cells, read, experiment_node, values, Point)
        values = {experiment: (value, checkpoints.get(experiment)) for experiment, (value, _) in values.items()}
        field = field if found is None else found.field

    statuses: dict[str, str | None] = {}
    launches = []
    for view in views:
        statuses.update(experiment_statuses(view, of_launch[view.batch_id]))
        launches.append(LaunchFacts(
            launch=view.batch_id, created=view.created, commit=commit_of(view.receipt),
            mission_file_version=view.mission_file_version, state=view.state, experiment_states=view.experiment_states,
            host=None if view.host is None else view.host.host, here=view.batch_id in here,
            experiments=of_launch[view.batch_id], varied=varied(graph, of_launch[view.batch_id]),
            problems=tuple(notes.get(view.batch_id, ())), number=numbers[view.batch_id],
            version_number=view.version_number, file=view.listed_file))
    shown = None if outcome is None else scored(graph, runs or {}, outcome)
    if shown is not None:
        # After each launch, a training run stands at the latest checkpoint analysed by then.
        order_of = {launch.launch: place for place, launch in enumerate(launches)}
        launches = with_best_so_far(launches, graph, outcome, (run_scores(graph, _analysis_runs(
            graph, [cell for cell in cells if order_of.get(cell.analysis_launch, len(launches)) <= place], read,
            experiment_node, {}, Point), outcome) for place in range(len(launches))))
    folders = launch_folders([*views, *training_views])
    return MissionOverview(
        launches=tuple(launches), graph=graph, tags=tags, outcome=outcome, scored=shown, runs=runs or {},
        along=along_checkpoints(graph, runs or {}),
        states={experiment: run_state(status) for experiment, status in statuses.items()}, statuses=statuses,
        problems=tuple(problems) + graph.problems, kind="analysis", experiment_values=values, training_read=training_read,
        sources={experiment: (read[experiment], checkpoints[experiment]) for experiment in graph.experiments
                 if experiment in read},
        trained=trained, field=field, part=part, quantities=tuple(quantities),
        folders=folders, started_from=checkpoints_started_from(views, of_launch, folders))


def _analysis_runs(graph, cells, read, experiment_node, values: dict, Point) -> dict:
    """A run per training run each configuration read: its values along the checkpoints analysed (each over the
    analysis sessions of it: their entries' mean, then theirs), as one of its analysis experiments (the one of its
    latest checkpoint); its other analysis experiments with no points (read, not scored). `values`: each analysis
    experiment's value at its checkpoint, filled."""
    placed = set(graph.experiments)
    by_session: dict[tuple, list[float]] = {}
    for cell in cells:
        if cell.value is None or not math.isfinite(cell.value):
            continue
        experiment = experiment_node(cell.analysis_launch, cell.analysis_experiment)
        if experiment not in placed:
            continue
        by_session.setdefault((experiment, cell.session_id, cell.checkpoint), []).append(cell.value)
    of_experiment: dict[str, list[float]] = {}
    curve: dict[tuple[int, str], dict[int, list[float]]] = {}
    newest: dict[tuple[int, str], tuple[int, str]] = {}
    for (experiment, _, checkpoint), found in by_session.items():
        value = statistics.fmean(found)
        of_experiment.setdefault(experiment, []).append(value)
        key = (graph.node_of(experiment), read[experiment])
        curve.setdefault(key, {}).setdefault(checkpoint, []).append(value)
        newest[key] = max(newest.get(key, (checkpoint, experiment)), (checkpoint, experiment))
    for experiment, found in of_experiment.items():
        values[experiment] = (statistics.fmean(found), None)
    runs = {experiment: Run(experiment, FINISHED, ()) for experiment in of_experiment}
    for key, along in curve.items():
        stands = newest[key][1]
        runs[stands] = Run(stands, FINISHED, tuple(Point(step=checkpoint, value=statistics.fmean(found), wall_time=0.0)
                                                   for checkpoint, found in sorted(along.items())))
    return runs


@dataclass(frozen=True)
class RecordedQuantity:
    """What analyses recorded of one quantity, over some of their experiments: its kind, role and fields, its value
    (`field`: by its combine strategy; a family's or tensor's entries: their mean) at each checkpoint analysed,
    and for one with entries each entry's (the first `ENTRIES_SHOWN`) at each checkpoint. A quantity nothing says
    how to combine has no value per analysis: `field` is None and it has no points."""

    name: str
    kind: str
    role: str
    fields: tuple[str, ...]
    entries: int
    field: str | None
    #: (the checkpoint's training iteration, the value: over the analyses of it).
    points: tuple[tuple[int, float], ...]
    #: Of a quantity with entries: (its entry, its value at each of `iterations`; None: none there).
    grid: tuple[tuple[str, tuple[float | None, ...]], ...] = ()
    iterations: tuple[int, ...] = ()
    problem: str | None = None


#: The entries of a family or tensor `recorded` gives at each checkpoint (the first of them).
ENTRIES_SHOWN = 16


def recorded(views: Sequence, experiments: Sequence[str], *, fetched: str,
             combines: Mapping | None = None) -> tuple[RecordedQuantity, ...]:
    """Everything the analysis experiments `experiments` of the launches `views` recorded, a quantity each
    (`RecordedQuantity`), the quantities the most analyses recorded first. Read where they ran or from their copies
    in `fetched`; nothing when none is here. `combines`: the combine strategies chosen where results are shown."""
    from naavik.launcher.actions.file_and_launch_graph import experiment_node
    from naavik.presentation import CombineNotChosen, PresentationError, Selection, analysis_quantities, analysis_values
    from naavik.reporting.sessions import ReportError
    from naavik.reporting.sources import NotFetched, mission_sources

    wanted = set(experiments)
    receipts = []
    for view in views:
        if view.receipt_path is None:
            continue
        try:
            mission_sources([view.receipt_path], fetched=fetched)
            receipts.append(str(view.receipt_path))
        except (NotFetched, ReportError):
            continue
    if not receipts:
        return ()
    selection = Selection(launches=tuple(receipts), fetched=fetched)
    try:
        quantities = sorted((each for each in analysis_quantities(selection, combines=combines).quantities
                             if each.kind != "table"), key=quantity_order)
    except PresentationError:
        return ()
    made = []
    for quantity in quantities:
        field = quantity.combine if scoring(quantity) else None
        try:
            cells = analysis_values(selection, quantity.name, combines=combines).cells
        except CombineNotChosen:
            made.append(RecordedQuantity(quantity.name, quantity.kind, quantity.role, tuple(quantity.fields),
                                         len(quantity.entries), None, ()))
            continue
        except PresentationError as error:
            made.append(RecordedQuantity(quantity.name, quantity.kind, quantity.role, tuple(quantity.fields),
                                         len(quantity.entries), field, (), problem=str(error)))
            continue
        by_entry: dict[tuple, dict[str, list[float]]] = {}       # (entry, checkpoint) -> session -> values
        for cell in cells:
            if cell.value is None or not math.isfinite(cell.value):
                continue
            if experiment_node(cell.analysis_launch, cell.analysis_experiment) not in wanted:
                continue
            by_entry.setdefault((cell.entry, cell.checkpoint), {}).setdefault(cell.session_id, []).append(cell.value)
        at: dict[tuple, float] = {key: statistics.fmean(statistics.fmean(values) for values in sessions.values())
                                  for key, sessions in by_entry.items()}
        iterations = tuple(sorted({checkpoint for _, checkpoint in at}))
        points = tuple((iteration, statistics.fmean(value for (_, checkpoint), value in at.items() if checkpoint == iteration))
                       for iteration in iterations)
        labels = [entry for entry in dict.fromkeys(entry for entry, _ in at) if entry is not None][:ENTRIES_SHOWN]
        grid = tuple((str(entry), tuple(at.get((entry, iteration)) for iteration in iterations)) for entry in labels)
        made.append(RecordedQuantity(quantity.name, quantity.kind, quantity.role, tuple(quantity.fields),
                                     len(quantity.entries), field, points, grid, iterations))
    return tuple(made)
