"""The components sides are made of, as one graph (`components_compared`).

A session is components joined by arrows: what a component needs, what it
reads from another, what it brings along, what it wraps (its execution
graph, `naavik.components.execution_graph`). Two sides' graphs laid over
each other say what the settings alone do not: which components both have,
which only one has, and how those hang on the rest.

One node per component instance, by its name; a name that holds another
registered component on some side is two nodes (they are different
components). Each node says which sides have it and, from the sides
answer (`sides.ComponentRead`), which of its settings differ and who agrees.
The session's own entries (`session_config`, ...) are one more node. An
arrow says which sides have it. The graph is a `naavik.graphs.Graph`, the
model the file-and-launch graph has, so one drawing draws both.

A side's components are those of the session file it picks, as written now;
else of the session its first run ran. They are worked out with the
project's code in its own process (`isolated_project.plan_execution_graph`);
a side whose session cannot be planned (its code is not importable here) has
the components its session lists, without arrows and of a kind not known
unless another side says it, and that is said.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Sequence

from naavik.graphs import Edge, Graph, Node, Relation, Schema

if TYPE_CHECKING:
    from naavik.comparison.sides import Sides
    from naavik.components.execution_graph import ExecutionGraph

#: The kinds of node: a component's category in its execution graph (`component`: not known, its session could
#: not be planned), and the session's own entries.
STEP, HOOK, RESOURCE, COMPONENT, SETTINGS = "step", "hook", "resource", "component", "settings"
#: The arrows, the execution graph's (`components.edges.EdgeKind`): source needs target; source wraps target;
#: source brings target along; source reads a key target writes.
REQUIRES, WRAPS, COMPANION, READS = (Relation(name, (STEP, HOOK, RESOURCE), (STEP, HOOK, RESOURCE))
                                     for name in ("requires", "wraps", "companion", "reads"))
COMPONENTS_SCHEMA = Schema((STEP, HOOK, RESOURCE, COMPONENT, SETTINGS), (REQUIRES, WRAPS, COMPANION, READS))

#: The node of the session's own entries.
SETTINGS_NODE = "settings"


@dataclass(frozen=True)
class ComponentCompared:
    """A node's data: the component instance `name` (the session's own entries: "session settings"), the
    registered component it is (None for the session's own entries), the sides that have it (by index), its
    settings that differ among the sides (`Sides.facts`, by index), and the sides that have it in groups that
    agree on all of them (one group: the same wherever it is)."""

    name: str
    component: str | None
    sides: tuple[int, ...]
    facts: tuple[int, ...] = ()
    groups: tuple[tuple[int, ...], ...] = ()


@dataclass(frozen=True)
class Listed:
    """A side's components as its session lists them, where it cannot be planned: what `components_compared`
    reads of an execution graph, with no arrows and no categories."""

    nodes: tuple[Any, ...]
    edges: tuple = ()

    @classmethod
    def of(cls, session: Any) -> "Listed":
        from types import SimpleNamespace

        from naavik.config_files.edits import session_components

        return cls(tuple(SimpleNamespace(name=found.instance, component=found.component, category=None)
                         for found in session_components(session)))


@dataclass(frozen=True)
class ComponentsCompared:
    """`components_compared`'s answer: the graph (each node's `data` a `ComponentCompared`); for each of its
    edges, the sides that have it and, of a `reads` arrow, the keys read (`asked`); what each side's components
    were read from (None: not known, see `problems`)."""

    graph: Graph
    edge_sides: tuple[tuple[int, ...], ...]
    asked: tuple[tuple[str, ...], ...]
    read_from: tuple[str | None, ...]
    problems: tuple[str, ...] = ()


def components_compared(found: "Sides", planned: Sequence["ExecutionGraph | Listed | None"],
                        read_from: Sequence[str | None] = (), problems: Sequence[str] = ()) -> ComponentsCompared:
    """The sides of `found` laid over each other (see the module): `planned`, each side's execution graph (None:
    not known; a `Listed`: its components alone)."""
    differing = {item.component: item for item in found.components}
    # A name holding one registered component everywhere is one node; holding several, one node each.
    held: dict[str, dict[str, list[int]]] = {}
    category: dict[tuple[str, str], str] = {}
    for side, graph in enumerate(planned):
        for node in (graph.nodes if graph is not None else ()):
            held.setdefault(node.name, {}).setdefault(node.component, []).append(side)
            if node.category is not None:
                category.setdefault((node.name, node.component), node.category)

    def node_id(name: str, component: str) -> str:
        return f"component:{name}" if len(held[name]) == 1 else f"component:{name}@{component}"

    def agreeing(name: str | None, sides: Sequence[int]) -> tuple[tuple[int, ...], tuple[tuple[int, ...], ...]]:
        """(the settings of `name` that differ, the groups of `sides` that agree on them)."""
        read = differing.get(name)
        if read is None:
            return (), (tuple(sides),)
        groups = tuple(tuple(side for side in group if side in sides) for group in read.groups)
        return read.facts, tuple(group for group in groups if group)

    known = tuple(side for side, graph in enumerate(planned) if graph is not None)
    nodes = []
    if known:
        facts, groups = agreeing(None, known)
        nodes.append(Node(SETTINGS_NODE, SETTINGS, ComponentCompared("session settings", None, known, facts, groups)))
    for name, components in held.items():
        for component, sides in components.items():
            # Two components under one name agree on nothing: each is whole on its own sides.
            facts, groups = agreeing(name, sides) if len(components) == 1 else ((), (tuple(sides),))
            nodes.append(Node(node_id(name, component), category.get((name, component), COMPONENT),
                              ComponentCompared(name, component, tuple(sides), facts, groups)))
    joined: dict[tuple[str, str, str], tuple[list[int], list[str]]] = {}
    for side, graph in enumerate(planned):
        if graph is None:
            continue
        of = {node.name: node.component for node in graph.nodes}
        for edge in graph.edges:
            if edge.source not in of or edge.target not in of or edge.kind not in COMPONENTS_SCHEMA.relation_names():
                continue
            key = (node_id(edge.source, of[edge.source]), node_id(edge.target, of[edge.target]), edge.kind)
            sides, asked = joined.setdefault(key, ([], []))
            if side not in sides:
                sides.append(side)
            if edge.kind == READS.name and edge.asked not in asked:
                asked.append(edge.asked)
    return ComponentsCompared(
        Graph(COMPONENTS_SCHEMA, tuple(nodes), tuple(Edge(*key) for key in joined)),
        tuple(tuple(sides) for sides, _ in joined.values()), tuple(tuple(asked) for _, asked in joined.values()),
        tuple(read_from) or (None,) * len(planned), tuple(problems))


def sessions_of(found: "Sides", *, root: str | os.PathLike, receipts_dir: str | os.PathLike | None = None
                ) -> tuple[tuple[str | None, dict | None], ...]:
    """What each side's components are read from, and that session: the session file it picks, as written now
    (`file:<path>`); else the session its first run ran (`experiment:...`); (None, None): neither."""
    from naavik.comparison.effective import ComparisonError, session_file_now
    from naavik.comparison.picks import SESSION_FILE, configs_of

    made: list[tuple[str | None, dict | None]] = []
    for side in found.sides:
        path = next((pick.path for pick in side.picks if pick.kind == SESSION_FILE), None)
        if path is not None:
            try:
                made.append((f"file:{path}", session_file_now(root, path).session))
            except ComparisonError:
                made.append((None, None))
            continue
        experiment = next(iter(side.experiments), None)
        config = configs_of([experiment], receipts_dir=receipts_dir).get(experiment) if experiment else None
        made.append((experiment, config.session) if config is not None and config.session is not None
                    else (None, None))
    return tuple(made)


def compare_components(found: "Sides", *, root: str | os.PathLike,
                       receipts_dir: str | os.PathLike | None = None) -> ComponentsCompared:
    """`components_compared` of `found`, each side's session planned with the project's code at `root`."""
    from naavik.components.isolated_project import ProjectCodeError, plan_execution_graph
    from naavik.launcher.errors import HpcError

    planned: list[Any] = []
    problems: list[str] = []
    sessions = sessions_of(found, root=root, receipts_dir=receipts_dir)
    kept: dict[int, Any] = {}       # sides of one session object plan once
    for side, (source, session) in zip(found.sides, sessions):
        if session is None:
            planned.append(None)
            problems.append(f"{side.name}: its components are not known (no session file picked, and no run "
                            "whose session is recorded)")
            continue
        try:
            if id(session) not in kept:
                kept[id(session)] = plan_execution_graph(root, session, keep_invalid_components=True)
            planned.append(kept[id(session)])
        except (HpcError, ProjectCodeError, ValueError) as error:
            planned.append(Listed.of(session))
            problems.append(f"{side.name}: its components are those its session lists, without what joins them "
                            f"({source} cannot be planned: {error})")
    return components_compared(found, planned, [source for source, _ in sessions], problems)
