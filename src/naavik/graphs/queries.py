"""Questions asked of any `Graph`: what a node reaches, the graph around
some nodes, a part of it, its cycles and an order of its nodes. Pure
functions: the graph is never changed."""

from __future__ import annotations

import heapq
from collections import deque
from collections.abc import Callable, Iterable
from enum import Enum

from naavik.graphs.model import Edge, Graph, GraphError


class Direction(Enum):
    """Which way edges are followed."""

    #: Along them: from the node naming to the node named.
    OUT = "out"
    #: Against them: from the node named to the nodes naming it.
    IN = "in"
    #: Both ways.
    BOTH = "both"


def steps(graph: Graph, node_id: str, direction: Direction) -> list[tuple[Edge, str]]:
    """The edges one step from `node_id` in `direction`, each with the node
    at its other end (edges out first, in the graph's order)."""
    found: list[tuple[Edge, str]] = []
    if direction in (Direction.OUT, Direction.BOTH):
        found += [(edge, edge.target) for edge in graph.out_edges(node_id)]
    if direction in (Direction.IN, Direction.BOTH):
        found += [(edge, edge.source) for edge in graph.in_edges(node_id)]
    return found


def reachable(graph: Graph, start: str, *, direction: Direction,
              follow: Callable[[Edge], bool] | None = None) -> tuple[str, ...]:
    """Every node reached from `start` in `direction`, in the order met
    (breadth first); `start` itself left out, even on a cycle. `follow`:
    which edges are followed (None: every one)."""
    found: dict[str, None] = {}
    waiting = deque([start])
    graph.node(start)
    while waiting:
        for edge, other in steps(graph, waiting.popleft(), direction):
            if follow is not None and not follow(edge):
                continue
            if other != start and other not in found:
                found[other] = None
                waiting.append(other)
    return tuple(found)


def subgraph(graph: Graph, keep: Iterable[str]) -> Graph:
    """The nodes `keep` names (in the graph's order) and the edges between
    them, with the same schema."""
    kept = set(keep)
    for node_id in kept:
        graph.node(node_id)
    return Graph(graph.schema, tuple(node for node in graph.nodes if node.id in kept),
                 tuple(edge for edge in graph.edges if edge.source in kept and edge.target in kept))


def neighbourhood(graph: Graph, around: Iterable[str], depth: int,
                  direction: Direction = Direction.BOTH) -> Graph:
    """The part of `graph` within `depth` steps (in `direction`) of the
    nodes `around` names, with them."""
    if depth < 0:
        raise GraphError(f"a neighbourhood is 0 steps deep or more, not {depth}")
    reached = dict.fromkeys(around)
    frontier = list(reached)
    for _ in range(depth):
        frontier = [other for node_id in frontier for _, other in steps(graph, node_id, direction)
                    if other not in reached]
        reached.update(dict.fromkeys(frontier))
    return subgraph(graph, reached)


def cycles(graph: Graph, relations: Iterable[str]) -> tuple[tuple[str, ...], ...]:
    """The cycles of `relations`' edges a depth-first search meets, from the
    nodes in id order, each edge once (one at least when there are any):
    each from its smallest id, without coming back to it."""
    wanted = graph.relation_filter(relations)
    following: dict[str, list[str]] = {}
    for edge in graph.edges:
        if edge.relation in wanted:
            following.setdefault(edge.source, []).append(edge.target)
    found: list[tuple[str, ...]] = []
    done: set[str] = set()

    def walk(node_id: str, chain: list[str]) -> None:
        chain.append(node_id)
        for target in following.get(node_id, ()):
            if target in chain:
                cycle = chain[chain.index(target):]
                start = cycle.index(min(cycle))
                found.append(tuple(cycle[start:] + cycle[:start]))
            elif target not in done:
                walk(target, chain)
        chain.pop()
        done.add(node_id)

    for node_id in sorted(following):
        if node_id not in done:
            walk(node_id, [])
    return tuple(found)


def topological_order(graph: Graph, relations: Iterable[str]) -> tuple[str, ...]:
    """Every node after the nodes it names by `relations`: next is always the
    first, in the graph's order, of the nodes whose named nodes are all
    placed. Refused when they form a cycle."""
    wanted = graph.relation_filter(relations)
    position = {node.id: index for index, node in enumerate(graph.nodes)}
    waiting_on = {node.id: 0 for node in graph.nodes}
    named_by: dict[str, list[str]] = {}
    for edge in graph.edges:
        if edge.relation in wanted:
            waiting_on[edge.source] += 1
            named_by.setdefault(edge.target, []).append(edge.source)
    ready = [position[node_id] for node_id, count in waiting_on.items() if count == 0]
    heapq.heapify(ready)
    order: list[str] = []
    while ready:
        node_id = graph.nodes[heapq.heappop(ready)].id
        order.append(node_id)
        for source in named_by.get(node_id, ()):
            waiting_on[source] -= 1
            if waiting_on[source] == 0:
                heapq.heappush(ready, position[source])
    if len(order) < len(graph.nodes):
        cycle = cycles(graph, wanted)[0]
        raise GraphError("no order: " + " -> ".join((*cycle, cycle[0])) + " form a cycle")
    return tuple(order)
