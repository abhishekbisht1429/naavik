"""What is picked to compare, read off the checkout's file-and-launch graph
(`launcher.actions.file_and_launch_graph`, with its experiments).

A pick is a node of that graph, or a tag (a set of nodes): an experiment, a
launch, a mission file, a session file, a file sessions include. It stands
for experiments: a launch for its own, a mission file for those of every
launch made from it (the walk tags use, `tags.selection.under`). A session
file stands for the experiments that ran it, as their receipts say: under a
mission running two session files, those of that one, and still those of a
mission file that has stopped running it since. A file sessions include
stands for the experiments of the session files that include it now, and
those a value of which it set.

How two picks are related (`related`) is read off the same graph, before
anything is compared: the same runs, one's runs among the other's, some runs
shared, joined by a stage (a launch trained from, or analysing, the other's),
side by side under something both were made from, or apart.

The graph's edges to a file name the file as it is now; what an experiment
ran is in its launch's receipt (its session file is read from there)."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any, Iterable, Mapping, Sequence

from naavik.comparison.effective import ComparisonError, parts_of

if TYPE_CHECKING:
    from naavik.graphs import Graph

#: What a pick is.
EXPERIMENT, LAUNCH, TAG, MISSION_FILE, SESSION_FILE, INCLUDED_FILE = (
    "experiment", "launch", "tag", "mission_file", "session_file", "included_file")
#: The picks that are files with settings of their own to compare (a mission file's are its plan).
FILE_KINDS = (MISSION_FILE, SESSION_FILE, INCLUDED_FILE)

#: How two picks are related (`Related.kind`), in the order they are looked for: they stand for the same runs
#: (or, with no run, are the same nodes);
#: the first's runs are among the second's (`UNDER`) or the reverse (`HOLDS`); some runs are both's; a launch
#: of one was trained from, or analyses, a launch of the other; both hang under something (`Related.shared`);
#: nothing joins them.
SAME, UNDER, HOLDS, OVERLAP, STAGE, SIDE_BY_SIDE, APART = (
    "same", "under", "holds", "overlap", "stage", "side_by_side", "apart")


@dataclass(frozen=True)
class Pick:
    """One thing picked, as its target names it (`targets.experiments_of`'s forms)."""

    target: str
    kind: str
    #: Its nodes in the graph: its own; a tag's members; none for a launch or experiment the graph does not have.
    nodes: tuple[str, ...]
    #: The experiments it stands for (graph ids), in the order met.
    experiments: tuple[str, ...]

    @property
    def path(self) -> str | None:
        """A file's path from the repository's root (None: it is no file)."""
        return self.target.removeprefix("file:") if self.kind in FILE_KINDS else None


@dataclass(frozen=True)
class Stage:
    """A launch of one pick joined to a launch of the other: `source` was `relation` (`trained_from`,
    `analyses`) `target`. `forward`: `source` is of the first pick."""

    relation: str
    source: str
    target: str
    forward: bool


@dataclass(frozen=True)
class Related:
    """How two picks are related (`related`)."""

    kind: str
    #: The experiments both stand for (`SAME`, `UNDER`, `HOLDS`, `OVERLAP`).
    common: tuple[str, ...] = ()
    #: `STAGE`: what joins their launches.
    stages: tuple[Stage, ...] = ()
    #: `SIDE_BY_SIDE`: the nodes all of both hang under, the nearest first (a launch, the file launched, the
    #: session file run, the files that includes).
    shared: tuple[str, ...] = ()


def checkout_graph(root: str | os.PathLike, *, receipts_dir: str | os.PathLike | None = None, files=None) -> "Graph":
    """The file-and-launch graph of the checkout at `root`, with its launches' experiments. `files`: its config
    file graph, when already read (`read_file_and_launch_graph`'s)."""
    from naavik.launcher.actions.file_and_launch_graph import read_file_and_launch_graph, with_experiments

    return with_experiments(read_file_and_launch_graph(root, files=files, receipts_dir=receipts_dir))


def configs_of(experiments: Iterable[str], *, receipts_dir: str | os.PathLike | None = None) -> dict:
    """What each of `experiments` ran, as its launch's receipt says it (`effective.EffectiveConfig`; None: its
    launch has no receipt here, or the receipt does not have it)."""
    from naavik.comparison.effective import effective_configs
    from naavik.launcher.errors import HpcError

    of_launch: dict[str, list[str]] = {}
    for experiment in experiments:
        of_launch.setdefault(parts_of(experiment)[0], []).append(experiment)
    found: dict = {}
    for names in of_launch.values():
        try:
            configs = effective_configs(names, receipts_dir=Path(receipts_dir) if receipts_dir is not None else None)
        except HpcError:
            found.update(dict.fromkeys(names))
            continue
        found.update({config.experiment: config for config in configs})
    return found


def experiments_under_file(graph: "Graph", path: str, *, receipts_dir: str | os.PathLike | None = None,
                           configs: Mapping[str, Any] | None = None) -> tuple[str, ...]:
    """The experiments the config file at `path` stands for (see the module), in the graph's order. `configs`:
    what each experiment of the graph ran (None: read from the receipts, `configs_of`)."""
    from naavik.comparison.effective import INCLUDE
    from naavik.config_files.graph import SESSION
    from naavik.launcher.actions.file_and_launch_graph import EXPERIMENT as EXPERIMENT_NODE, FILES
    from naavik.graphs import joined_id_parts
    from naavik.tags.selection import under

    node, kind = _file(graph, path)
    if kind == MISSION_FILE:
        return tuple(each for each in under(graph, node) if graph.node(each).kind == EXPERIMENT_NODE)
    # What ran a file is in the receipts: the graph's edges are the files as they are now.
    every = tuple(each.id for each in graph.of_kind(EXPERIMENT_NODE))
    ran = configs_of(every, receipts_dir=receipts_dir) if configs is None else configs
    sessions = {path} if kind == SESSION_FILE else {
        joined_id_parts(each)[1] for each in under(graph, node)
        if each.partition(":")[0] == FILES and graph.node(each).kind == SESSION}

    def ran_it(experiment: str) -> bool:
        config = ran.get(experiment)
        # One whose receipt names no session file ran the file its launch was made from.
        session_file = (config.session_file if config is not None else None) or _launched_file(graph, experiment)
        if session_file in sessions:
            return True
        return kind == INCLUDED_FILE and config is not None and any(
            origin.kind == INCLUDE and origin.file == path for origin in (config.origins or {}).values())

    return tuple(experiment for experiment in every if ran_it(experiment))


def picked(target: str, graph: "Graph", *, root: str | os.PathLike | None = None,
           receipts_dir: str | os.PathLike | None = None, configs: Mapping[str, Any] | None = None) -> Pick:
    """`target` as a pick: what it is, its nodes, and the experiments it stands for. `configs`: as
    `experiments_under_file`'s. ComparisonError for a target that names nothing to compare."""
    from naavik.comparison.targets import experiments_of
    from naavik.launcher.actions.file_and_launch_graph import launch_node

    if target.startswith("file:"):
        path = target.removeprefix("file:")
        node, kind = _file(graph, path)
        return Pick(target, kind, (node,), experiments_under_file(graph, path, receipts_dir=receipts_dir,
                                                                   configs=configs))
    experiments = experiments_of([target], root=root, receipts_dir=receipts_dir, graph=graph)
    if target.startswith("experiment:"):
        return Pick(target, EXPERIMENT, tuple(node for node in (target,) if node in graph), experiments)
    if target.startswith("tag:"):
        from naavik.tags import members

        direct = tuple(item.node for item in members(root, target.removeprefix("tag:"), within=False, graph=graph))
        return Pick(target, TAG, direct, experiments)
    node = launch_node(target.removeprefix("launch:"))
    return Pick(target, LAUNCH, tuple(each for each in (node,) if each in graph), experiments)


def lineage(graph: "Graph", experiment: str, session_file: str | None = None) -> tuple[str, ...]:
    """The nodes `experiment` hangs under, the nearest first: its launch, the file that was launched, the
    session file it ran and the files that includes. `session_file`: the one it ran, as its receipt says (None:
    the file launched when that is a session file; of a mission file it is not guessed: the file as it is now
    may run others than it did). Empty for an experiment the graph does not have."""
    from naavik.config_files.graph import INCLUDES, SESSION
    from naavik.graphs import Direction, reachable
    from naavik.launcher.actions.file_and_launch_graph import EXPERIMENT_OF, LAUNCHED_FROM, file_node

    if experiment not in graph:
        return ()
    found: dict[str, None] = {}
    for edge in graph.out_edges(experiment, [EXPERIMENT_OF.name]):
        found[edge.target] = None
        for launched in graph.out_edges(edge.target, [LAUNCHED_FROM]):
            found[launched.target] = None
    session = file_node(session_file) if session_file else next(
        (node for node in found if graph.node(node).kind == SESSION), None)
    if session is not None and session in graph:
        found[session] = None
        for below in reachable(graph, session, direction=Direction.OUT,
                               follow=lambda edge: edge.relation == INCLUDES.name):
            found[below] = None
    return tuple(found)


def related(graph: "Graph", first: Pick, second: Pick,
            session_files: Mapping[str, str | None] | None = None) -> Related:
    """How `first` and `second` are related (see the module). `session_files`: the session file each of their
    experiments ran, as the receipts say (`configs_of`; one not given: the file its launch was made from, when
    that is a session file)."""
    mine, theirs = dict.fromkeys(first.experiments), dict.fromkeys(second.experiments)
    common = tuple(experiment for experiment in mine if experiment in theirs)
    if mine and len(common) == len(mine) == len(theirs):
        return Related(SAME, common)
    if mine and len(common) == len(mine):
        return Related(UNDER, common)
    if theirs and len(common) == len(theirs):
        return Related(HOLDS, common)
    if common:
        return Related(OVERLAP, common)
    if not mine and not theirs and first.nodes and set(first.nodes) == set(second.nodes):
        return Related(SAME)
    stages = _stages(graph, first, second)
    if stages:
        return Related(STAGE, stages=stages)
    ran = session_files or {}
    above = [_above(graph, pick, ran) for pick in (first, second)]
    shared = tuple(node for node in above[0] if node in above[1])
    return Related(SIDE_BY_SIDE, shared=shared) if shared else Related(APART)


# -- reading the graph -----------------------------------------------------------------------


def _file(graph: "Graph", path: str) -> tuple[str, str]:
    """(the node, what kind of pick) of the config file at `path`; ComparisonError for one not compared."""
    from naavik.config_files.graph import FRAGMENT, MISSION, SESSION
    from naavik.launcher.actions.file_and_launch_graph import file_node

    node = file_node(path)
    if node not in graph:
        raise ComparisonError(f"file:{path} names no config file of the checkout")
    kind = {MISSION: MISSION_FILE, SESSION: SESSION_FILE, FRAGMENT: INCLUDED_FILE}.get(graph.node(node).kind)
    if kind is None:
        raise ComparisonError(f"file:{path} is a {graph.node(node).kind} file: a mission file, a session file or a "
                              "file sessions include is compared")
    return node, kind


def _launched_file(graph: "Graph", experiment: str) -> str | None:
    """The path of the file `experiment`'s launch was made from (None: the graph does not say)."""
    from naavik.graphs import joined_id_parts
    from naavik.launcher.actions.file_and_launch_graph import EXPERIMENT_OF, LAUNCHED_FROM

    for edge in graph.out_edges(experiment, [EXPERIMENT_OF.name]):
        for launched in graph.out_edges(edge.target, [LAUNCHED_FROM]):
            return joined_id_parts(launched.target)[1]
    return None


def _launches(graph: "Graph", pick: Pick) -> dict[str, None]:
    """The launches `pick`'s experiments are of, as the graph's nodes."""
    from naavik.launcher.actions.file_and_launch_graph import launch_node

    return {node: None for node in (launch_node(parts_of(experiment)[0]) for experiment in pick.experiments)
            if node in graph}


def _stages(graph: "Graph", first: Pick, second: Pick) -> tuple[Stage, ...]:
    """What joins a launch of `first` to a launch of `second` as a stage of one piece of work. A launch only
    run after another (`runs_after`) is not: that is scheduling, and says nothing of what is compared."""
    from naavik.launcher.services.launch_graph import ANALYSES, TRAINED_FROM

    mine, theirs = _launches(graph, first), _launches(graph, second)
    found = []
    for sources, targets, forward in ((mine, theirs, True), (theirs, mine, False)):
        for source in sources:
            for edge in graph.out_edges(source, [TRAINED_FROM.name, ANALYSES.name]):
                if edge.target in targets:
                    found.append(Stage(edge.relation, source, edge.target, forward))
    return tuple(dict.fromkeys(found))


def _above(graph: "Graph", pick: Pick, session_files: Mapping[str, str | None]) -> tuple[str, ...]:
    """The nodes all of `pick` hangs under, the nearest first: what every one of its experiments does
    (`lineage`); of a pick with no experiment, its own nodes and what they are made from."""
    from naavik.config_files.graph import INCLUDES, RUNS
    from naavik.graphs import Direction, reachable

    if pick.experiments:
        lines = [lineage(graph, experiment, session_files.get(experiment)) for experiment in pick.experiments]
    else:
        made_from = (INCLUDES.name, RUNS.name)
        lines = [(node, *reachable(graph, node, direction=Direction.OUT,
                                    follow=lambda edge: edge.relation in made_from))
                 for node in pick.nodes if node in graph]
    if not lines:
        return ()
    rest = [set(line) for line in lines[1:]]
    return tuple(node for node in lines[0] if all(node in line for line in rest))


def nodes_of(picks: Sequence[Pick]) -> tuple[str, ...]:
    """Every node `picks` name, each once, in order."""
    return tuple(dict.fromkeys(node for pick in picks for node in pick.nodes))
