"""A session's execution graph as data: its components in the order they
run, what each needs, wraps, brings along, reads and writes, the calls of
each phase of a run, and the session's bindings.

`components.graph.execution_graph_of` builds it from the same resolution and
order the session uses; `ExecutionGraph.text()` is the text a session prints
when it starts (`show_execution_graph`), so the two can never disagree.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any


@dataclass(frozen=True)
class ContextKey:
    """An `iteration_context` key a component reads or writes, and the name
    it knows the key by (its `run` argument, or its output)."""

    name: str
    key: str

    @property
    def label(self) -> str:
        return self.key if self.name == self.key else f"{self.key} (as {self.name})"


@dataclass(frozen=True)
class Dependency:
    """A component another requires: its category (`resource`, `hook`,
    `step`) and the instance it is given."""

    category: str
    target: str


@dataclass(frozen=True)
class AwaitedDependency:
    """A dependency on an instance an import would bring from a checkpoint
    not read here: what is `asked`, the instance it is given (`target`), and
    each import that may bring that (`imports`, their entries' keys): the one
    importing it by that name, else every one that names what it brings so."""

    asked: str
    target: str
    imports: tuple[str, ...]


@dataclass(frozen=True)
class ExecutionNode:
    """One component of the session. `name` is its instance name, `id` its
    category and name (`Resource.data_manager#train`), `component` the
    registered component it is, `category` `resource`, `hook` or `step`.
    `activates` names what it brings along as the session shows it (an
    active one by its id); `cadence` is an iteration hook's `call_every`
    (None for anything else).

    In a planned graph (`ExecutionGraph.planned`), `keys_unknown` says why
    context keys of a component are not known before it is built (`reads`
    and `writes` hold those that are), `keys_at_launch` that nothing is
    wrong then: a launch gives the settings they depend on.
    `order_unknown` says why a step's place in the run order is not known:
    its own keys, or those of a step it may run after. `cadence_unknown`:
    its constructor sets its cadence. `tier` is a hook's `HookTier`, lower
    case (`outermost`, `default`; None for anything else): the iteration
    hooks are called tier by tier, outermost first. `config_problem` says
    why its config is refused (planned keeping invalid components; it is
    then planned with the settings that can be read); None when it parses."""

    name: str
    id: str
    component: str
    category: str
    requires: tuple[Dependency, ...]
    wraps: tuple[str, ...]
    activates: tuple[str, ...]
    reads: tuple[ContextKey, ...]
    writes: tuple[ContextKey, ...]
    cadence: int | None
    keys_unknown: str | None = None
    keys_at_launch: bool = False
    order_unknown: str | None = None
    cadence_unknown: bool = False
    tier: str | None = None
    config_problem: str | None = None
    #: Each deprecated key its config writes (an imported one's: its
    #: `imported_config`), and what to do instead (planned;
    #: `component_config_deprecations`): nothing is wrong with it yet.
    config_deprecations: tuple[str, ...] = ()
    #: What is deprecated in how its class says its context keys, and what to
    #: do instead (planned; `iteration_keys.key_method_deprecations`): it still works.
    code_deprecations: tuple[str, ...] = ()
    #: Why each dependency nothing fills is not (planned keeping invalid
    #: components: left out of the plan); empty when every one is filled.
    unfilled: tuple[str, ...] = ()
    #: Each dependency on an instance an import would bring from a
    #: checkpoint not readable here: whether it is filled is known when the
    #: session is built (a warning, not a problem); empty otherwise.
    unavailable: tuple[str, ...] = ()
    #: Each such dependency, and the imports that may bring what it is
    #: given; those of a checkpoint a launch gives too, where nothing is wrong.
    awaited: tuple[AwaitedDependency, ...] = ()
    #: Why nothing orders this step (planned keeping invalid components: it
    #: runs first); None when something does, or for anything else.
    unplaced: str | None = None
    #: What else the session would refuse this component for (planned
    #: keeping invalid components): a key another writes too, a cycle it is
    #: in, a cadence that cannot be; empty when nothing.
    refused: tuple[str, ...] = ()
    #: A default instance the session does not write (planned): the values
    #: it gets, which writing its entry replaces; None for anything else.
    default_config: dict[str, Any] | None = None
    #: An imported instance (planned): the config its checkpoint rebuilds it
    #: with, as recorded; None when that cannot be read, or for anything else.
    imported_config: dict[str, Any] | None = None


@dataclass(frozen=True)
class ExecutionEdge:
    """A relation between two components (`kind`: requires, wraps,
    companion, reads -- `edges.EdgeKind`'s values), by instance name; for
    `reads`, `asked` is the key."""

    source: str
    target: str
    kind: str
    asked: str


@dataclass(frozen=True)
class ExecutionCall:
    """One call of a phase: the component (by instance name) and its method."""

    node: str
    method: str


@dataclass(frozen=True)
class SessionRoleBinding:
    """A session-wide binding (`role_bindings`): the role, what it is bound
    to, and the consumers whose local dependencies it reaches (a deprecated
    use, which the session's check warns about)."""

    role: str
    target: str
    local_to: tuple[str, ...]


@dataclass(frozen=True)
class ConsumerBinding:
    """One consumer's own wiring (`dependency_bindings`)."""

    consumer: str
    role: str
    target: str


@dataclass(frozen=True)
class DataflowKey:
    """An `iteration_context` key, its writer and its readers (by id)."""

    key: str
    writer: str | None
    readers: tuple[str, ...]


@dataclass(frozen=True)
class ImportedComponent:
    """A component `import_components` brought in, and that entry's key."""

    instance: str
    entry: str


@dataclass(frozen=True)
class ImportPreview:
    """One configured import, and why its instances are not planned, if so:
    `problem`, its checkpoint cannot be read here or (`refused`) it cannot
    be imported as it is written, so a launch refuses it too; `at_launch`, nothing is
    wrong, a launch gives or finds its checkpoint (`ask_at_launch`, a launch's
    checkpoint not on this machine). `instances`: what the session calls each
    resource it imports, as far as that is known (not planned, only one named
    by a registered component: a label says nothing of what it imports)."""

    entry: str
    path: tuple[str | int, ...]
    checkpoint: str | None
    problem: str | None = None
    at_launch: str | None = None
    instances: tuple[str, ...] = ()
    refused: bool = False

    @property
    def instance(self) -> str | None:
        """The first of `instances`: the only one, but for an import that
        lists several components."""
        return next(iter(self.instances), None)


@dataclass(frozen=True)
class ExecutionGraph:
    """The session's components and the calls of a run, in order."""

    session_type: str
    #: None: decided when the session is built (from `epochs`).
    max_iterations: int | None
    epochs: int | None
    #: Every component, in the order the session runs them.
    nodes: tuple[ExecutionNode, ...]
    edges: tuple[ExecutionEdge, ...]
    role_bindings: tuple[SessionRoleBinding, ...]
    consumer_bindings: tuple[ConsumerBinding, ...]
    imported: tuple[ImportedComponent, ...]
    dataflow: tuple[DataflowKey, ...]
    #: Resources' `setup`, then session hooks' `pre_session`.
    setup: tuple[ExecutionCall, ...]
    pre_iteration: tuple[ExecutionCall, ...]
    steps: tuple[ExecutionCall, ...]
    post_iteration: tuple[ExecutionCall, ...]
    #: Session hooks' `post_session`, then resources' `teardown`.
    teardown: tuple[ExecutionCall, ...]
    #: Worked out from a config, nothing built (`plan_execution_graph`):
    #: what only a constructor sets is not known (see `ExecutionNode`).
    planned: bool = False
    #: What the session cannot build yet that is no one component's (planned
    #: keeping invalid components: a name nothing is registered under, a
    #: session-wide binding to none, its session_config); empty otherwise.
    problems: tuple[str, ...] = ()

    import_previews: tuple[ImportPreview, ...] = ()

    def node(self, name: str) -> ExecutionNode:
        return next(node for node in self.nodes if node.name == name)

    def as_json(self) -> dict[str, Any]:
        """The graph as JSON-able data (`from_json` reads it back)."""
        return asdict(self)

    @classmethod
    def from_json(cls, data: dict[str, Any]) -> ExecutionGraph:
        """The graph `as_json` wrote."""
        def calls(name: str) -> tuple[ExecutionCall, ...]:
            return tuple(ExecutionCall(**item) for item in data[name])

        def node(item: dict) -> ExecutionNode:
            return ExecutionNode(**{
                **item,
                "requires": tuple(Dependency(**dependency) for dependency in item["requires"]),
                "wraps": tuple(item["wraps"]), "activates": tuple(item["activates"]),
                "reads": tuple(ContextKey(**key) for key in item["reads"]),
                "writes": tuple(ContextKey(**key) for key in item["writes"]),
                "config_deprecations": tuple(item.get("config_deprecations", ())),
                "code_deprecations": tuple(item.get("code_deprecations", ())),
                "unfilled": tuple(item.get("unfilled", ())),
                "refused": tuple(item.get("refused", ())),
                "unavailable": tuple(item.get("unavailable", ())),
                "awaited": tuple(AwaitedDependency(**{**dependency, "imports": tuple(dependency["imports"])})
                                 for dependency in item.get("awaited", ())),
            })

        return cls(
            session_type=data["session_type"], max_iterations=data["max_iterations"],
            epochs=data["epochs"], planned=data["planned"], problems=tuple(data.get("problems", ())),
            nodes=tuple(node(item) for item in data["nodes"]),
            edges=tuple(ExecutionEdge(**item) for item in data["edges"]),
            role_bindings=tuple(SessionRoleBinding(**{**item, "local_to": tuple(item["local_to"])})
                                for item in data["role_bindings"]),
            consumer_bindings=tuple(ConsumerBinding(**item) for item in data["consumer_bindings"]),
            imported=tuple(ImportedComponent(**item) for item in data["imported"]),
            import_previews=tuple(ImportPreview(**{**item, "path": tuple(item["path"]),
                                                   "instances": tuple(item.get("instances", ()))})
                                  for item in data.get("import_previews", ())),
            dataflow=tuple(DataflowKey(**{**item, "readers": tuple(item["readers"])})
                           for item in data["dataflow"]),
            setup=calls("setup"), pre_iteration=calls("pre_iteration"), steps=calls("steps"),
            post_iteration=calls("post_iteration"), teardown=calls("teardown"),
        )

    def text(self) -> str:
        """The execution graph as a session prints it."""
        lines = [
            f"{self.session_type.upper()} SESSION EXECUTION GRAPH",
            "================================",
            f"Max iterations: {'set when the session is built' if self.max_iterations is None else self.max_iterations}"
            + ("" if self.epochs is None
               else f" (from {self.epochs} epoch{'' if self.epochs == 1 else 's'})"),
        ]
        if self.role_bindings or self.consumer_bindings:
            lines.extend(["", "ROLE BINDINGS"])
            lines.extend(
                f"  {binding.role} -> {binding.target}"
                + (f" (deprecated: local to {', '.join(binding.local_to)})" if binding.local_to else "")
                for binding in self.role_bindings)
            lines.extend(f"  {binding.consumer}: {binding.role} -> {binding.target}"
                         for binding in self.consumer_bindings)
        if self.imported:
            lines.extend(["", "IMPORTED"])
            lines.extend(f"  {item.instance} <- {item.entry}" for item in self.imported)
        if self.dataflow:
            lines.extend(["", "DATAFLOW"])
            lines.extend(f"  {item.key}: {item.writer or '(no writer)'} -> "
                         f"{', '.join(item.readers) or '(not read)'}" for item in self.dataflow)
        lines.extend(["", "START", "  |", "  +-- SETUP"])
        self._calls(lines, "  |   ", self.setup)
        lines.extend(["  |", f"  +-- ITERATION (repeats 1..{self.max_iterations})", "  |   |",
                      "  |   +-- PRE-ITERATION"])
        self._calls(lines, "  |   |   ", self.pre_iteration)
        lines.extend(["  |   |", "  |   +-- STEPS"])
        self._calls(lines, "  |   |   ", self.steps)
        lines.extend(["  |   |", "  |   +-- POST-ITERATION"])
        self._calls(lines, "  |       ", self.post_iteration)
        lines.extend(["  |", "  +-- TEARDOWN"])
        self._calls(lines, "      ", self.teardown)
        lines.extend(["  |", "END"])
        return "\n".join(lines)

    def _calls(self, lines: list[str], prefix: str, calls: tuple[ExecutionCall, ...]) -> None:
        if not calls:
            lines.append(f"{prefix}(none)")
            return
        for index, call in enumerate(calls, start=1):
            node = self.node(call.node)
            annotations = []
            if node.requires:
                annotations.append("requires: " + ", ".join(
                    f"{dependency.category.capitalize()}.{dependency.target}" for dependency in node.requires))
            if node.wraps:
                annotations.append("wraps: " + ", ".join(f"Hook.{target}" for target in node.wraps))
            if node.activates:
                annotations.append(f"activates: {', '.join(node.activates)}")
            if call.method in {"run", "pre_iteration_callback"} and node.writes:
                annotations.append(f"writes: {', '.join(key.label for key in node.writes)}")
            if call.method in {"run", "post_iteration_callback"} and node.reads:
                annotations.append(f"reads: {', '.join(key.label for key in node.reads)}")
            if call.method in {"pre_iteration_callback", "post_iteration_callback"}:
                annotations.append(f"cadence: {_cadence(node.cadence)}")
            if node.keys_unknown is not None:
                annotations.append("keys: set when it is built")
            annotation = f" [{'; '.join(annotations)}]" if annotations else ""
            lines.append(f"{prefix}{index:02d}. {node.id}.{call.method}(){annotation}")


def _cadence(call_every: int | None) -> str:
    if call_every is None:
        return "set when it is built"
    if call_every == 1:
        return "every iteration"
    return f"first, every {call_every}, final"
