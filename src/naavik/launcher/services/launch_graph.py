"""The launches made from this machine as a `naavik.graphs.Graph`: a node
per receipt here (its `BatchView`), an edge from a launch to each launch
it `runs_after` (the jobs it waited for on the edge, as its receipt records
them), to each launch whose checkpoints it `analyses` and to each it was
`trained_from` (a checkpoint its training sessions start from). A launch named so
whose receipt is not here is a `missing_launch` node (nothing on it).

A launch's id in the graph is its receipt's file name without `.json`:
naavik writes a launch's receipt as `<its ID>.json` and finds it so, and a
folder cannot hold two of one name."""

from __future__ import annotations

import os
from collections.abc import Iterable
from typing import TYPE_CHECKING

from naavik.graphs import Edge, Graph, GraphError, Node, Relation, Schema

if TYPE_CHECKING:
    from naavik.launcher.services.batches import BatchView

#: A launch whose receipt is here.
LAUNCH = "launch"
#: A launch another names, whose receipt is not here.
MISSING_LAUNCH = "missing_launch"
#: A launch runs after another (`naavik launch --after`).
RUNS_AFTER = Relation("runs_after", sources=(LAUNCH,), targets=(LAUNCH, MISSING_LAUNCH))
#: An analysis launch reads another's checkpoints.
ANALYSES = Relation("analyses", sources=(LAUNCH,), targets=(LAUNCH, MISSING_LAUNCH))
#: A launch's training sessions start from another's checkpoints (a fine-tune).
TRAINED_FROM = Relation("trained_from", sources=(LAUNCH,), targets=(LAUNCH, MISSING_LAUNCH))
LAUNCH_SCHEMA = Schema((LAUNCH, MISSING_LAUNCH), (RUNS_AFTER, ANALYSES, TRAINED_FROM))

RECEIPT_SUFFIX = ".json"


def launch_id(view: BatchView) -> str:
    """The id `view`'s launch has in the launch graph."""
    if view.receipt_path is None:
        raise GraphError(f"the launch {view.batch_id} has no receipt on this machine: the launch graph is of "
                         "the receipts here")
    name = os.path.basename(view.receipt_path)
    return name[:-len(RECEIPT_SUFFIX)] if name.endswith(RECEIPT_SUFFIX) else name


def launch_graph(views: Iterable[BatchView]) -> Graph:
    """The launch graph of `views` (receipts here, as `load_receipts` gives
    them: newest first), in their order; the launches they name and that
    are not among them after them, in the order first named."""
    views = tuple(views)
    nodes = [Node(launch_id(view), LAUNCH, view) for view in views]
    edges: list[Edge] = []
    for node, view in zip(nodes, views):
        edges += [Edge(node.id, entry["mission"], RUNS_AFTER.name, tuple(entry["jobs"]))
                  for entry in view.receipt.get("after", [])]
        edges += [Edge(node.id, mission, ANALYSES.name) for mission in view.source_missions]
        edges += [Edge(node.id, mission, TRAINED_FROM.name) for mission in view.trained_from]
    here = {node.id for node in nodes}
    missing = dict.fromkeys(edge.target for edge in edges if edge.target not in here)
    return Graph(LAUNCH_SCHEMA, (*nodes, *(Node(name, MISSING_LAUNCH) for name in missing)), tuple(edges))


def read_launch_graph(receipts_dir: str | os.PathLike | None = None) -> Graph:
    """The launch graph of the receipts in `receipts_dir` (None: this
    machine's), each launch as last observed (`fill_last_observations`): no
    host is asked."""
    from naavik.launcher.services.batches import fill_last_observations, load_receipts
    from naavik.launcher.services.receipt import default_receipts_dir

    views = load_receipts(str(receipts_dir or default_receipts_dir()))
    fill_last_observations(views)
    return launch_graph(views)
