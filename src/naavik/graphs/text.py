"""Any `Graph` written as text: Graphviz DOT (`to_dot`) or a Mermaid
flowchart (`to_mermaid`), drawn as its `TextLook` says (a title; each node's
label, the clusters holding it, the look of its kind; each edge's label and
line). Nodes are written in the graph's order, inside their clusters (nested,
outermost first), then the edges in the graph's order."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field

from naavik.graphs.model import Edge, Graph, GraphError, Node

LINES = ("solid", "dashed", "dotted")
"""How an edge's line is drawn."""


@dataclass(frozen=True)
class KindLook:
    """How the nodes of one kind are drawn: Graphviz node attributes
    (`dot`), and the brackets of a Mermaid node's shape (`mermaid`)."""

    dot: str = "shape=box"
    mermaid: tuple[str, str] = ('["', '"]')


@dataclass(frozen=True)
class TextLook:
    """How a graph is written as text. A kind not in `kinds` is drawn as a
    plain box; a node's label is its id unless `label` says otherwise, and
    an edge has no label and a solid line unless `edge_label` and
    `edge_line` say otherwise (`edge_line` gives one of `LINES`)."""

    title: str
    kinds: Mapping[str, KindLook] = field(default_factory=dict)
    label: Callable[[Node], str] = lambda node: node.id
    clusters: Callable[[Node], tuple[str, ...]] = lambda node: ()
    """The keys of the clusters holding a node, outermost first."""
    cluster_label: Callable[[str], str] = lambda key: key
    edge_label: Callable[[Edge], str] = lambda edge: ""
    edge_line: Callable[[Edge], str] = lambda edge: "solid"


def _checked(graph: Graph, look: TextLook) -> None:
    unknown = sorted(set(look.kinds) - set(graph.schema.node_kinds))
    if unknown:
        raise GraphError("the look has kinds the graph's schema does not: " + ", ".join(unknown))
    for edge in graph.edges:
        if (line := look.edge_line(edge)) not in LINES:
            raise GraphError(f"the edge {edge.source} {edge.relation} {edge.target} has the line {line}, "
                             "not one of " + ", ".join(LINES))


def _ids(graph: Graph) -> dict[str, str]:
    """Each node's id in the text (`n0`, `n1`…, in the graph's order): any id is then safe to write."""
    return {node.id: f"n{index}" for index, node in enumerate(graph.nodes)}


def _clustered(graph: Graph, look: TextLook) -> tuple[dict[tuple[str, ...], list[Node]], list[tuple[str, ...]]]:
    """The nodes directly in each cluster path, and every cluster path (shortest first)."""
    tree: dict[tuple[str, ...], list[Node]] = {}
    for node in graph.nodes:
        tree.setdefault(tuple(look.clusters(node)), []).append(node)
    paths = sorted({path[:depth] for path in tree for depth in range(1, len(path) + 1)},
                   key=lambda path: (len(path), path))
    return tree, paths


def _children(paths: list[tuple[str, ...]], path: tuple[str, ...]) -> list[tuple[str, ...]]:
    return [child for child in paths if len(child) == len(path) + 1 and child[:len(path)] == path]


def _dot_text(text: str) -> str:
    return text.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")


def to_dot(graph: Graph, look: TextLook) -> str:
    """`graph` as Graphviz DOT, its clusters nested."""
    _checked(graph, look)
    ids = _ids(graph)
    lines = [
        "digraph diagram {",
        "  rankdir=TB;",
        f'  label="{_dot_text(look.title)}"; labelloc=t; fontsize=16;',
        '  node [fontname="Helvetica", fontsize=11];',
        '  edge [fontname="Helvetica", fontsize=9, color="#555555"];',
    ]
    tree, paths = _clustered(graph, look)

    def emit(path: tuple[str, ...], indent: str) -> None:
        for node in tree.get(path, []):
            kind = look.kinds.get(node.kind, KindLook())
            lines.append(f'{indent}{ids[node.id]} [label="{_dot_text(look.label(node))}", {kind.dot}];')
        for child in _children(paths, path):
            lines.append(f"{indent}subgraph cluster_{len(lines)} {{")
            lines.append(f'{indent}  label="{_dot_text(look.cluster_label(child[-1]))}"; style="rounded,dashed"; '
                         'color="#999999"; fontsize=10;')
            emit(child, indent + "  ")
            lines.append(f"{indent}}}")

    emit((), "  ")
    for edge in graph.edges:
        attributes = []
        if label := look.edge_label(edge):
            attributes.append(f'label="{_dot_text(label)}"')
        if (line := look.edge_line(edge)) != "solid":
            attributes.append(f"style={line}")
        suffix = f" [{', '.join(attributes)}]" if attributes else ""
        lines.append(f"  {ids[edge.source]} -> {ids[edge.target]}{suffix};")
    lines.append("}")
    return "\n".join(lines) + "\n"


def _mermaid_text(text: str) -> str:
    return text.replace('"', "#quot;").replace("\n", "<br/>")


def to_mermaid(graph: Graph, look: TextLook) -> str:
    """`graph` as a Mermaid flowchart, its clusters as subgraphs; a dashed or
    dotted edge is Mermaid's dotted line."""
    _checked(graph, look)
    ids = _ids(graph)
    lines = ["---", f"title: {look.title}", "---", "flowchart TD"]
    tree, paths = _clustered(graph, look)

    def emit(path: tuple[str, ...], indent: str) -> None:
        for node in tree.get(path, []):
            opening, closing = look.kinds.get(node.kind, KindLook()).mermaid
            lines.append(f"{indent}{ids[node.id]}{opening}{_mermaid_text(look.label(node))}{closing}")
        for child in _children(paths, path):
            lines.append(f'{indent}subgraph c{len(lines)}["{_mermaid_text(look.cluster_label(child[-1]))}"]')
            emit(child, indent + "  ")
            lines.append(f"{indent}end")

    emit((), "  ")
    for edge in graph.edges:
        arrow = "-->" if look.edge_line(edge) == "solid" else "-.->"
        if label := look.edge_label(edge):
            arrow = f'{arrow}|"{_mermaid_text(label)}"|'
        lines.append(f"  {ids[edge.source]} {arrow} {ids[edge.target]}")
    return "\n".join(lines) + "\n"
