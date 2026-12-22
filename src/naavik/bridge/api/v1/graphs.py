"""Graphs (`naavik.graphs`) served as one view (`GraphView`), built from any
`Graph` by `graph_view`: its node kinds and relations, its nodes (each with
its data, typed by what it is: a config file, a launch, an experiment, or
nothing known of it) and its edges. The file-and-launch graph and the launch graph are served
so; `/config-graph` stays as it is for the pages reading it."""

from __future__ import annotations

from collections.abc import Callable, Iterable
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Request
from pydantic import Field

from naavik.bridge.api.errors import ErrorProblem
from naavik.bridge.api.model import ApiModel
from naavik.bridge.api.v1.configs import _config_file_graph, _problems, _root
from naavik.bridge.api.v1.missions import Mission
from naavik.bridge.api.v1.routing import FromDomain, domain_route
from naavik.bridge.api.v1.sessions import ConfigFileView

router = APIRouter(tags=["graphs"])


class FileNodeData(ConfigFileView):
    """A config file (`graph.ConfigFile`), with the campaign it is in
    (`campaigns.campaign_of`; null: in none), whether it is one of the
    repository's shared component files (`campaigns.in_shared_components`),
    and its subfolder (`campaigns.subfolder_of`: its folder below the folder
    its kind of file goes in; "" when directly in it)."""

    type: Literal["file"] = "file"
    campaign: str | None
    shared: bool
    subfolder: str


class LaunchNodeData(Mission):
    """A launch (`services.batches.BatchView`), as last observed: no host is asked."""

    type: Literal["launch"] = "launch"


class ExperimentNodeData(FromDomain):
    """An experiment of a launch (`file_and_launch_graph.LaunchExperiment`),
    as last observed: no host is asked."""

    type: Literal["experiment"] = "experiment"
    launch: str
    campaign: str | None
    name: str
    #: Its overrides as text ("" for none, or before it was observed).
    values: str
    #: Null: not observed yet.
    state: str | None


NodeData = Annotated[FileNodeData | LaunchNodeData | ExperimentNodeData, Field(discriminator="type")]


class GraphNodeView(ApiModel):
    """A node: its `id` in the graph, its `kind` (one of the graph's
    `kinds`), what it is called (`label`), and what is known of it (`data`;
    null: nothing, as for a launch named by another whose receipt is not here)."""

    id: str
    kind: str
    label: str
    data: NodeData | None


class GraphEdgeView(ApiModel):
    """`source` is joined to `target` by `relation` (one of the graph's `relations`)."""

    source: str
    target: str
    relation: str


class GraphView(ApiModel):
    """A graph: the kinds of node and the relations it may have (its
    schema, so a kind none of its nodes has is known too), its nodes and
    edges in the graph's order, and what is wrong in the files it was read
    from (`problems`)."""

    kinds: list[str]
    relations: list[str]
    nodes: list[GraphNodeView]
    edges: list[GraphEdgeView]
    problems: list[ErrorProblem]


def graph_view(graph, *, label: Callable[[Any], str], data: Callable[[Any], Any],
               problems: Iterable[ErrorProblem] = ()) -> GraphView:
    """`graph` (a `naavik.graphs.Graph`) as a `GraphView`: each node called
    `label(node)`, with `data(node)` as its data."""
    return GraphView(
        kinds=list(graph.schema.node_kinds),
        relations=[relation.name for relation in graph.schema.relations],
        nodes=[GraphNodeView(id=node.id, kind=node.kind, label=label(node), data=data(node)) for node in graph.nodes],
        edges=[GraphEdgeView(source=edge.source, target=edge.target, relation=edge.relation) for edge in graph.edges],
        problems=list(problems))


def _node_data(root) -> Callable[[Any], Any]:
    """What is known of a node of the file-and-launch graph or the launch
    graph: a config file's view (with its campaign, by the project's
    layout, read for the first file), a launch's, an experiment's, or None
    for a node with nothing on it."""
    from naavik.config_files.campaigns import campaign_of, in_shared_components, subfolder_of
    from naavik.config_files.graph import ConfigFile
    from naavik.config_files.new_files import project_layout
    from naavik.launcher.actions.file_and_launch_graph import LaunchExperiment
    from naavik.launcher.services.batches import BatchView

    layouts: list = []          # read once, for the first file (a graph of launches has none)

    def data(node) -> FileNodeData | LaunchNodeData | ExperimentNodeData | None:
        if node.data is None:
            return None
        if isinstance(node.data, ConfigFile):
            if not layouts:
                layouts.append(project_layout(root))
            return FileNodeData(**ConfigFileView.model_validate(node.data).model_dump(),
                                campaign=campaign_of(node.data.path, layouts[0]),
                                shared=in_shared_components(node.data.path, layouts[0]),
                                subfolder=subfolder_of(node.data.path, layouts[0]))
        if isinstance(node.data, BatchView):
            return LaunchNodeData.model_validate(node.data)
        if isinstance(node.data, LaunchExperiment):
            return ExperimentNodeData.model_validate(node.data)
        raise TypeError(f"no view of the data of the node {node.id} ({type(node.data).__name__})")

    return data


@domain_route(router, "/graphs/file-and-launch", GraphView)
def file_and_launch(request: Request):
    """The repository's config files, the launches made from it here and
    their experiments as one graph (`file_and_launch_graph.
    read_file_and_launch_graph`, `with_experiments`): ids `file:<path>`,
    `launch:<ID>` and `experiment:<launch ID>/<name>`, each launch
    `launched_from` its file where it is now, each experiment
    `experiment_of` its launch; launches and experiments as last observed.
    Labels: a file's path, a launch's ID, an experiment's name."""
    from naavik.graphs import joined_id_parts
    from naavik.launcher.actions.file_and_launch_graph import (
        LaunchExperiment, read_file_and_launch_graph, with_experiments)

    root = _root(request)
    files = _config_file_graph(request)
    graph = with_experiments(read_file_and_launch_graph(root, files=files))

    def label(node) -> str:
        return node.data.name if isinstance(node.data, LaunchExperiment) else joined_id_parts(node.id)[1]

    return graph_view(graph, label=label, data=_node_data(root),
                      problems=_problems(files.problems, root))


@domain_route(router, "/graphs/launches", GraphView)
def launches(request: Request):
    """The launches made from this machine (`launch_graph.read_launch_graph`):
    an edge to each launch one `runs_after`, `analyses` and was
    `trained_from`; each as last observed. Labels: a launch's ID."""
    from naavik.launcher.services.launch_graph import read_launch_graph

    return graph_view(read_launch_graph(), label=lambda node: node.id, data=_node_data(_root(request)))
