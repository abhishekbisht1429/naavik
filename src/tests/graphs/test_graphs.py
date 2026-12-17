"""`naavik.graphs`: a graph checked against its schema when it is made, the
questions asked of it, and graphs joined as one."""

from __future__ import annotations

import pytest

from naavik.graphs import (
    Direction,
    Edge,
    Graph,
    GraphError,
    Node,
    Relation,
    Schema,
    cycles,
    joined,
    joined_id,
    joined_id_parts,
    neighbourhood,
    reachable,
    steps,
    subgraph,
    topological_order,
)

INCLUDES = Relation("includes", sources=("session", "fragment"), targets=("fragment",))
RUNS = Relation("runs", sources=("mission",), targets=("session",))
FILES = Schema(("mission", "session", "fragment"), (INCLUDES, RUNS))


def files(*edges: tuple[str, str, str], extra: tuple[Node, ...] = ()) -> Graph:
    """Missions m*, sessions s*, fragments f* (by their names' first letter)."""
    kind = {"m": "mission", "s": "session", "f": "fragment"}
    names = dict.fromkeys(name for source, _, target in edges for name in (source, target))
    nodes = tuple(Node(name, kind[name[0]]) for name in names) + extra
    return Graph(FILES, nodes, tuple(Edge(source, target, relation) for source, relation, target in edges))


SWEEP = files(("m1", "runs", "s1"), ("m1", "runs", "s2"), ("s1", "includes", "f1"), ("s2", "includes", "f1"),
              ("f1", "includes", "f2"), extra=(Node("f3", "fragment"),))


# -- a graph is made as its schema allows ---------------------------------------------------------------------


def test_a_graph_keeps_its_nodes_and_edges_in_order_and_answers_by_id():
    assert [node.id for node in SWEEP.nodes] == ["m1", "s1", "s2", "f1", "f2", "f3"]
    assert "s1" in SWEEP and "s9" not in SWEEP
    assert SWEEP.node("f1") == Node("f1", "fragment")
    assert [node.id for node in SWEEP.of_kind("session")] == ["s1", "s2"]
    assert SWEEP.out_edges("m1") == (Edge("m1", "s1", "runs"), Edge("m1", "s2", "runs"))
    assert SWEEP.in_edges("f1") == (Edge("s1", "f1", "includes"), Edge("s2", "f1", "includes"))
    assert SWEEP.out_edges("f3") == () and SWEEP.in_edges("m1") == ()
    assert SWEEP.out_edges("m1", relations=["includes"]) == ()
    assert SWEEP.schema.relation("runs") is RUNS


def test_a_node_and_an_edge_keep_what_the_domain_puts_on_them():
    graph = Graph(FILES, (Node("s1", "session", {"modified": "today"}), Node("f1", "fragment")),
                  (Edge("s1", "f1", "includes", ("optimizer",)), Edge("s1", "f1", "includes", ("data",))))
    assert graph.node("s1").data == {"modified": "today"}
    assert [edge.data for edge in graph.out_edges("s1")] == [("optimizer",), ("data",)]


@pytest.mark.parametrize("nodes, edges, message", [
    ((Node("x", "launch"),), (), "x is a launch, which the schema does not have"),
    ((Node("s1", "session"), Node("s1", "session")), (), "two nodes are s1"),
    ((Node("s1", "session"),), (Edge("s1", "f9", "includes"),), "names f9, which is not a node"),
    ((Node("s1", "session"), Node("f1", "fragment")), (Edge("s1", "f1", "uses"),), "no relation uses"),
    ((Node("m1", "mission"), Node("f1", "fragment")), (Edge("m1", "f1", "runs"),),
     "joins a fragment, which runs does not join"),
    ((Node("m1", "mission"), Node("f1", "fragment")), (Edge("m1", "f1", "includes"),),
     "joins a mission, which includes does not join"),
])
def test_a_graph_its_schema_does_not_allow_is_refused(nodes, edges, message):
    with pytest.raises(GraphError, match=message):
        Graph(FILES, nodes, edges)


@pytest.mark.parametrize("kinds, relations, message", [
    (("a", "a"), (), "node kind a is declared twice"),
    (("a",), (Relation("r", ("a",), ("a",)), Relation("r", ("a",), ("a",))), "relation r is declared twice"),
    (("a",), (Relation("r", ("a",), ("b", "c")),), "r joins kinds the schema does not have: b, c"),
])
def test_a_schema_that_contradicts_itself_is_refused(kinds, relations, message):
    with pytest.raises(GraphError, match=message):
        Schema(kinds, relations)


@pytest.mark.parametrize("ask, message", [
    (lambda: SWEEP.node("s9"), "no node s9"),
    (lambda: SWEEP.out_edges("s9"), "no node s9"),
    (lambda: SWEEP.of_kind("launch"), "no kind launch"),
    (lambda: SWEEP.in_edges("f1", relations=["uses"]), "no relation uses"),
    (lambda: SWEEP.in_edges("f1", relations="includes"), r"a list of names: \['includes'\]"),
])
def test_asking_a_graph_about_what_it_does_not_have_is_refused(ask, message):
    with pytest.raises(GraphError, match=message):
        ask()


# -- what a node reaches ---------------------------------------------------------------------------------------


def test_steps_are_the_edges_out_then_in_with_the_node_at_their_other_end():
    assert steps(SWEEP, "s1", Direction.OUT) == [(Edge("s1", "f1", "includes"), "f1")]
    assert steps(SWEEP, "s1", Direction.IN) == [(Edge("m1", "s1", "runs"), "m1")]
    assert steps(SWEEP, "s1", Direction.BOTH) == [(Edge("s1", "f1", "includes"), "f1"), (Edge("m1", "s1", "runs"), "m1")]


def test_what_a_node_reaches_is_listed_in_the_order_met_each_way():
    assert reachable(SWEEP, "f2", direction=Direction.IN) == ("f1", "s1", "s2", "m1")
    assert reachable(SWEEP, "m1", direction=Direction.OUT) == ("s1", "s2", "f1", "f2")
    assert reachable(SWEEP, "s1", direction=Direction.BOTH) == ("f1", "m1", "f2", "s2")
    assert reachable(SWEEP, "f3", direction=Direction.BOTH) == ()


def test_only_the_edges_followed_are_followed():
    only_includes = reachable(SWEEP, "f2", direction=Direction.IN, follow=lambda edge: edge.relation == "includes")
    assert only_includes == ("f1", "s1", "s2")


def test_a_node_on_a_cycle_does_not_reach_itself():
    graph = files(("f1", "includes", "f2"), ("f2", "includes", "f1"))
    assert reachable(graph, "f1", direction=Direction.OUT) == ("f2",)


def test_reaching_from_a_node_the_graph_does_not_have_is_refused():
    with pytest.raises(GraphError, match="no node s9"):
        reachable(SWEEP, "s9", direction=Direction.IN)


# -- parts of a graph ------------------------------------------------------------------------------------------


def test_a_subgraph_keeps_the_nodes_named_and_the_edges_between_them():
    part = subgraph(SWEEP, ["f2", "s1", "f1"])
    assert [node.id for node in part.nodes] == ["s1", "f1", "f2"]
    assert part.edges == (Edge("s1", "f1", "includes"), Edge("f1", "f2", "includes"))
    assert part.schema is SWEEP.schema
    with pytest.raises(GraphError, match="no node s9"):
        subgraph(SWEEP, ["s9"])


@pytest.mark.parametrize("depth, direction, kept", [
    (0, Direction.BOTH, ["s1"]),
    (1, Direction.BOTH, ["m1", "s1", "f1"]),
    (2, Direction.BOTH, ["m1", "s1", "s2", "f1", "f2"]),
    (2, Direction.OUT, ["s1", "f1", "f2"]),
    (5, Direction.IN, ["m1", "s1"]),
])
def test_a_neighbourhood_is_what_is_within_so_many_steps(depth, direction, kept):
    assert [node.id for node in neighbourhood(SWEEP, ["s1"], depth, direction).nodes] == kept


def test_a_neighbourhood_of_several_nodes_and_one_less_than_zero_steps_deep():
    assert [node.id for node in neighbourhood(SWEEP, ["f2", "f3"], 1).nodes] == ["f1", "f2", "f3"]
    with pytest.raises(GraphError, match="0 steps deep or more, not -1"):
        neighbourhood(SWEEP, ["s1"], -1)


# -- cycles and order ------------------------------------------------------------------------------------------


def test_each_cycle_is_given_once_from_its_smallest_id():
    graph = files(("f3", "includes", "f1"), ("f1", "includes", "f2"), ("f2", "includes", "f3"),
                  ("f4", "includes", "f4"), ("s1", "includes", "f1"))
    assert cycles(graph, ["includes"]) == (("f1", "f2", "f3"), ("f4",))
    assert cycles(graph, ["runs"]) == ()
    assert cycles(SWEEP, ["includes", "runs"]) == ()


def test_a_topological_order_puts_each_node_after_those_it_names():
    assert topological_order(SWEEP, ["includes", "runs"]) == ("f2", "f1", "s1", "s2", "m1", "f3")
    assert topological_order(SWEEP, ["runs"]) == ("s1", "s2", "m1", "f1", "f2", "f3")


def test_no_topological_order_is_given_for_a_cycle():
    graph = files(("f2", "includes", "f1"), ("f1", "includes", "f2"))
    with pytest.raises(GraphError, match="no order: f1 -> f2 -> f1 form a cycle"):
        topological_order(graph, ["includes"])


# -- graphs joined as one --------------------------------------------------------------------------------------

AFTER = Relation("runs_after", sources=("launch",), targets=("launch",))
LAUNCHES = Graph(Schema(("launch",), (AFTER,)), (Node("m1", "launch", "first"), Node("m2", "launch")),
                 (Edge("m2", "m1", "runs_after"),))
LAUNCHED_FROM = Relation("launched_from", sources=("launch",), targets=("mission",))


def test_graphs_joined_keep_their_nodes_and_edges_under_their_namespaces():
    both = joined({"file": SWEEP, "launch": LAUNCHES}, relations=(LAUNCHED_FROM,),
                  edges=[Edge(joined_id("launch", "m1"), joined_id("file", "m1"), "launched_from")])

    assert both.schema.node_kinds == ("mission", "session", "fragment", "launch")
    assert both.schema.relation_names() == ("includes", "runs", "runs_after", "launched_from")
    assert both.node("launch:m1") == Node("launch:m1", "launch", "first") and "file:m1" in both
    assert both.out_edges("launch:m2") == (Edge("launch:m2", "launch:m1", "runs_after"),)
    assert reachable(both, "file:f2", direction=Direction.IN) == ("file:f1", "file:s1", "file:s2", "file:m1", "launch:m1",
                                                                  "launch:m2")
    assert joined_id_parts("file:campaigns/a:b.yaml") == ("file", "campaigns/a:b.yaml")


@pytest.mark.parametrize("graphs, relations, edges, message", [
    ({"file": SWEEP, "more": SWEEP}, (), (), "the graphs file and more both have the kind of node mission"),
    ({"launch": LAUNCHES, "again": Graph(Schema(("run",), (Relation("runs_after", ("run",), ("run",)),)), (), ())},
     (), (), "the graphs launch and again both have the relation runs_after"),
    ({"file:x": SWEEP}, (), (), "a namespace is a name without ':'"),
    ({"": SWEEP}, (), (), "a namespace is a name without ':'"),
    ({"file": SWEEP, "launch": LAUNCHES}, (LAUNCHED_FROM,), (Edge("m1", "file:m1", "launched_from"),),
     "names m1, which is not a node"),
])
def test_graphs_that_cannot_be_told_apart_or_edges_not_between_them_are_refused(graphs, relations, edges, message):
    with pytest.raises(GraphError, match=message):
        joined(graphs, relations=relations, edges=edges)


@pytest.mark.parametrize("node_id", ["file", ":file", ""])
def test_an_id_that_is_not_a_joined_graphs_is_refused(node_id):
    with pytest.raises(GraphError, match="is not a joined graph's id"):
        joined_id_parts(node_id)
