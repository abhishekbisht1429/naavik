"""What a tag selects: its members, and what hangs under them in the
checkout's file-and-launch graph (a tag on a launch selects its
experiments; one on a mission file, the launches made from it and theirs;
one on a session file, the missions running it and on down).

What hangs under a node is what reaches it against the graph's edges
(`naavik.graphs.reachable`, `Direction.IN`): along `experiment_of`,
`launched_from` and the config files' own relations (a mission runs a
session, a file includes another), never from one launch to another (a
launch running after, analysing or trained from a tagged one is not
selected by it)."""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import TYPE_CHECKING

from naavik.tags.store import NAMESPACES, TagError, _graph, _named, here

if TYPE_CHECKING:
    from naavik.graphs import Graph


@dataclass(frozen=True)
class Selected:
    """A node a tag selects, and whether the tag is on it (`direct`) or on
    something it hangs under."""

    node: str
    direct: bool


def _launch_to_launch() -> frozenset[str]:
    from naavik.launcher.services.launch_graph import ANALYSES, RUNS_AFTER, TRAINED_FROM

    return frozenset(relation.name for relation in (RUNS_AFTER, ANALYSES, TRAINED_FROM))


def under(graph: Graph, node: str) -> tuple[str, ...]:
    """What hangs under `node` in the file-and-launch `graph` (see the module), nearest first."""
    from naavik.graphs import Direction, reachable

    skipped = _launch_to_launch()
    return reachable(graph, node, direction=Direction.IN, follow=lambda edge: edge.relation not in skipped)


def members(root: str | os.PathLike, name: str, *, of: str | None = None, within: bool = True,
            graph: Graph | None = None) -> tuple[Selected, ...]:
    """What the tag `name` of the checkout at `root` selects now: its members
    here (in the order tagged), then, with `within`, what hangs under them
    (`under`, in the order met); only files, launches or experiments with
    `of` (`NAMESPACES`). `graph`: the checkout's file-and-launch graph with
    the experiments (None: read)."""
    if of is not None and of not in NAMESPACES:
        raise TagError(f"a tag selects files, launches or experiments ({', '.join(NAMESPACES)}), not {of!r}")
    known = _graph(root, graph)
    tag = _named(here(root, graph=known), name)
    found = {node: True for node in tag.members}
    if within:
        for node in tag.members:
            for below in under(known, node):
                found.setdefault(below, False)
    return tuple(Selected(node, direct) for node, direct in found.items()
                 if of is None or node.partition(":")[0] == of)
