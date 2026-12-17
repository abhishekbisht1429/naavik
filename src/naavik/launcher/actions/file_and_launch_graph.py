"""A repository's config files and the launches made from it here, as one
`naavik.graphs.Graph`: the config file graph under `file:`, the launch
graph under `launch:`, and an edge from each launch to the file it was
launched from (`launched_from`), where that file is now.

`dependents` answers what depends on a file or a launch: the files
including it, the missions running it, the launches made from them, the
launches run after or analysing those, and so on."""

from __future__ import annotations

import os
from collections.abc import Iterable
from pathlib import Path
from typing import TYPE_CHECKING

from naavik.config_files.graph import MISSING, OTHER, ConfigFile, ConfigFileGraph
from naavik.graphs import Direction, Edge, Graph, Node, Relation, joined, joined_id, reachable, subgraph
from naavik.launcher.services.launch_graph import ANALYSES, LAUNCH, RUNS_AFTER, launch_graph

if TYPE_CHECKING:
    from naavik.launcher.services.batches import BatchView

#: The namespace of the config files' nodes.
FILES = "file"
#: The namespace of the launches' nodes.
LAUNCHES = "launch"
LAUNCHED_FROM = "launched_from"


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
    this repository's runs after it or analyses it (directly or not); a
    launch whose receipt records no file has no `launched_from` edge. A file
    launched from that is not a config file of the repository is a node of
    its own: `missing` when it is gone, else `other`."""
    repository = str(Path(root).resolve())
    launches = launch_graph(views)
    ours = [node.id for node in launches.of_kind(LAUNCH) if node.data.repository == repository]
    keep = dict.fromkeys(ours)
    for launch in ours:
        keep.update(dict.fromkeys(reachable(launches, launch, direction=Direction.OUT,
                                            follow=lambda edge: edge.relation in (RUNS_AFTER.name, ANALYSES.name))))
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


def dependents(graph: Graph, node: str) -> tuple[str, ...]:
    """Everything in the file-and-launch `graph` depending on `node` (a
    `file_node` or `launch_node`), in the order met, nearest first."""
    return reachable(graph, node, direction=Direction.IN)


def _file_outside_the_graph(repository: str, path: str) -> Node:
    if os.path.lexists(os.path.join(repository, path)):
        return Node(path, OTHER, ConfigFile(path, OTHER, f"{path} was launched, and is not a config file of the "
                                                         "repository"))
    return Node(path, MISSING, ConfigFile(path, MISSING, f"no such file (launches were made from {path})"))
