"""A mission's launches seen at once (the mission page's overview): every
configuration their experiments ran (`same_configuration`, across
launches), placed by the settings it changed from its session file as
written, joined to the configurations it differs from least; each scored
by an outcome (a metric, how it is read, which way is better) over its runs.

The structure comes from the settings alone (`configuration_graph`): a
starting point per session file as written (each version of it: one per
content, in the order first launched), each configuration's level (1 and
how many settings it changed from its own starting point, counted from the
values, whatever set them), the configuration it grew from, and the links:
each configuration is linked to those it differs from least (all of them on
a tie), a difference counting each setting apart and the session file as
one, however many of its values differ. The outcome sets only what is on it
(`scored`): each configuration's score over its finished runs, each link's
verdict (better past twice its noise, about equal, or one run a side;
runs of unequal length compared at the step both reached), the best, and
the path to it from a starting point (fewest links, each better; of those
the one whose smallest gain is largest; when no scored configurations join
it to one, the fewest links through any, said to pass unscored ones)."""

from __future__ import annotations

import json
import math
import re
import statistics
from collections import deque
from dataclasses import dataclass, field, replace
from datetime import datetime
from typing import Any, Iterable, Mapping, Sequence

from naavik.comparison.config import (
    SEEDS, ConfigComparison, Fact, Value, _as_written_key, config_comparison, same_configuration)
from naavik.comparison.effective import CHECKPOINT, LAUNCH, EffectiveConfig, written_session_files
from naavik.comparison.checkpoint_paths import launch_folders

#: How a run's points of the outcome's metric are read (`reporting`'s fields):
#: its last point, its best, the mean of its last `Outcome.last_n`.
READINGS = ("last", "best", "mean_last_n")
#: The points `mean_last_n` reads.
LAST_N = 5
#: How a run stands (`run_state`): its record says it ended well, it is
#: running, it stopped part way (interrupted, preempted or cancelled: it can
#: be resumed), it has not started, it failed.
FINISHED, RUNNING, STOPPED, QUEUED, FAILED = "finished", "running", "stopped", "queued", "failed"
#: A link's kinds: one setting apart, the session file apart (one step,
#: however many of its values differ), several steps at once.
SETTING, FILE, SEVERAL = "setting", "file", "several"
#: A link's verdicts: one side better by more than twice the difference's
#: noise; about equal; one run on a side (no noise to measure, the better
#: mean said); not known (a side has no finished run with the metric).
BETTER, ABOUT, ONE_RUN, UNKNOWN = "better", "about", "one_run", "unknown"


# -- the structure ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Start:
    """A starting point: a session file as written (with its includes) at
    the commit a launch ran; one per content, so a file edited between
    launches has one per version."""

    session_file: str
    #: The commit of the first launch that ran it.
    commit: str | None
    #: Its version among its file's starting points, from 1 in the order first launched.
    version: int
    #: Its configuration (`ConfigurationGraph.nodes`): the one that ran it as
    #: written, else one no experiment ran (its `experiments` empty).
    node: int
    #: Each of `ConfigurationGraph.facts`' values as the file writes it.
    written: tuple[Value, ...]
    #: Of an analysis graph (`analysed.analysis_graph`): the training's session file the analyses read, and its version.
    source: str | None = None
    source_version: int | None = None


@dataclass(frozen=True)
class Configuration:
    """Experiments of the same configuration but the seed, from every launch
    (`same_configuration`); or a starting point no experiment ran (none)."""

    experiments: tuple[str, ...]
    #: Its starting point (`ConfigurationGraph.starts`): of the session files
    #: its experiments ran, the one it changed fewest settings of.
    start: int
    #: 1 and how many settings it changed from its starting point.
    level: int
    #: Those settings (`ConfigurationGraph.facts`, by index).
    changes: tuple[int, ...]
    #: The configuration it grew from: of its starting point's at a lower
    #: level, the one it differs from least (the highest level, then the first
    #: on a tie); None for a starting point's own.
    parent: int | None


@dataclass(frozen=True)
class Link:
    """Two configurations (`a` < `b`), one of them among those the other differs from least."""

    a: int
    b: int
    #: The settings they differ in (`ConfigurationGraph.facts`, by index), but
    #: those where their session files as written differ (`file`).
    settings: tuple[int, ...]
    #: Where their session files as written differ and so do they: one step, however many.
    file: tuple[int, ...]

    @property
    def steps(self) -> int:
        return len(self.settings) + (1 if self.file else 0)

    @property
    def kind(self) -> str:
        return SEVERAL if self.steps > 1 else FILE if self.file else SETTING


@dataclass(frozen=True)
class ConfigurationGraph:
    """`configuration_graph`'s answer."""

    #: Every experiment placed, in the order given (those whose session is not
    #: known are left out, said in `problems`).
    experiments: tuple[str, ...]
    #: Each one's seed (`SEEDS`), in that order (None: it has none).
    seeds: tuple[Any, ...]
    #: The settings whose values differ between the configurations or the
    #: starting points, each with every configuration's value (`nodes`' order).
    facts: tuple[Fact, ...]
    #: Of `facts`, whether every starting point writes the same value (the
    #: session files agree on it; some recipe changed it).
    common: tuple[bool, ...]
    #: The settings every configuration and starting point shares (each with every configuration's value).
    shared: tuple[Fact, ...]
    starts: tuple[Start, ...]
    nodes: tuple[Configuration, ...]
    links: tuple[Link, ...]
    #: Whether every component's defaults are filled in (`config_comparison`).
    defaults_filled: bool = False
    problems: tuple[str, ...] = ()
    #: Of `facts`, whether each is a setting of the training the analyses read (an analysis graph,
    #: `analysed.analysis_graph`); empty: none is.
    sources: tuple[bool, ...] = ()
    #: Of `shared`, the same.
    shared_sources: tuple[bool, ...] = ()

    def node_of(self, experiment: str) -> int:
        """The configuration of `experiment`."""
        return self._nodes_by_experiment[experiment]

    @property
    def _nodes_by_experiment(self) -> dict[str, int]:
        found = self.__dict__.get("_by_experiment")
        if found is None:
            found = {experiment: index for index, node in enumerate(self.nodes) for experiment in node.experiments}
            object.__setattr__(self, "_by_experiment", found)
        return found


def configuration_graph(configs: Sequence[EffectiveConfig], *, defaults="catalog",
                        apart_checkpoints: bool = False) -> ConfigurationGraph:
    """The configurations `configs` (experiments, the first launched first)
    ran, placed by the settings each changed from its session file as
    written and linked as the module says. `defaults`: as `config_comparison`'s.
    `apart_checkpoints`: the checkpoint each one was given (a `from_mission`'s)
    does not tell configurations apart (analyses: what each analysed is its own matter)."""
    import numpy as np

    configs = list(configs)
    written_of = written_session_files(configs)
    files: dict[str, EffectiveConfig] = {}
    for config, written in zip(configs, written_of):
        if written is not None:
            files.setdefault(written.experiment, written)
    found = config_comparison([*configs, *files.values()], defaults=defaults)
    problems = list(found.problems)
    position = {experiment: index for index, experiment in enumerate(found.experiments)}
    placed = [config for config in configs if config.experiment in position]
    experiment_columns = [position[config.experiment] for config in placed]

    every = [fact for fact in (*found.varying, *found.shared)
             if not (apart_checkpoints and any(value.origin is not None and value.origin.kind == CHECKPOINT
                                               for value in fact.values))]
    seed_fact = next((fact for fact in every if (fact.component, fact.path) in SEEDS), None)
    facts = [fact for fact in every if (fact.component, fact.path) not in SEEDS]

    # The starting points: a file's content as written, once each.
    start_of_file: dict[str, int] = {}
    starts_found: list[tuple[str, EffectiveConfig]] = []          # (content, a written file of it)
    by_content: dict[str, int] = {}
    for written in files.values():
        if written.experiment not in position:
            problems.append(f"{written.session_file} as written at {(written.commit or '?')[:12]} does not read: "
                            "configurations are placed without it")
            continue
        content = json.dumps(written.session, sort_keys=True, default=repr)
        if content not in by_content:
            by_content[content] = len(starts_found)
            starts_found.append((content, written))
        start_of_file[written.experiment] = by_content[content]
    start_of_config = {config.experiment: start_of_file.get(written.experiment) if written is not None else None
                       for config, written in zip(configs, written_of)}
    for config in placed:
        if start_of_config[config.experiment] is None:
            problems.append(f"{config.experiment}: its session file as written cannot be read; it is placed "
                            "by its own values")

    # The configurations of the experiments.
    sliced = ConfigComparison(
        experiments=tuple(config.experiment for config in placed), components=(),
        varying=tuple(Fact(fact.component, fact.path, tuple(fact.values[column] for column in experiment_columns))
                      for fact in every), shared=())
    groups = same_configuration(sliced)
    member_column = {config.experiment: column for config, column in zip(placed, experiment_columns)}

    def key(value: Value) -> str:
        return _as_written_key(value)

    def filled_at_launch(value: Value) -> bool:
        origin = value.origin
        return value.present and origin is not None and origin.kind == LAUNCH and origin.as_written is None

    written_columns = [position[written.experiment] for _, written in starts_found]

    def changes_from(column: int, start: int) -> list[int]:
        made = []
        for index, fact in enumerate(facts):
            value = fact.values[column]
            if filled_at_launch(value):
                continue
            if key(value) != key(fact.values[written_columns[start]]):
                made.append(index)
        return made

    raw_nodes: list[dict] = []           # experiments, start, changes, column of its values
    for group in groups:
        column = member_column[group[0]]
        candidates = sorted({start_of_config[member] for member in group if start_of_config[member] is not None})
        if candidates:
            choices = [(len(changes := changes_from(column, start)), start, changes) for start in candidates]
            _, start, changes = min(choices, key=lambda choice: (choice[0], choice[1]))
        else:
            start, changes = None, []
        raw_nodes.append({"experiments": tuple(group), "start": start, "changes": changes, "column": column})
    # A starting point no experiment ran as written.
    start_node: dict[int, int] = {}
    for index, node in enumerate(raw_nodes):
        if node["start"] is not None and not node["changes"]:
            start_node.setdefault(node["start"], index)
    for start in range(len(starts_found)):
        if start not in start_node:
            start_node[start] = len(raw_nodes)
            raw_nodes.append({"experiments": (), "start": start, "changes": [], "column": written_columns[start]})
    # A configuration whose file could not be read starts from the first starting point (or its own).
    for index, node in enumerate(raw_nodes):
        if node["start"] is None:
            if starts_found:
                node["start"] = 0
                node["changes"] = changes_from(node["column"], 0)
            else:
                starts_found.append((f"own:{index}", None))
                written_columns.append(node["column"])
                start_node[len(starts_found) - 1] = index
                node["start"] = len(starts_found) - 1

    # The facts that differ between configurations or starting points, by node.
    columns = [node["column"] for node in raw_nodes]
    varying_index, kept, shared = [], [], []
    for index, fact in enumerate(facts):
        values = tuple(fact.values[column] for column in columns)
        keys = {key(value) for value in values} | {key(fact.values[column]) for column in written_columns}
        if len(keys) > 1:
            varying_index.append(index)
            kept.append(Fact(fact.component, fact.path, values))
        else:
            shared.append(Fact(fact.component, fact.path, values))
    renumber = {old: new for new, old in enumerate(varying_index)}

    count, width = len(raw_nodes), len(kept)
    codes: dict[str, int] = {}

    def code(value: Value) -> int:
        return codes.setdefault(key(value), len(codes))

    full = [facts[old] for old in varying_index]
    matrix = np.array([[code(fact.values[column]) for fact in full] for column in columns],
                      dtype=np.int64).reshape(count, width)
    written_matrix = np.array([[code(fact.values[column]) for fact in full]
                               for column in (written_columns[node["start"]] for node in raw_nodes)],
                              dtype=np.int64).reshape(count, width)
    launch_filled = np.array([[filled_at_launch(fact.values[column]) for fact in full] for column in columns],
                             dtype=bool).reshape(count, width)
    hollow = np.array([not node["experiments"] for node in raw_nodes], dtype=bool)
    start_of = np.array([node["start"] for node in raw_nodes], dtype=np.int64)
    level = np.array([1 + len(node["changes"]) for node in raw_nodes], dtype=np.int64)

    links, parents = _linked(matrix, written_matrix, launch_filled, hollow, start_of, level, start_node)

    nodes = tuple(Configuration(node["experiments"], node["start"], int(level[index]),
                                tuple(renumber[change] for change in node["changes"] if change in renumber),
                                parents[index])
                  for index, node in enumerate(raw_nodes))
    versions: dict[str, int] = {}
    starts = []
    for index, (_, written) in enumerate(starts_found):
        if written is None:
            starts.append(Start(session_file="(not known)", commit=None, version=1, node=start_node[index],
                                written=tuple(facts[old].values[written_columns[index]] for old in varying_index)))
            continue
        versions[written.session_file] = versions.get(written.session_file, 0) + 1
        starts.append(Start(written.session_file, written.commit, versions[written.session_file], start_node[index],
                            tuple(facts[old].values[written_columns[index]] for old in varying_index)))
    common = tuple(len({key(start.written[index]) for start in starts}) <= 1 for index in range(width))
    seeds = tuple(None if seed_fact is None or not seed_fact.values[member_column[config.experiment]].present
                  else seed_fact.values[member_column[config.experiment]].value for config in placed)
    return ConfigurationGraph(
        experiments=tuple(config.experiment for config in placed), seeds=seeds, facts=tuple(kept), common=common,
        shared=tuple(shared), starts=tuple(starts), nodes=nodes, links=links,
        defaults_filled=found.defaults_filled, problems=tuple(problems))


def _linked(matrix, written_matrix, launch_filled, hollow, start_of, level, start_node: Mapping[int, int]):
    """Each node's links to those it differs from least, and its parent (`ConfigurationGraph`): `matrix` each
    node's value of every fact (codes, a row each), `written_matrix` its starting point's as written,
    `launch_filled` where a launch filled a value in, `hollow` the nodes no experiment ran, `start_of` and
    `level` each one's, `start_node` each starting point's node."""
    import numpy as np

    count = len(matrix)
    links: dict[tuple[int, int], Link] = {}
    parents: list[int | None] = []
    for x in range(count):
        differ = matrix != matrix[x]
        # A starting point no experiment ran is not apart from one in what a launch filled in.
        differ &= ~((hollow[:, None] & launch_filled[x][None, :]) | (hollow[x] & launch_filled))
        files_apart = written_matrix != written_matrix[x]
        steps = (differ & ~files_apart).sum(axis=1) + (differ & files_apart).any(axis=1)
        steps[x] = np.iinfo(np.int64).max
        if count > 1:
            least = steps.min()
            for y in np.flatnonzero(steps == least):
                a, b = sorted((x, int(y)))
                if (a, b) not in links:
                    row, apart = differ[y], files_apart[y]
                    links[(a, b)] = Link(a, b, tuple(int(i) for i in np.flatnonzero(row & ~apart)),
                                         tuple(int(i) for i in np.flatnonzero(row & apart)))
        if start_node.get(int(start_of[x])) == x:
            parents.append(None)
            continue
        below = np.flatnonzero((start_of == start_of[x]) & (level < level[x]))
        if below.size == 0:
            parents.append(start_node.get(int(start_of[x])))
            continue
        parents.append(int(min(below, key=lambda y: (steps[y], -level[y], y))))
    return tuple(links[pair] for pair in sorted(links)), parents


# -- the outcome -----------------------------------------------------------------------------


@dataclass(frozen=True)
class Outcome:
    """What a run is scored by: a metric (`tag`), how its points are read
    (`READINGS`), and which way is better."""

    tag: str
    reading: str = "mean_last_n"
    higher_is_better: bool = True
    last_n: int = LAST_N

    def __post_init__(self):
        if self.reading not in READINGS:
            raise ValueError(f"a reading is one of {', '.join(READINGS)}; got {self.reading!r}")
        if isinstance(self.last_n, bool) or not isinstance(self.last_n, int) or self.last_n <= 0:
            raise ValueError(f"last_n must be a positive integer; got {self.last_n!r}")

    def read(self, points: Sequence, upto: int | None = None) -> float | None:
        """The reading of `points` (each with `step` and `value`, by step), of
        those up to step `upto` (None: all); None when none is finite."""
        return self.read_at(points, upto)[0]

    def read_at(self, points: Sequence, upto: int | None = None) -> tuple[float | None, int | None]:
        """`read`'s reading and the step it is of: the last point's (`last`;
        `mean_last_n`: the last of the points it averages), the best one's
        (`best`: the first to reach it); (None, None) when none is finite."""
        kept = [point for point in points if (upto is None or point.step <= upto) and math.isfinite(point.value)]
        if not kept:
            return None, None
        if self.reading == "last":
            return kept[-1].value, kept[-1].step
        if self.reading == "best":
            best = (max if self.higher_is_better else min)(kept, key=lambda point: point.value)
            return best.value, best.step
        tail = kept[-self.last_n:]
        return sum(point.value for point in tail) / len(tail), tail[-1].step

    def better(self, value: float, than: float) -> bool:
        return value > than if self.higher_is_better else value < than


#: What a lower value of is better: words a name has anywhere in it, and those a part of it ends with (`err`,
#: `grad_norm`; not `interrupted`, `normalized_acc`).
_LOWER_ANYWHERE = ("loss", "error", "perplexity", "distance")
_LOWER_ENDING = ("err", "norm")


def higher_is_better(name: str) -> bool:
    """Whether a higher value of `name` (a metric's tag, a quantity an analysis recorded) is better, as its name
    suggests: lower for a loss, an error, a perplexity, a distance or a norm. The one guess every outcome starts
    with; who asks may say otherwise."""
    name = name.lower()
    return not (any(word in name for word in _LOWER_ANYWHERE)
                or any(part.endswith(_LOWER_ENDING) for part in re.split(r"[^a-z]+", name)))


def default_outcome(tags: Sequence[str], *, reading: str = "mean_last_n") -> Outcome | None:
    """An outcome to start with, of `tags` (the most written first): a
    validation metric (val, eval, test) when there is one, an accuracy before
    a loss; which way is better as its name suggests (`higher_is_better`). None for no tag."""
    if not tags:
        return None

    def rank(tag: str) -> tuple:
        name = tag.lower()
        held_out = any(word in name for word in ("val", "eval", "test"))
        kind = 0 if "acc" in name else 1 if "loss" in name else 2
        return (not held_out, kind)

    tag = min(tags, key=rank)
    return Outcome(tag, reading=reading, higher_is_better=higher_is_better(tag))


def experiment_statuses(view: Any, experiments: Iterable[str]) -> dict[str, str | None]:
    """Each of a launch's `experiments` (full names) with its state as the launch's status (`view`) says it."""
    from naavik.launcher.services.status import is_task

    rows = {row.name: row.state for row in view.rows or () if is_task(row, view.receipt)}
    return {experiment: rows.get(experiment.split("/", 1)[1]) for experiment in experiments}


def run_state(state: str | None) -> str | None:
    """How a run stands (`FINISHED` ... `FAILED`) from its row's state
    (`services.status`); None when not known."""
    if state is None:
        return None
    if state == "done":
        return FINISHED
    if state == "running":
        return RUNNING
    from naavik.launcher.services.status import STOPPED_STATES, ended_failing

    if state in STOPPED_STATES:
        return STOPPED
    if ended_failing(state):
        return FAILED
    return QUEUED


@dataclass(frozen=True)
class Run:
    """One experiment's run: how it stands (`run_state`; None: not known,
    scored as finished when it has the metric) and its points of the
    outcome's metric by step (None: its data is not here)."""

    experiment: str
    state: str | None
    points: tuple | None


@dataclass(frozen=True)
class Spread:
    """Values over runs: their mean, sample standard deviation (None for one), count."""

    mean: float
    std: float | None
    n: int

    @classmethod
    def of(cls, values: Sequence[float]) -> "Spread | None":
        if not values:
            return None
        return cls(statistics.fmean(values), statistics.stdev(values) if len(values) > 1 else None, len(values))


@dataclass(frozen=True)
class RunScore:
    experiment: str
    state: str | None
    #: Its reading (to where it got); None: no point of the metric, or its data is not here.
    value: float | None
    #: Its last point's step.
    last_step: int | None
    #: The step its reading is of (`Outcome.read_at`): its best point's when read by the best; scored by an
    #: analysis, the iteration of the checkpoint whose value it is. None: no reading.
    value_step: int | None = None


@dataclass(frozen=True)
class ConfigurationScore:
    """A configuration's score: over its finished runs (None: none with the
    metric); its running and stopped runs so far, apart; how many failed,
    and how many are not read (not here)."""

    score: Spread | None
    so_far: Spread | None
    failed: int
    unread: int


@dataclass(frozen=True)
class Verdict:
    """Two configurations' (a link's: its ends): the difference of their scores (`b`'s
    less `a`'s, at `step`: the step both reached, None when their runs
    ended at one), its noise (the standard error of the difference; None
    with one run a side), and the better one (`BETTER`: past twice the
    noise; `ONE_RUN`: by the means)."""

    verdict: str
    difference: float | None = None
    noise: float | None = None
    step: int | None = None
    better: int | None = None


def configuration_keys(graph: ConfigurationGraph) -> tuple[str, ...]:
    """Each configuration's key (`graph.nodes`' order), to name it by in a link: the same while launches are added
    (from its starting point's file and version and the settings it changed from it, with their values as written);
    two alike (none should be) told apart by a count."""
    import hashlib

    made: list[str] = []
    seen: dict[str, int] = {}
    for index, node in enumerate(graph.nodes):
        start = graph.starts[node.start]
        changed = sorted([graph.facts[fact].address, _as_written_key(graph.facts[fact].values[index])] for fact in node.changes)
        key = hashlib.sha1(json.dumps([start.session_file, start.version, changed]).encode()).hexdigest()[:12]
        seen[key] = seen.get(key, 0) + 1
        made.append(key if seen[key] == 1 else f"{key}-{seen[key]}")
    return tuple(made)


@dataclass(frozen=True)
class Scored:
    """`scored`'s answer: the outcome, each run's reading (in
    `ConfigurationGraph.experiments`' order), each configuration's score, each
    link's verdict, the best configuration and the path to it."""

    outcome: Outcome
    runs: tuple[RunScore, ...]
    nodes: tuple[ConfigurationScore, ...]
    links: tuple[Verdict, ...]
    #: The best score with a finished run (ties: more runs, then the first).
    best: int | None
    #: Configurations from a starting point to the best, and the links between them; empty: none.
    path: tuple[int, ...] = ()
    path_links: tuple[int, ...] = ()
    #: Every step of the path is better (else it is the shortest anyway, with its worse steps).
    path_improves: bool = True
    #: Every configuration on the path has a score (else none such joins the best: the shortest through any).
    path_scored: bool = True
    #: What to know of the path, when there is a best: why there is none, or that it passes unscored configurations.
    path_note: str | None = None
    #: The configurations with a finished run's score, the best first (by the same rule as `best`).
    ranking: tuple[int, ...] = ()


def scored(graph: ConfigurationGraph, runs: Mapping[str, Run], outcome: Outcome) -> Scored:
    """`graph` scored by `outcome` over `runs` (by experiment; one not given: not read)."""
    by_experiment = run_scores(graph, runs, outcome)
    nodes = []
    for node in graph.nodes:
        mine = [by_experiment[experiment] for experiment in node.experiments]
        nodes.append(ConfigurationScore(
            score=configuration_score(node, by_experiment),
            so_far=Spread.of([run.value for run in mine if run.state in (RUNNING, STOPPED) and run.value is not None]),
            failed=sum(run.state == FAILED for run in mine),
            unread=sum(experiment not in runs or runs[experiment].points is None for experiment in node.experiments)))

    links = tuple(pair_verdict(graph, runs, outcome, link.a, link.b) for link in graph.links)
    ranking = ranked([node.score for node in nodes], outcome)
    best = ranking[0] if ranking else None
    made = Scored(outcome, tuple(by_experiment[experiment] for experiment in graph.experiments), tuple(nodes), links,
                  best, ranking=ranking)
    if best is None:
        return made
    return _with_path(made, graph)


def run_scores(graph: ConfigurationGraph, runs: Mapping[str, Run], outcome: Outcome) -> dict[str, RunScore]:
    """Each of `graph`'s experiments' reading of `outcome` (`runs` by experiment; one not given: not read)."""
    made = {}
    for experiment in graph.experiments:
        run = runs.get(experiment)
        points = None if run is None or run.points is None else [
            point for point in run.points if math.isfinite(point.value)]
        value, value_step = (None, None) if not points else outcome.read_at(points)
        made[experiment] = RunScore(experiment, None if run is None else run.state, value,
                                    None if not points else points[-1].step, value_step)
    return made


def configuration_score(node: Configuration, runs: Mapping[str, RunScore]) -> Spread | None:
    """A configuration's score: over those of its runs (one not in `runs`: left out) that finished with the metric."""
    mine = [runs[experiment] for experiment in node.experiments if experiment in runs]
    return Spread.of([run.value for run in mine if run.state in (FINISHED, None) and run.value is not None])


def ranked(scores: Sequence[Spread | None], outcome: Outcome) -> tuple[int, ...]:
    """The places of `scores` (None: none, left out), the best first (ties: more runs, then the first)."""
    sign = -1 if outcome.higher_is_better else 1
    return tuple(sorted((index for index, score in enumerate(scores) if score is not None),
                        key=lambda index: (sign * scores[index].mean, -scores[index].n, index)))


@dataclass(frozen=True)
class BestSoFar:
    """The best configuration by what some launches found, its score's mean, and by how much that is better than
    the best before (None: no better, or none before)."""

    configuration: int
    value: float
    gain: float | None


def best_so_far(graph: ConfigurationGraph, outcome: Outcome,
                after: Iterable[Mapping[str, RunScore]]) -> tuple[BestSoFar | None, ...]:
    """The best after each launch, by the rule of `Scored.best`: `after`, each launch's and those before it's
    readings by experiment. None: none scored yet."""
    made: list[BestSoFar | None] = []
    before: float | None = None
    for runs in after:
        scores = [configuration_score(node, runs) for node in graph.nodes]
        first = next(iter(ranked(scores, outcome)), None)
        if first is None:
            made.append(None)
            continue
        value = scores[first].mean
        gain = abs(value - before) if before is not None and outcome.better(value, before) else None
        made.append(BestSoFar(first, value, gain))
        before = value
    return tuple(made)


def pair_verdict(graph: ConfigurationGraph, runs: Mapping[str, Run], outcome: Outcome, a: int, b: int) -> Verdict:
    """The verdict between any two configurations of `graph`, linked or not (a link's is this): `b`'s less `a`'s,
    over their finished runs with the metric, at the step all of them reached."""
    def finished(node: Configuration) -> list[Run]:
        found = (runs[experiment] for experiment in node.experiments if experiment in runs)
        return [run for run in found if run.state in (FINISHED, None)
                and any(math.isfinite(point.value) for point in run.points or ())]

    return _verdict(a, b, finished(graph.nodes[a]), finished(graph.nodes[b]), outcome)


def _verdict(first_node: int, second_node: int, a: list[Run], b: list[Run], outcome: Outcome) -> Verdict:
    if not a or not b:
        return Verdict(UNKNOWN)

    def finite(run: Run) -> list:
        return [point for point in run.points if math.isfinite(point.value)]

    ends = [finite(run)[-1].step for run in (*a, *b)]
    step = min(ends) if len(set(ends)) > 1 else None
    left = [value for run in a if (value := outcome.read(finite(run), step)) is not None]
    right = [value for run in b if (value := outcome.read(finite(run), step)) is not None]
    if not left or not right:
        return Verdict(UNKNOWN, step=step)
    first, second = Spread.of(left), Spread.of(right)
    difference = second.mean - first.mean
    better = None if difference == 0 else (second_node if outcome.better(second.mean, first.mean) else first_node)
    if first.std is None or second.std is None:
        return Verdict(ONE_RUN, difference, None, step, better)
    noise = math.sqrt(first.std ** 2 / first.n + second.std ** 2 / second.n)
    if difference != 0 and abs(difference) > 2 * noise:
        return Verdict(BETTER, difference, noise, step, better)
    return Verdict(ABOUT, difference, noise, step, None)


def _with_path(made: Scored, graph: ConfigurationGraph) -> Scored:
    """`made` with the path to its best (see the module)."""
    best = made.best
    starts = {start.node for start in graph.starts}
    if best in starts:
        return replace(made, path=(best,))
    neighbours: dict[int, list[tuple[int, int]]] = {}
    for index, link in enumerate(graph.links):
        neighbours.setdefault(link.a, []).append((link.b, index))
        neighbours.setdefault(link.b, []).append((link.a, index))

    def through(node: int) -> bool:
        return node == best or made.nodes[node].score is not None

    distance = {best: 0}
    queue = deque([best])
    while queue:
        node = queue.popleft()
        for other, _ in neighbours.get(node, ()):
            if other not in distance and (through(other) or other in starts):
                distance[other] = distance[node] + 1
                if through(other):
                    queue.append(other)
    reached = [start for start in sorted(starts) if start in distance]
    if not reached:
        return _through_any(made, best, starts, neighbours)
    shortest = min(distance[start] for start in reached)
    sign = 1 if made.outcome.higher_is_better else -1

    def gain(node: int, other: int, link: int) -> float | None:
        verdict = made.links[link]
        if verdict.difference is None:
            return None
        return sign * verdict.difference * (1 if graph.links[link].b == other else -1)

    def walk(improving: bool):
        """For each node, the largest smallest gain on to the best along shortest links, and the next step."""
        value: dict[int, float] = {best: math.inf}
        step: dict[int, tuple[int, int]] = {}
        for node in sorted(distance, key=distance.get):
            if node == best:
                continue
            for other, link in neighbours.get(node, ()):
                if distance.get(other) != distance[node] - 1 or other not in value:
                    continue
                made_gain = gain(node, other, link)
                if made_gain is None:
                    made_gain = math.inf if node in starts else None
                if made_gain is None or (improving and made_gain <= 0):
                    continue
                candidate = min(made_gain, value[other])
                if node not in value or candidate > value[node]:
                    value[node], step[node] = candidate, (other, link)
        return value, step

    for improving in (True, False):
        value, step = walk(improving)
        ends = [start for start in reached if distance[start] == shortest and start in value]
        if ends:
            node = max(ends, key=lambda start: (value[start], -start))
            path, path_links = [node], []
            while node != best:
                node, link = step[node]
                path.append(node)
                path_links.append(link)
            return replace(made, path=tuple(path), path_links=tuple(path_links), path_improves=improving)
    return _through_any(made, best, starts, neighbours)


def _through_any(made: Scored, best: int, starts: set[int], neighbours: dict[int, list[tuple[int, int]]]) -> Scored:
    """`made` with the shortest path to its best through any configurations, scored or not (none of scored ones
    joins it): of the shortest, the one through the fewest with no score, then from the first starting point."""
    distance = {best: 0}
    queue = deque([best])
    while queue:
        node = queue.popleft()
        for other, _ in neighbours.get(node, ()):
            if other not in distance:
                distance[other] = distance[node] + 1
                queue.append(other)
    reached = [start for start in sorted(starts) if start in distance]
    if not reached:
        return replace(made, path_note="no chain of links joins a starting point to the best")
    # How many with no score lie between each configuration and the best, along the fewest links, and the next step.
    unscored: dict[int, int] = {best: 0}
    step: dict[int, tuple[int, int]] = {}
    for node in sorted(distance, key=distance.get):
        if node == best:
            continue
        for other, link in neighbours.get(node, ()):
            if distance.get(other) != distance[node] - 1:
                continue
            count = unscored[other] + (other != best and made.nodes[other].score is None)
            if node not in unscored or count < unscored[node]:
                unscored[node], step[node] = count, (other, link)
    shortest = min(distance[start] for start in reached)
    node = min((start for start in reached if distance[start] == shortest), key=lambda start: (unscored[start], start))
    path, path_links = [node], []
    while node != best:
        node, link = step[node]
        path.append(node)
        path_links.append(link)
    return replace(made, path=tuple(path), path_links=tuple(path_links), path_improves=False, path_scored=False,
                   path_note="through configurations with no score yet")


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
    #: Its number among its file's launches, and its file version's (`BatchView.number`, `version_number`).
    number: int | None = None
    version_number: int | None = None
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


def mission_overview(views: Sequence, *, fetched: str, outcome: Outcome | None = None,
                     reading: str = "mean_last_n", defaults="catalog", analysing: Sequence = (),
                     analysis: Any = None) -> MissionOverview:
    """The overview of the launches `views` (`services.batches.BatchView`,
    with their last observations): their experiments' configurations, from
    their receipts, and their runs, read where they ran when that is here,
    else from their copies in `fetched` (a launch with neither is not here:
    its configurations placed, its runs not read). `outcome`: what to score
    by (None: `default_outcome` of the metrics written, read by `reading`).
    `analysing`: launches (views) that may have analysed these launches'
    checkpoints (`analysed.analyses_of`; an analysis experiment of these
    launches' own is read as such too, never placed as a configuration);
    `analysis` (`analysed.AnalysisAsked`): score the configurations by that
    analysis outcome instead (`training_scored` keeps `outcome`'s)."""
    from naavik.launcher.services.batches import oldest_first
    from naavik.launcher.services.receipt import recorded_experiments

    from naavik.comparison.effective import effective_configs
    from naavik.launcher.actions.file_and_launch_graph import experiment_node
    from naavik.launcher.errors import HpcError

    views = oldest_first(view for view in views if view.receipt_path is not None)
    problems: list[str] = []
    experiments: list[str] = []
    of_launch: dict[str, tuple[str, ...]] = {}
    for view in views:
        names = recorded_experiments(view.receipt)
        if not names:
            problems.append(f"{view.batch_id} was launched before receipts recorded its experiments' sessions: "
                            "it is not placed")
        of_launch[view.batch_id] = tuple(experiment_node(view.batch_id, name) for name in names)
        experiments += of_launch[view.batch_id]
    configs = []
    for view in views:
        try:
            configs += effective_configs(of_launch[view.batch_id], receipts_dir=_receipts_dir(view))
        except HpcError as error:
            problems.append(f"{view.batch_id} is not placed: {error}")
    # An analysis of these launches' own checkpoints is a value of what it analysed, not a configuration.
    from naavik.comparison.analysed import analyses_of, is_analysis, reading_at

    configs = [config for config in configs if not is_analysis(config)]
    graph = configuration_graph(configs, defaults=defaults)

    states: dict[str, str | None] = {}
    statuses: dict[str, str | None] = {}
    runs: dict[str, Run] = {}
    records: dict[str, Any] = {}
    launches = []
    for view in views:
        statuses.update(experiment_statuses(view, of_launch[view.batch_id]))
        here, read_problems = _read_runs(view, fetched, records)
        launches.append(LaunchFacts(
            launch=view.batch_id, created=view.created, commit=_commit(view.receipt),
            mission_file_version=view.mission_file_version, state=view.state,
            experiment_states=view.experiment_states,
            host=None if view.host is None else view.host.host,
            here=here, experiments=of_launch[view.batch_id],
            varied=_varied(graph, of_launch[view.batch_id]), problems=tuple(read_problems),
            number=view.number, version_number=view.version_number))

    states.update({experiment: run_state(status) for experiment, status in statuses.items()})
    here_of = {experiment: launch.here for launch in launches for experiment in launch.experiments}
    counts: dict[str, int] = {}
    for record in records.values():
        for tag in record.scalars:
            counts[tag] = counts.get(tag, 0) + 1
    tags = tuple(sorted(counts, key=lambda tag: (-counts[tag], tag)))
    outcome = outcome or default_outcome(tags, reading=reading)
    if outcome is not None:
        for experiment in experiments:
            record = records.get(experiment)
            here = here_of[experiment]
            runs[experiment] = Run(experiment, states.get(experiment),
                                   None if not here else tuple(record.scalars.get(outcome.tag, ())) if record else ())
    training = None if outcome is None else scored(graph, runs, outcome)
    found = analyses_of(graph, [view.batch_id for view in views], [*views, *analysing], fetched=fetched,
                        asked=analysis)
    shown, asked, over = training, None, runs
    if analysis is not None and found.asked is not None:
        asked, over = analysis, found.runs
        shown = scored(graph, over, Outcome(analysis.quantity, reading=reading_at(analysis.checkpoint),
                                            higher_is_better=analysis.higher_is_better))
    if shown is not None:
        launches = with_best_so_far(launches, graph, shown.outcome, _cumulated(launches, shown))
    return MissionOverview(
        launches=tuple(launches), graph=graph, tags=tags, outcome=outcome, scored=shown, runs=over, states=states, statuses=statuses,
        problems=tuple(problems) + graph.problems + found.problems, analyses=found, analysis=asked,
        training_scored=training, folders=launch_folders([*views, *analysing]))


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


def _receipts_dir(view):
    from pathlib import Path

    return Path(view.receipt_path).parent       # receipts are `<directory>/<launch>.json`


def _commit(receipt: Mapping) -> str | None:
    commit = receipt.get("sha")
    return commit if isinstance(commit, str) and commit else None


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


def _varied(graph: ConfigurationGraph, experiments: Sequence[str]) -> tuple[int, ...]:
    placed = set(graph.experiments)
    nodes = sorted({graph.node_of(experiment) for experiment in experiments if experiment in placed})
    return tuple(index for index, fact in enumerate(graph.facts)
                 if len({_as_written_key(fact.values[node]) for node in nodes}) > 1)
