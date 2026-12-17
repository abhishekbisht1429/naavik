"""Any graph written as DOT and Mermaid (`naavik.graphs.to_dot`,
`to_mermaid`), as its `TextLook` says."""

import re

import pytest

from naavik.graphs import (
    LINES, Edge, Graph, GraphError, KindLook, Node, Relation, Schema, TextLook, to_dot, to_mermaid,
)

SCHEMA = Schema(("box", "step"), (Relation("feeds", ("box", "step"), ("box", "step")),))
GRAPH = Graph(SCHEMA, (
    Node("input", "box", {"label": 'the "input"', "clusters": ()}),
    Node("encode", "step", {"label": "encode\n2 layers", "clusters": ("model",)}),
    Node("attend", "step", {"label": "attend", "clusters": ("model", "block")}),
    Node("out", "box", {"label": "out", "clusters": ()}),
), (
    Edge("input", "encode", "feeds", ("x", "solid")),
    Edge("encode", "attend", "feeds", ("", "dashed")),
    Edge("attend", "out", "feeds", ("y", "dotted")),
))
LOOK = TextLook(
    title="A model", kinds={"step": KindLook("shape=ellipse", ('(["', '"])'))},
    label=lambda node: node.data["label"], clusters=lambda node: node.data["clusters"],
    cluster_label={"model": "The model", "block": "A block"}.__getitem__,
    edge_label=lambda edge: edge.data[0], edge_line=lambda edge: edge.data[1])


def test_dot_writes_each_node_in_its_nested_clusters_and_each_edge_with_its_label_and_line():
    dot = to_dot(GRAPH, LOOK)
    assert dot.startswith("digraph diagram {") and 'label="A model"' in dot
    labels = dict(re.findall(r'^\s*(n\d+) \[label="((?:[^"\\]|\\.)*)"', dot, re.MULTILINE))
    assert sorted(labels.values()) == sorted(['the \\"input\\"', "encode\\n2 layers", "attend", "out"])
    first, encode, attend, out = (next(node for node, label in labels.items() if label.startswith(start))
                                  for start in ("the", "encode", "attend", "out"))
    assert f'{attend} [label="attend", shape=ellipse];' in dot
    assert f'{out} [label="out", shape=box];' in dot                            # a kind not in the look: a box
    assert (dot.index('label="The model"') < dot.index(f"{encode} [") < dot.index('label="A block"')
            < dot.index(f"{attend} ["))
    assert f'{first} -> {encode} [label="x"];' in dot
    assert f"{encode} -> {attend} [style=dashed];" in dot
    assert f'{attend} -> {out} [label="y", style=dotted];' in dot
    assert dot.count("subgraph cluster_") == 2 and dot.rstrip().endswith("}")


def test_mermaid_writes_the_same_graph_as_a_flowchart():
    mermaid = to_mermaid(GRAPH, LOOK)
    assert mermaid.startswith("---\ntitle: A model\n---\nflowchart TD\n")
    assert '["the #quot;input#quot;"]' in mermaid and '(["encode<br/>2 layers"])' in mermaid
    assert re.search(r'subgraph c\d+\["The model"\]\n\s+n\d+\(\["encode<br/>2 layers"\]\)\n\s+subgraph c\d+\["A block"\]',
                     mermaid)
    assert re.search(r'n\d+ -->\|"x"\| n\d+', mermaid)
    assert re.search(r"n\d+ -\.-> n\d+", mermaid)                               # dashed and dotted: Mermaid's dotted
    assert re.search(r'n\d+ -\.->\|"y"\| n\d+', mermaid)
    assert mermaid.count("\n  end") + mermaid.count("\n    end") == 2


def test_a_look_says_nothing_more_than_the_ids_by_default():
    plain = TextLook(title="ids")
    dot = to_dot(GRAPH, plain)
    assert 'n0 [label="input", shape=box];' in dot and "n0 -> n1;" in dot and "subgraph" not in dot
    assert 'n1["encode"]' in to_mermaid(GRAPH, plain)


def test_a_look_naming_a_kind_the_graph_lacks_or_an_unknown_line_is_refused():
    with pytest.raises(GraphError, match="kinds the graph's schema does not: cloud"):
        to_dot(GRAPH, TextLook(title="t", kinds={"cloud": KindLook()}))
    with pytest.raises(GraphError, match="the line wavy, not one of " + ", ".join(LINES)):
        to_mermaid(GRAPH, TextLook(title="t", edge_line=lambda edge: "wavy"))
