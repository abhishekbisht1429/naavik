"""Several graphs as one, with the edges between them.

Each graph keeps its own ids (a config file's path, a launch's ID); in the
joined graph a node's id is `<namespace>:<its id>` (`joined_id`), the
namespace the graph is given under, so no two graphs' ids can meet. Their
kinds of node and their relations are the joined graph's: two graphs
declaring the same one are refused, as their nodes could not be told apart
by kind."""

from __future__ import annotations

from collections.abc import Iterable, Mapping

from naavik.graphs.model import Edge, Graph, GraphError, Node, Relation, Schema

#: Between a graph's namespace and a node's own id in a joined graph.
SEPARATOR = ":"


def joined_id(namespace: str, node_id: str) -> str:
    """The id the node `node_id` of the graph joined as `namespace` has."""
    if not namespace or SEPARATOR in namespace:
        raise GraphError(f"a namespace is a name without {SEPARATOR!r}, not {namespace!r}")
    return f"{namespace}{SEPARATOR}{node_id}"


def joined_id_parts(node_id: str) -> tuple[str, str]:
    """The namespace and the node's own id of a joined graph's `node_id`."""
    namespace, separator, own = node_id.partition(SEPARATOR)
    if not separator or not namespace:
        raise GraphError(f"{node_id!r} is not a joined graph's id: <namespace>{SEPARATOR}<id>")
    return namespace, own


def joined(graphs: Mapping[str, Graph], *, relations: Iterable[Relation] = (),
           edges: Iterable[Edge] = ()) -> Graph:
    """One graph of `graphs` (each under its namespace, in the order given),
    and `edges` between them by `relations` (their ids `joined_id`s)."""
    for namespace in graphs:
        joined_id(namespace, "")
    kinds: dict[str, str] = {}
    names: dict[str, str] = {}
    for namespace, graph in graphs.items():
        for kind in graph.schema.node_kinds:
            _only_once("kind of node", kind, namespace, kinds)
        for name in graph.schema.relation_names():
            _only_once("relation", name, namespace, names)
    joining = tuple(relations)
    schema = Schema(tuple(kinds), tuple(relation for graph in graphs.values() for relation in graph.schema.relations)
                    + joining)
    nodes = tuple(Node(joined_id(namespace, node.id), node.kind, node.data)
                  for namespace, graph in graphs.items() for node in graph.nodes)
    inside = tuple(Edge(joined_id(namespace, edge.source), joined_id(namespace, edge.target), edge.relation, edge.data)
                   for namespace, graph in graphs.items() for edge in graph.edges)
    return Graph(schema, nodes, inside + tuple(edges))


def _only_once(what: str, name: str, namespace: str, seen: dict[str, str]) -> None:
    if name in seen:
        raise GraphError(f"the graphs {seen[name]} and {namespace} both have the {what} {name}")
    seen[name] = namespace
