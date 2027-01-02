"""Experiments compared: any experiments, of any launches
(`compare_experiments`). Their configurations and what joins them
(`structure`), read from their launches' receipts; their runs, read where
each launch ran when that is here, else from its fetched copy; and the
configurations scored by an outcome over those runs (`outcome`).

A mission's overview is this over its launches' experiments
(`overview.mission_overview`); a comparison of chosen experiments, launches
or tags (`targets.experiments_of`) is this over those.

The answer is kept until something it was made from changes: a launch's
receipt, what its status says, a file of its runs, or (for a launch whose
receipt does not keep what its code filled in) the code whose defaults are
filled in (`KEPT` answers, the longest unasked forgotten first). Asked again unchanged, as a page does for every pair it compares,
nothing is read again."""

from __future__ import annotations

import threading
from collections import OrderedDict
from dataclasses import dataclass, field
from pathlib import Path
from types import MappingProxyType
from typing import Any, Iterable, Mapping, Sequence

from naavik.comparison.effective import is_analysis, parts_of
from naavik.comparison.outcome import UNKNOWN, Outcome, Run, Scored, Verdict, default_outcome, pair_verdict, run_state, scored
from naavik.comparison.structure import ConfigurationGraph, configuration_graph
from naavik.sorted_json import sorted_json

#: How many answers are kept.
KEPT = 8
#: A run's folders stamped by themselves alone, not by what is in them (`file_stamps.tree_stamp`): nothing
#: compared reads a checkpoint's files.
CLOSED = ("checkpoints",)

_kept: OrderedDict[tuple, "Compared"] = OrderedDict()
#: The experiments placed (`_Placed`), by what that is made from: not the outcome, nor the runs' points. An answer
#: by another outcome, or after its runs wrote more, places nothing again.
_kept_placed: OrderedDict[tuple, "_Placed"] = OrderedDict()
_keeping = threading.Lock()


@dataclass(frozen=True)
class _Placed:
    """The experiments as configurations: what of an answer is the same whatever it is scored by."""

    graph: ConfigurationGraph
    #: What could not be placed.
    problems: tuple[str, ...]
    #: Whether it is one to keep (not when a catalog took too long to read: it may be read next time).
    keep: bool


@dataclass(frozen=True)
class Compared:
    """`compare_experiments`' answer."""

    #: The experiments asked, in order.
    experiments: tuple[str, ...]
    #: Their configurations (an analysis among them is not placed: it is a value of what it analysed).
    graph: ConfigurationGraph
    #: Every metric their runs read here write, the most written first.
    tags: tuple[str, ...]
    #: The outcome scored by (the one asked; else `default_outcome`); None: no metric to score by.
    outcome: Outcome | None
    scored: Scored | None
    #: The runs `scored` is over, by experiment.
    runs: Mapping[str, Run] = field(default_factory=dict)
    #: Each run's state (`run_state`), by experiment.
    states: Mapping[str, str | None] = field(default_factory=dict)
    #: Each experiment's state as its launch's status says it (`timeout`, `cancelled`); None: not known.
    statuses: Mapping[str, str | None] = field(default_factory=dict)
    #: By launch: whether its runs' data is here (where it ran, or a fetched copy); else fetch it.
    here: Mapping[str, bool] = field(default_factory=dict)
    #: By launch: what of its runs could not be read.
    unread: Mapping[str, tuple[str, ...]] = field(default_factory=dict)
    problems: tuple[str, ...] = ()

    def verdict(self, a: int, b: int) -> Verdict:
        """The verdict between any two of the configurations (`pair_verdict`)."""
        if self.scored is None:
            return Verdict(UNKNOWN)
        return pair_verdict(self.graph, self.runs, self.scored.outcome, a, b)


def compare_experiments(experiments: Iterable[str], views: Sequence, *, fetched: str, outcome: Outcome | None = None,
                        reading: str = "mean_last_n", defaults="catalog",
                        files: Sequence[Any] = ()) -> Compared:
    """`experiments` (graph ids) compared. `views`: their launches (`services.batches.BatchView`, with their last
    observations; an experiment of a launch not among them is said in `problems` and left out; each launch given
    says whether its runs are here, `Compared.here`, with experiments asked or not). `fetched`: where
    fetched copies of launches are. `outcome`: what to score by (None: `default_outcome` of the metrics written,
    read by `reading`). `defaults`: as `config_comparison`'s. `files`: session files as written to place among
    the configurations, run or not (`structure.configuration_graph`'s)."""
    experiments, files = tuple(experiments), tuple(files)
    of_launch: dict[str, list[str]] = {}
    for experiment in experiments:
        of_launch.setdefault(parts_of(experiment)[0], []).append(experiment)
    views = [view for view in views if view.receipt_path is not None]
    key = placed_key = None
    if (keys := _made_from(experiments, views, fetched, outcome, reading, defaults)) is not None:
        # A file placed is what it says now: kept by its content.
        written = tuple((file.experiment, sorted_json(file.session, default=repr)) for file in files)
        key, placed_key = (*keys[0], written), (*keys[1], written)
        with _keeping:
            if (found := _kept.get(key)) is not None:
                _kept.move_to_end(key)
                return found
            placed = _kept_placed.get(placed_key)
            if placed is not None:
                _kept_placed.move_to_end(placed_key)
    else:
        placed = None
    if placed is None:
        placed = _placed(of_launch, views, defaults, files)
        if placed_key is not None and placed.keep:
            _keep(_kept_placed, placed_key, placed)
    made = _compared(experiments, of_launch, views, fetched, outcome, reading, placed)
    if key is not None and placed.keep:
        _keep(_kept, key, made)
    return made


def _keep(kept: OrderedDict, key: tuple, made) -> None:
    with _keeping:
        kept[key] = made
        kept.move_to_end(key)
        while len(kept) > KEPT:
            kept.popitem(last=False)


def launches_of(experiments: Iterable[str], *, receipts_dir: str | Path | None = None) -> list:
    """The launches of `experiments` whose receipts are here (`receipts_dir`; None: this machine's), as
    `compare_experiments` takes them: each as last observed (asking no host), the first launched first."""
    from naavik.launcher.services.batches import fill_last_observations, load_receipts, oldest_first
    from naavik.launcher.services.receipt import default_receipts_dir

    asked = {parts_of(experiment)[0] for experiment in experiments}
    views = [view for view in load_receipts(str(receipts_dir or default_receipts_dir())) if view.batch_id in asked]
    fill_last_observations(views)
    return oldest_first(views)


def _placed(of_launch, views, defaults, files=()) -> _Placed:
    """The launches' experiments asked, placed as configurations (`structure.configuration_graph`)."""
    from naavik.comparison.config import LaunchDefaults
    from naavik.comparison.effective import effective_configs
    from naavik.launcher.errors import HpcError

    problems = []
    configs = []
    for view in views:
        try:
            configs += effective_configs(of_launch.get(view.batch_id, ()), receipts_dir=receipts_dir_of(view))
        except HpcError as error:
            problems.append(f"{view.batch_id} is not placed: {error}")
    filled = LaunchDefaults() if defaults == "catalog" else defaults
    graph = configuration_graph([config for config in configs if not is_analysis(config)], defaults=filled,
                                files=files)
    return _Placed(graph, tuple(problems), not getattr(filled, "timed_out", False))


def _compared(experiments, of_launch, views, fetched, outcome, reading, placed: _Placed) -> Compared:
    """The answer: the experiments as `placed`, their runs read and scored by `outcome`."""
    graph = placed.graph
    problems = [f"{launch} is not among the launches known here: its experiments are left out"
                for launch in of_launch if launch not in {view.batch_id for view in views}]
    problems += placed.problems

    statuses: dict[str, str | None] = {}
    records: dict[str, Any] = {}
    here: dict[str, bool] = {}
    unread: dict[str, tuple[str, ...]] = {}
    for view in views:
        statuses.update(experiment_statuses(view, of_launch.get(view.batch_id, ())))
        here[view.batch_id], could_not = _read_runs(view, fetched, records)
        unread[view.batch_id] = tuple(could_not)
    states = {experiment: run_state(status) for experiment, status in statuses.items()}
    asked = {experiment for names in of_launch.values() for experiment in names}
    counts: dict[str, int] = {}
    for experiment, record in records.items():
        if experiment in asked:
            for tag in record.scalars:
                counts[tag] = counts.get(tag, 0) + 1
    tags = tuple(sorted(counts, key=lambda tag: (-counts[tag], tag)))
    outcome = outcome or default_outcome(tags, reading=reading)
    runs: dict[str, Run] = {}
    if outcome is not None:
        for view in views:
            for experiment in of_launch.get(view.batch_id, ()):
                record = records.get(experiment)
                points = None if not here[view.batch_id] else tuple(record.scalars.get(outcome.tag, ())) if record else ()
                runs[experiment] = Run(experiment, states.get(experiment), points)
    made = Compared(
        experiments=experiments, graph=graph, tags=tags, outcome=outcome,
        scored=None if outcome is None else scored(graph, runs, outcome), runs=MappingProxyType(runs),
        states=MappingProxyType(states), statuses=MappingProxyType(statuses), here=MappingProxyType(here),
        unread=MappingProxyType(unread), problems=tuple(problems) + graph.problems)
    return made


def _made_from(experiments, views, fetched, outcome, reading, defaults) -> tuple[tuple, tuple] | None:
    """What the answer is made from, to keep it by, and what of that its experiments are placed from (their
    receipts and their code: not the outcome, nor their runs or how they stand); None when that cannot be said
    (then nothing is kept)."""
    from naavik.components.isolated_project import code_state
    from naavik.file_stamps import stamp, tree_stamp
    from naavik.launcher.services.receipt import recorded_defaults
    from naavik.reporting.sessions import ReportError
    from naavik.reporting.sources import NotFetched, mission_sources

    if not (defaults is None or defaults == "catalog"):
        return None                        # defaults of the asker's own: nothing says when they change
    launches = []
    receipts = []
    code: dict[str, str] = {}
    for view in views:
        try:
            (source,) = mission_sources([view.receipt_path], fetched=fetched)
            runs = tree_stamp(source.path, closed=CLOSED)
        except NotFetched:
            runs = "not here"
        except ReportError:
            runs = None
        receipt = stamp(view.receipt_path)
        if receipt is None:
            return None
        launches.append((view.batch_id, tuple(receipt), view.state,
                         tuple((row.name, row.state) for row in view.rows or ()), runs))
        receipts.append((view.batch_id, tuple(receipt)))
        repository = view.receipt.get("repository") if isinstance(view.receipt, Mapping) else None
        # The code matters only to a launch whose receipt does not keep what its code filled in.
        asks_code = defaults == "catalog" and recorded_defaults(view.receipt) is None
        if asks_code and isinstance(repository, str) and repository not in code:
            state = code_state(repository) if Path(repository).is_dir() else "gone"
            if state is None:
                return None                # not a Git repository: nothing says when its code changes
            code[repository] = state
    coded = tuple(sorted(code.items()))
    return ((experiments, tuple(launches), str(fetched), outcome, reading, defaults, coded),
            (experiments, tuple(receipts), defaults, coded))


def forget() -> None:
    """Forget every answer kept."""
    with _keeping:
        _kept.clear()
        _kept_placed.clear()


# -- a launch's experiments: how they stand, and their runs ----------------------------------


def experiment_statuses(view: Any, experiments: Iterable[str]) -> dict[str, str | None]:
    """Each of a launch's `experiments` (full names) with its state as the launch's status (`view`) says it."""
    from naavik.launcher.services.status import is_task

    rows = {row.name: row.state for row in view.rows or () if is_task(row, view.receipt)}
    return {experiment: rows.get(experiment.split("/", 1)[1]) for experiment in experiments}


def receipts_dir_of(view) -> Path:
    """Where the receipt of the launch `view` is kept: its launch's receipts are read from there."""
    return Path(view.receipt_path).parent       # receipts are `<directory>/<launch>.json`


def _read_runs(view, fetched: str, records: dict) -> tuple[bool, list[str]]:
    """Read `view`'s runs into `records` (by experiment): whether they are here, and what could not be read."""
    from naavik.launcher.actions.file_and_launch_graph import experiment_node
    from naavik.reporting import discover_sessions
    from naavik.reporting.sessions import ReportError
    from naavik.reporting.sources import NotFetched, mission_sources

    try:
        (source,) = mission_sources([view.receipt_path], fetched=fetched)
    except NotFetched:
        return False, []
    except ReportError as error:
        return False, [f"its runs cannot be read: {error}"]
    try:
        discovery = discover_sessions(source.path)
    except ReportError as error:
        return True, [f"its runs cannot be read: {error}"]
    for record in discovery.sessions:
        if record.task is None:
            continue
        experiment = experiment_node(view.batch_id, record.task)
        earlier = records.get(experiment)
        if earlier is None or _last_time(record) >= _last_time(earlier):
            records[experiment] = record
    return True, []


def _last_time(record) -> float:
    return max((points[-1].wall_time for points in record.scalars.values() if points), default=0.0)
