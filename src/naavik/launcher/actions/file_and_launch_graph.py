"""A repository's config files and the launches made from it here, as one
`naavik.graphs.Graph`: the config file graph under `file:`, the launch
graph under `launch:`, and an edge from each launch to the file it was
launched from (`launched_from`), where that file is now.

`dependents` answers what depends on a file or a launch: the files
including it, the missions running it, the launches made from them, the
launches run after, analysing or trained from those, and so on.

`with_experiments` adds each launch's experiments, for a graph that is
shown: nothing is asked of an experiment as of a launch (it is deleted with
its launch, and no dependent of its own)."""

from __future__ import annotations

import os
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING

from naavik.config_files.graph import MISSING, OTHER, ConfigFile, ConfigFileGraph
from naavik.graphs import (
    Direction, Edge, Graph, Node, Relation, Schema, joined, joined_id, joined_id_parts, reachable, subgraph)
from naavik.launcher.services.launch_graph import ANALYSES, LAUNCH, RUNS_AFTER, TRAINED_FROM, launch_graph

if TYPE_CHECKING:
    from naavik.launcher.services.batches import BatchView

#: The namespace of the config files' nodes.
FILES = "file"
#: The namespace of the launches' nodes.
LAUNCHES = "launch"
LAUNCHED_FROM = "launched_from"
#: An experiment of a launch (`with_experiments`), and the namespace of their nodes.
EXPERIMENT = "experiment"
#: An experiment is one of its launch's.
EXPERIMENT_OF = Relation("experiment_of", sources=(EXPERIMENT,), targets=(LAUNCH,))


#: The launch relations that bring another repository's launch into the graph.
_FOLLOWED = (RUNS_AFTER.name, ANALYSES.name, TRAINED_FROM.name)


def file_node(path: str) -> str:
    """The id of the file at `path` (from the repository's root)."""
    return joined_id(FILES, path)


def launch_node(launch: str) -> str:
    """The id of the launch `launch` (as the launch graph has it: `launch_id`)."""
    return joined_id(LAUNCHES, launch)


def file_and_launch_graph(root: str | os.PathLike, files: ConfigFileGraph, views: Iterable[BatchView]) -> Graph:
    """The file-and-launch graph of the repository at `root`, its config
    file graph `files` and the receipts here (`views`, as `load_receipts`
    gives them). A launch of another repository is in it only when one of
    this repository's runs after it, analyses it or was trained from it
    (directly or not); a
    launch whose receipt records no file has no `launched_from` edge. A file
    launched from that is not a config file of the repository is a node of
    its own: `missing` when it is gone, else `other`."""
    repository = str(Path(root).resolve())
    launches = launch_graph(views)
    ours = [node.id for node in launches.of_kind(LAUNCH) if node.data.repository == repository]
    keep = dict.fromkeys(ours)
    for launch in ours:
        keep.update(dict.fromkeys(reachable(launches, launch, direction=Direction.OUT,
                                            follow=lambda edge: edge.relation in _FOLLOWED)))
    launches = subgraph(launches, keep)
    file_graph = files.as_graph()
    added: dict[str, Node] = {}
    launched_from: list[Edge] = []
    for launch in ours:
        view = launches.node(launch).data
        path = view.listed_file
        if path is None:
            continue
        if path not in file_graph and path not in added:
            added[path] = _file_outside_the_graph(repository, path)
        launched_from.append(Edge(launch_node(launch), file_node(path), LAUNCHED_FROM))
    file_part = Graph(file_graph.schema, (*file_graph.nodes, *added.values()), file_graph.edges)
    return joined({FILES: file_part, LAUNCHES: launches},
                  relations=(Relation(LAUNCHED_FROM, sources=(LAUNCH,), targets=file_graph.schema.node_kinds),),
                  edges=launched_from)


def read_file_and_launch_graph(root: str | os.PathLike, *, files: ConfigFileGraph | None = None,
                               receipts_dir: str | os.PathLike | None = None) -> Graph:
    """The file-and-launch graph of the repository at `root`: its config
    file graph (`files`; None: read with the repository's kinds) and the
    receipts in `receipts_dir` (None: this machine's), each launch as last
    observed (`fill_last_observations`): no host is asked."""
    from naavik.config_files.graph import read_config_file_graph
    from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS
    from naavik.launcher.services.batches import fill_last_observations, load_receipts
    from naavik.launcher.services.receipt import default_receipts_dir

    views = load_receipts(str(receipts_dir or default_receipts_dir()))
    fill_last_observations(views)
    return file_and_launch_graph(root, read_config_file_graph(root, REPOSITORY_KINDS) if files is None else files,
                                 views)


@dataclass(frozen=True)
class LaunchExperiment:
    """One experiment of a launch, as its receipt and its last observation
    here name it: no host is asked."""

    #: Its launch (`launch_id`) and the campaign that is in.
    launch: str
    campaign: str | None
    name: str
    #: Its overrides as text ("" for none, or before it was observed).
    values: str
    #: Its state when last observed (`services.status.Row.state`); None: not observed yet.
    state: str | None


def experiment_node(launch: str, experiment: str) -> str:
    """The id of `launch`'s experiment `experiment`."""
    return joined_id(EXPERIMENT, f"{launch}/{experiment}")


def launch_experiments(launch: str, view: BatchView) -> tuple[LaunchExperiment, ...]:
    """The experiments of the launch `launch` (its `view`) known here: those
    last observed, then those only its receipt records. None of a launch
    never observed whose receipt records none."""
    from naavik.launcher.services.receipt import recorded_experiments

    campaign = view.campaign
    # A row named as a job is a setup step's, or a whole group's whose experiments were not seen.
    known = {row.name: LaunchExperiment(launch, campaign, row.name, row.values, row.state)
             for row in view.rows or () if row.name not in view.receipt["nodes"]}
    for name in recorded_experiments(view.receipt):
        known.setdefault(name, LaunchExperiment(launch, campaign, name, "", None))
    return tuple(known.values())


def with_experiments(graph: Graph) -> Graph:
    """The file-and-launch `graph` with the experiments of its launches
    (`launch_experiments`), each joined to its launch (`EXPERIMENT_OF`)."""
    nodes, edges = [], []
    for launch in graph.of_kind(LAUNCH):
        _, name = joined_id_parts(launch.id)
        for experiment in launch_experiments(name, launch.data):
            nodes.append(Node(experiment_node(name, experiment.name), EXPERIMENT, experiment))
            edges.append(Edge(nodes[-1].id, launch.id, EXPERIMENT_OF.name))
    schema = Schema((*graph.schema.node_kinds, EXPERIMENT), (*graph.schema.relations, EXPERIMENT_OF))
    return Graph(schema, (*graph.nodes, *nodes), (*graph.edges, *edges))


def dependents(graph: Graph, node: str) -> tuple[str, ...]:
    """Everything in the file-and-launch `graph` depending on `node` (a
    `file_node` or `launch_node`), in the order met, nearest first."""
    return reachable(graph, node, direction=Direction.IN)


def _file_outside_the_graph(repository: str, path: str) -> Node:
    if os.path.lexists(os.path.join(repository, path)):
        return Node(path, OTHER, ConfigFile(path, OTHER, f"{path} was launched, and is not a config file of the "
                                                         "repository"))
    return Node(path, MISSING, ConfigFile(path, MISSING, f"no such file (launches were made from {path})"))
