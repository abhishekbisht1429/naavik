"""A graph of any domain: its `Schema` (the kinds of node, and the
relations an edge may have between them), its `Node`s and its `Edge`s.

A `Graph` is checked when it is made: a node of an undeclared kind, two
nodes with one id, an edge with an undeclared relation, naming a node the
graph does not have, or joining kinds its relation does not join is
refused with a `GraphError`. Those are mistakes in the code building the
graph, never in what it describes: what is wrong in what a domain reads
(a file naming a missing one) stays that domain's to report."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Any


class GraphError(ValueError):
    """A graph built against its schema, or asked about what it does not have."""


@dataclass(frozen=True)
class Relation:
    """How one node names another: `name`, the kinds of node an edge with it
    may start from (`sources`) and end at (`targets`)."""

    name: str
    sources: tuple[str, ...]
    targets: tuple[str, ...]


@dataclass(frozen=True)
class Schema:
    """The kinds of node a graph may have, and its relations."""

    node_kinds: tuple[str, ...]
    relations: tuple[Relation, ...]

    def __post_init__(self) -> None:
        _no_repeats("node kind", self.node_kinds)
        _no_repeats("relation", [relation.name for relation in self.relations])
        for relation in self.relations:
            unknown = sorted({*relation.sources, *relation.targets} - set(self.node_kinds))
            if unknown:
                raise GraphError(f"the relation {relation.name} joins kinds the schema does not have: "
                                 + ", ".join(unknown))

    def relation(self, name: str) -> Relation:
        found = next((relation for relation in self.relations if relation.name == name), None)
        if found is None:
            raise GraphError(f"no relation {name}: the schema's are " + ", ".join(self.relation_names()))
        return found

    def relation_names(self) -> tuple[str, ...]:
        return tuple(relation.name for relation in self.relations)


@dataclass(frozen=True)
class Node:
    """One node: its `id` (unique in its graph), its `kind`, and what the
    domain keeps on it (`data`)."""

    id: str
    kind: str
    data: Any = None


@dataclass(frozen=True)
class Edge:
    """`source` names `target` by the relation called `relation`; `data`:
    what the domain keeps on the edge (several edges may join the same two
    nodes by the same relation, told apart by it)."""

    source: str
    target: str
    relation: str
    data: Any = None


@dataclass(frozen=True)
class Graph:
    """Nodes and the edges between them, as `schema` allows (checked when it
    is made). Nodes and edges keep the order they are given in."""

    schema: Schema
    nodes: tuple[Node, ...]
    edges: tuple[Edge, ...]
    _by_id: dict[str, Node] = field(init=False, repr=False, compare=False)
    _out: dict[str, tuple[Edge, ...]] = field(init=False, repr=False, compare=False)
    _in: dict[str, tuple[Edge, ...]] = field(init=False, repr=False, compare=False)

    def __post_init__(self) -> None:
        object.__setattr__(self, "nodes", tuple(self.nodes))
        object.__setattr__(self, "edges", tuple(self.edges))
        by_id: dict[str, Node] = {}
        for node in self.nodes:
            if node.kind not in self.schema.node_kinds:
                raise GraphError(f"the node {node.id} is a {node.kind}, which the schema does not have")
            if node.id in by_id:
                raise GraphError(f"two nodes are {node.id}")
            by_id[node.id] = node
        out: dict[str, list[Edge]] = {}
        into: dict[str, list[Edge]] = {}
        for edge in self.edges:
            relation = self.schema.relation(edge.relation)
            for end, kinds in ((edge.source, relation.sources), (edge.target, relation.targets)):
                if end not in by_id:
                    raise GraphError(f"the edge {edge.source} {edge.relation} {edge.target} names {end}, "
                                     "which is not a node")
                if by_id[end].kind not in kinds:
                    raise GraphError(f"the edge {edge.source} {edge.relation} {edge.target} joins a "
                                     f"{by_id[end].kind}, which {edge.relation} does not join")
            out.setdefault(edge.source, []).append(edge)
            into.setdefault(edge.target, []).append(edge)
        object.__setattr__(self, "_by_id", by_id)
        object.__setattr__(self, "_out", {key: tuple(edges) for key, edges in out.items()})
        object.__setattr__(self, "_in", {key: tuple(edges) for key, edges in into.items()})

    def __contains__(self, node_id: object) -> bool:
        return node_id in self._by_id

    def node(self, node_id: str) -> Node:
        """The node `node_id` (refused when there is none: ask `in` first)."""
        try:
            return self._by_id[node_id]
        except KeyError:
            raise GraphError(f"no node {node_id}") from None

    def of_kind(self, kind: str) -> tuple[Node, ...]:
        """The nodes of `kind`, in the graph's order."""
        if kind not in self.schema.node_kinds:
            raise GraphError(f"no kind {kind}: the schema's are " + ", ".join(self.schema.node_kinds))
        return tuple(node for node in self.nodes if node.kind == kind)

    def out_edges(self, node_id: str, relations: Iterable[str] | None = None) -> tuple[Edge, ...]:
        """The edges from `node_id`, in the graph's order; only those of
        `relations` (names) when given."""
        return self._edges(self._out, node_id, relations)

    def in_edges(self, node_id: str, relations: Iterable[str] | None = None) -> tuple[Edge, ...]:
        """The edges to `node_id`, in the graph's order; only those of
        `relations` (names) when given."""
        return self._edges(self._in, node_id, relations)

    def _edges(self, index: dict[str, tuple[Edge, ...]], node_id: str,
               relations: Iterable[str] | None) -> tuple[Edge, ...]:
        self.node(node_id)
        edges = index.get(node_id, ())
        if relations is None:
            return edges
        wanted = self.relation_filter(relations)
        return tuple(edge for edge in edges if edge.relation in wanted)

    def relation_filter(self, relations: Iterable[str]) -> frozenset[str]:
        """`relations` as a set of names, each checked to be the schema's."""
        if isinstance(relations, str):
            raise GraphError(f"relations are a list of names: [{relations!r}], not {relations!r}")
        names = frozenset(relations)
        for name in names:
            self.schema.relation(name)
        return names


def _no_repeats(what: str, names: Iterable[str]) -> None:
    seen: set[str] = set()
    for name in names:
        if name in seen:
            raise GraphError(f"the {what} {name} is declared twice")
        seen.add(name)
