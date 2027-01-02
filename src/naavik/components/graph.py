from collections import deque
from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from naavik.components.base import (
    Component,
    ComponentDependencyError,
    Hook,
    HookTier,
    IterationHook,
    Resource,
    SessionHook,
    Step,
)
from naavik.components.edges import (
    EdgeKind,
    context_keys_of,
    context_mapping,
    declared_edges,
    given_instance,
    is_valid_cadence,
    iteration_cadence,
    resolve_component_name,
    takes_part_in_iterations,
)
from naavik.components.execution_graph import (
    ConsumerBinding,
    ContextKey,
    DataflowKey,
    Dependency,
    ExecutionCall,
    ExecutionEdge,
    ExecutionGraph,
    ExecutionNode,
    ImportedComponent,
    SessionRoleBinding,
)
from naavik.components.iteration_keys import SIDES, KeysNotKnown, planned_keys
from naavik.components.naming import implementation_of

if TYPE_CHECKING:
    from naavik.components.registry import RoleDeclaration


#: What a declaration, a binding or a config value that cannot work raises.
REFUSALS = (RuntimeError, TypeError, ValueError)


@dataclass
class GraphGaps:
    """What a graph planned to be fixed cannot run with, noted here instead
    of raised, the rest placed around it: given to the sort and the graph,
    nothing of a session's own components stops either. `unfilled`: the
    (instance, dependency asked) pairs left out of the plan already. By
    instance name: `unplaced`, a step nothing orders (it runs first) -> why;
    `missing_reads`, a reader -> why each key nothing writes is missing;
    `refused`, a component -> every other reason the session would refuse it
    (a key two write is said on both; a cycle on each in it)."""

    unfilled: Collection[tuple[str, str]] = frozenset()
    unplaced: dict[str, str] = field(default_factory=dict)
    missing_reads: dict[str, list[str]] = field(default_factory=dict)
    refused: dict[str, list[str]] = field(default_factory=dict)


def _refuse(gaps: GraphGaps | None, error: Exception, *components) -> None:
    """Raise `error`, or note it on each of `components` (`gaps`)."""
    if gaps is None:
        raise error
    for component in components:
        reasons = gaps.refused.setdefault(component.name, [])
        if str(error) not in reasons:
            reasons.append(str(error))


class ComponentKeys:
    """The context keys of a session's components. Of a live one, as the
    session uses them. Of a planned one (its constructor not run), as its
    class says them of the settings that can be read, worked out here once:
    `unknown` says why the others are not known (instance name -> the side,
    `reads` or `writes` -> why); with `gaps`, a refused answer is noted
    there and leaves that side unknown."""

    def __init__(self, components, *, planned: bool, binding_resolver, nodes_by_name, gaps: GraphGaps | None = None):
        self.unknown: dict[str, dict[str, KeysNotKnown]] = {}
        self._planned: dict[tuple[str, str], dict[str, str] | None] = {}
        if not planned:
            return
        for component in components:
            given = _planned_prerequisites(component, binding_resolver, nodes_by_name)
            for side in SIDES:
                self._planned[component.name, side] = self._worked_out(component, side, given, gaps)

    def _worked_out(self, component, side: str, given: Mapping[str, Any], gaps) -> dict[str, str] | None:
        try:
            return planned_keys(component, side, lambda: context_mapping(component, side, given))
        except KeysNotKnown as error:
            self.unknown.setdefault(component.name, {})[side] = error
        except REFUSALS as error:
            _refuse(gaps, error, component)
            self.unknown.setdefault(component.name, {})[side] = KeysNotKnown(str(error))
        return None

    def of(self, component, side: str) -> dict[str, str] | None:
        """Name -> key; None: not known."""
        planned = (component.name, side)
        return self._planned[planned] if planned in self._planned else context_mapping(component, side)

    def known(self, component, side: str) -> tuple[str, ...]:
        """The keys alone, as far as they are known."""
        return tuple((self.of(component, side) or {}).values())


def _planned_prerequisites(component, binding_resolver, nodes_by_name) -> dict[str, Component]:
    """The planned components `component` would be handed, by the name it
    asks for each; one nothing fills is left out (that is said elsewhere)."""
    given = {}
    for edge in declared_edges(component):
        if edge.kind is not EdgeKind.REQUIRES:
            continue
        try:
            _, node = _resolve_to_node(binding_resolver, nodes_by_name, component, edge.asked)
        except ComponentDependencyError:
            continue
        if node is not None:
            given[edge.asked] = node
    return given


def _resolve_to_node(binding_resolver, nodes_by_name, consumer, name):
    """Return the node satisfying `name` for `consumer`, and the name tried.

    A live consumer that was already handed an instance for `name` is
    answered with that instance: what it holds is what it uses, whatever the
    bindings would say now -- a hand-registered sibling, or a checkpoint
    restored with the wiring it recorded, must not make it ambiguous.
    Otherwise resolution is `resolve_component_name`, the one the session
    uses: the consumer's own wiring first, then the sole node the name can
    mean, and an error naming the candidates when several could. The node is
    None when nothing active answers to the name, for the caller to report.
    """
    given = given_instance(consumer, name)
    if given is not None:
        return given, nodes_by_name.get(given)
    resolved_name = resolve_component_name(
        binding_resolver,
        name,
        consumer=getattr(consumer, "name", None),
        active=nodes_by_name,
    )
    return resolved_name, nodes_by_name.get(resolved_name)


def _is_component_type(
        component: Component | type[Component],
        component_type: type[Component],
) -> bool:
    if isinstance(component, type):
        return issubclass(component, component_type)
    return isinstance(component, component_type)


def _validate_wrapping_lifecycle(
        wrapper: Component | type[Component],
        wrapped: Component | type[Component],
        *,
        session_scoped: bool,
) -> None:
    shares_session_phase = (
        _is_component_type(wrapper, SessionHook)
        and _is_component_type(wrapped, SessionHook)
    )
    shares_iteration_phase = (
        _is_component_type(wrapper, IterationHook)
        and _is_component_type(wrapped, IterationHook)
    )
    if not shares_session_phase and not shares_iteration_phase:
        raise RuntimeError(
            f"Hook '{wrapper.name}' cannot wrap Hook '{wrapped.name}' because "
            "they do not share a lifecycle phase"
        )

    if not session_scoped or not shares_iteration_phase:
        return

    missing = object()
    wrapper_cadence = getattr(wrapper, "call_every", missing)
    wrapped_cadence = getattr(wrapped, "call_every", missing)
    valid_cadences = (
        is_valid_cadence(wrapper_cadence) and is_valid_cadence(wrapped_cadence)
    )
    if (
            wrapper_cadence is missing
            or wrapped_cadence is missing
            or not valid_cadences
            or wrapper_cadence % wrapped_cadence != 0
    ):
        wrapper_value = (
            "<missing>" if wrapper_cadence is missing
            else repr(wrapper_cadence)
        )
        wrapped_value = (
            "<missing>" if wrapped_cadence is missing
            else repr(wrapped_cadence)
        )
        raise RuntimeError(
            f"Wrapping iteration hooks '{wrapper.name}' and '{wrapped.name}' "
            "require the wrapper call_every to be a positive multiple of the "
            "wrapped Hook call_every; "
            f"got {wrapper_value} and {wrapped_value}"
        )


def topological_sort_components(
        *,
        binding_resolver,
        registry: Mapping[str, type[Component]],
        components: Iterable[Component | type[Component]] | None,
        roles: "Mapping[str, RoleDeclaration] | None" = None,
        session_type: str | None = None,
        planned: bool = False,
        gaps: GraphGaps | None = None,
) -> dict[str, int]:
    """Each component's place in the run (component id -> index).
    `gaps` given: what would be refused is noted there instead, and every
    component is placed (`GraphGaps`).

    `planned`: the components are planned, not built
    (`PlannedComponent.unconstructed_instance`): what a constructor would
    set is not there, so what a component reads or writes by it is not known
    here (`ComponentKeys`), a cadence it would set is not checked, and a
    read no known component writes is no error while any component's keys
    are unknown."""
    # Imported lazily: diagnostics imports the registry, which imports graph.
    from naavik.components.diagnostics import (
        explain_missing_component,
        missing_dependency_message,
        undeclared_role_message,
        with_explanation,
    )

    roles = roles or {}
    session_scoped = components is not None
    selected_components = (
        list(registry.values())
        if components is None
        else list(components)
    )

    prerequisites_graph: dict[str, list[str]] = {
        component.id: [] for component in selected_components
    }
    # Which node answers to a name. Sorting a session these are instances, so
    # two instances of one component are two nodes; sorting the registry
    # itself they are the classes. Either way a node is found by its own
    # `name`, which is why an edge cannot be resolved to the registered class
    # -- that would collapse every instance of a component onto one node.
    nodes_by_name = {
        component.name: component
        for component in selected_components
    }
    active_names = set(nodes_by_name)
    # Why each edge exists, so a cycle can be reported as a chain of reasons.
    # Keyed (dependent id, prerequisite id).
    edge_reasons: dict[tuple[str, str], str] = {}

    # Keys are what the session's instances declare; the registry-wide sort
    # has no instances, and unrelated classes may well share key names.
    keys = ComponentKeys(selected_components, planned=planned, binding_resolver=binding_resolver,
                         nodes_by_name=nodes_by_name, gaps=gaps)
    unknown = keys.unknown
    context_keys = _checked_keys(selected_components, keys, gaps) if session_scoped else {}
    writers = _checked_writers(nodes_by_name, context_keys, gaps)

    def order_edge(component, edge, writes, wrapped_targets) -> None:
        """Check one edge and order its two ends; raises what refuses it."""
        if edge.kind is EdgeKind.READS:
            _add_read_edge(
                component, edge, writes, writers, nodes_by_name,
                prerequisites_graph, edge_reasons, planned=planned, unknown=unknown,
                gaps=gaps,
            )
            return

        if session_scoped and edge.kind is EdgeKind.REQUIRES:
            undeclared = undeclared_role_message(
                category=edge.expected_type, name=edge.asked, roles=roles,
                session_type=session_type, consumer=component,
            )
            if undeclared is not None:
                raise RuntimeError(undeclared)

        resolved_name, node = _resolve_to_node(
            binding_resolver, nodes_by_name, component, edge.asked,
        )
        # A name may identify an instance; the class it is an instance
        # of is what the registry holds.
        registered_class = registry.get(implementation_of(resolved_name))

        if edge.kind is EdgeKind.COMPANION:
            # Companions add no ordering edge; they are checked here
            # because this is where every way a session comes to hold
            # its components -- activation, hand registration, restore --
            # converges.
            _check_companion(
                component, edge.asked, resolved_name, node,
                registered_class, session_scoped, session_type,
                active_names, explain_missing_component, with_explanation,
            )
            return

        is_wrap = edge.kind is EdgeKind.WRAPS
        required_type = edge.expected_type
        if (
                registered_class is None
                or not issubclass(registered_class, required_type)
        ):
            described = (
                missing_dependency_message(
                    category=required_type,
                    name=edge.asked,
                    resolved_name=resolved_name,
                    roles=roles,
                    consumer=component,
                )
                if registered_class is None else None
            )
            if described is not None:
                raise RuntimeError(described)
            raise RuntimeError(with_explanation(
                (
                    f"invalid wraps target! Hook '{edge.asked}' resolves "
                    f"to '{resolved_name}', which is not registered as a "
                    "Hook."
                    if is_wrap else
                    f"unmet dependency! {required_type.__name__} "
                    f"'{edge.asked}' resolves to '{resolved_name}', which "
                    f"is not registered as a {required_type.__name__}."
                ),
                explain_missing_component(
                    edge.asked,
                    resolved_name,
                    expected_type=required_type,
                    session_type=session_type,
                    consumer=component,
                ),
            ))

        target_id = node.id if node is not None else registered_class.id
        if is_wrap:
            if target_id == component.id:
                raise RuntimeError(
                    f"Hook '{component.name}' cannot wrap itself"
                )
            if target_id in wrapped_targets:
                raise RuntimeError(
                    f"Hook '{component.name}' wraps Hook '{resolved_name}' "
                    "more than once after component binding resolution"
                )
            wrapped_targets.add(target_id)

        if session_scoped and node is None:
            raise RuntimeError(with_explanation(
                (
                    f"invalid wraps target! Hook '{edge.asked}' resolves "
                    f"to '{resolved_name}', which is not configured in "
                    "this session."
                    if is_wrap else
                    f"unmet dependency! {required_type.__name__} "
                    f"'{edge.asked}' resolves to '{resolved_name}', which "
                    "is not configured in this session."
                ),
                explain_missing_component(
                    edge.asked,
                    resolved_name,
                    expected_type=required_type,
                    session_type=session_type,
                    consumer=component,
                    active_names=active_names,
                ),
            ))

        if is_wrap:
            _validate_wrapping_lifecycle(
                component,
                node if node is not None else registered_class,
                session_scoped=session_scoped,
            )
        _add_execution_edge(
            component.id, target_id, edge,
            prerequisites_graph, edge_reasons,
        )

    # Orders a refused edge still says (a plan going past it): kept where they close no cycle.
    wanted: list[tuple[str, str, str]] = []
    for component in selected_components:
        reads, writes = context_keys.get(component.name, ((), ()))
        wrapped_targets: set[str] = set()
        for edge in declared_edges(component, reads):
            if gaps is not None and (component.name, edge.asked) in gaps.unfilled:
                continue
            try:
                order_edge(component, edge, writes, wrapped_targets)
            except REFUSALS as error:
                _refuse(gaps, error, component)
                wanted += _order_wanted(component, edge, writers, nodes_by_name, binding_resolver)
            else:
                if edge.kind is EdgeKind.READS and len(writers.get(edge.asked, ())) > 1:
                    wanted += _order_wanted(component, edge, writers, nodes_by_name, binding_resolver)
    for dependent, prerequisite, reason in wanted:
        if not _waits_on(prerequisite, dependent, prerequisites_graph):
            prerequisites_graph[dependent].append(prerequisite)
            edge_reasons.setdefault((dependent, prerequisite), reason)

    if session_scoped:
        # The runtime takes every iteration hook's cadence modulo the
        # iteration, wrapping or reading or neither; validate them all.
        for component in selected_components:
            if isinstance(component, IterationHook):
                if planned and not hasattr(component, "call_every"):
                    continue        # set by its constructor
                check = iteration_cadence
            elif isinstance(component, Step):
                check = _reject_step_cadence
            else:
                continue
            try:
                check(component)
            except REFUSALS as error:
                _refuse(gaps, error, component)
        # While some keys are unknown, a step with a key of its own may well be placed by them.
        _reject_unplaced_steps(selected_components, prerequisites_graph, {*unknown, *context_keys} if unknown else (),
                               None if gaps is None else gaps.unplaced)
    if gaps is not None:
        _break_cycles(selected_components, prerequisites_graph, edge_reasons, gaps)

    dependents_graph: dict[str, list[str]] = {
        component_id: [] for component_id in prerequisites_graph
    }
    for component_id, prerequisites in prerequisites_graph.items():
        for prerequisite in prerequisites:
            dependents_graph[prerequisite].append(component_id)

    # One queue per hook tier, the outermost drained first; with one tier
    # this is a plain first-in-first-out topological sort.
    tiers = _sort_tiers(selected_components, prerequisites_graph, gaps)
    queues: dict[int, deque] = {tier: deque() for tier in sorted(set(tiers.values()))}
    prerequisite_count = {}
    for component_id, prerequisites in prerequisites_graph.items():
        prerequisite_count[component_id] = len(prerequisites)
        if prerequisite_count[component_id] == 0:
            queues[tiers[component_id]].append(component_id)

    sorted_components = []
    while any(queues.values()):
        queue = next(queue for queue in queues.values() if queue)
        front_node = queue.popleft()
        sorted_components.append(front_node)

        for dependent_id in dependents_graph[front_node]:
            prerequisite_count[dependent_id] -= 1
            if prerequisite_count[dependent_id] == 0:
                queues[tiers[dependent_id]].append(dependent_id)

    if len(sorted_components) != len(prerequisites_graph):
        remaining = {
            component_id for component_id, count in prerequisite_count.items()
            if count > 0
        }
        raise RuntimeError(
            "Cyclic dependency detected in the component graph! "
            + _describe_cycle(_cycle_among(remaining, prerequisites_graph), edge_reasons)
        )

    return {
        component_id: index
        for index, component_id in enumerate(sorted_components)
    }


def _hook_tier_of(component) -> HookTier | None:
    """A hook's tier (for a class or an instance); None for anything else."""
    cls = component if isinstance(component, type) else type(component)
    return cls.hook_tier() if issubclass(cls, Hook) else None


def _sort_tiers(components, prerequisites_graph, gaps: GraphGaps | None = None) -> dict[str, int]:
    """The tier each component is sorted in: a hook's own, or the outermost
    of the hooks that need it (a prerequisite of an outer hook comes with
    it, so nothing of an inner tier is sorted in between).

    A hook of an inner tier among an outer hook's prerequisites is refused:
    the outer hook would then not run outside it."""
    by_id = {component.id: component for component in components}
    tiers = {component_id: HookTier.DEFAULT for component_id in by_id}
    by_tier = sorted(
        (tier, component_id) for component_id, component in by_id.items()
        if (tier := _hook_tier_of(component)) is not None
    )
    for tier, component_id in by_tier:
        seen, pending = set(), [component_id]
        while pending:
            current = pending.pop()
            if current in seen:
                continue
            seen.add(current)
            own = _hook_tier_of(by_id[current])
            if own is not None and own > tier:
                _refuse(gaps, RuntimeError(
                    f"Hook '{by_id[component_id].name}' is in HookTier.{tier.name}, so "
                    "it runs outside every hook of an inner tier, but it is ordered "
                    f"after Hook '{by_id[current].name}' (HookTier.{own.name}), which "
                    "a declaration puts first (e.g. that hook wraps it): a hook "
                    "cannot be ordered after a hook of an inner tier."
                ), by_id[component_id], by_id[current])
            tiers[current] = min(tiers[current], tier)
            pending.extend(prerequisites_graph[current])
    return tiers


def _reject_step_cadence(step: Step) -> None:
    """Refuse a `call_every` on a step, which the runtime would ignore.

    Every step runs on every iteration; only an iteration hook has a
    cadence. A step setting one would still run each iteration, and a
    reader of its keys would be checked against a cadence of 1 -- a
    periodic step that is neither periodic nor reported.
    """
    if not hasattr(step, "call_every"):
        return
    raise RuntimeError(
        f"{step.id} is a Step but sets call_every={step.call_every!r}, which "
        "steps do not have: every step runs on every iteration. To run it "
        "every N iterations, make it an IterationHook with that call_every "
        "(it returns its writes from pre_iteration_callback and takes its "
        "reads in post_iteration_callback); readers of its keys are then "
        "checked against that cadence."
    )


def _reject_unplaced_steps(components, prerequisites_graph, exempt=(), noted: dict[str, str] | None = None) -> None:
    """Refuse a step with no ordering edge to any other step when others have
    one: the sort would run it first -- before `backward` and the optimizer,
    whatever its place in the configuration -- with nothing saying so.
    `exempt`: the names of steps this cannot be told of. `noted` given: each
    such step's name -> why, instead of raised."""
    steps = {component.id: component for component in components
             if isinstance(component, Step)}
    placed = set()
    for dependent, prerequisites in prerequisites_graph.items():
        for prerequisite in prerequisites:
            if dependent in steps and prerequisite in steps:
                placed.update((dependent, prerequisite))
    unplaced = [steps[step_id].name for step_id in steps
                if step_id not in placed and steps[step_id].name not in exempt]
    if not placed or not unplaced:
        return
    message = (
        f"Steps with no place in the iteration: {', '.join(map(repr, unplaced))}. "
        "Steps are ordered only by what they declare, and these neither read a "
        "key another step writes, write one another step reads, nor require or "
        "are required by another step, so they would run first. Place each: "
        "declare the keys it reads (@reads) or the step it runs after "
        '(@requires_step("optimizer_step"), say). See "Ordering by dataflow" '
        "in docs/guide/02-wiring-components.md."
    )
    if noted is None:
        raise RuntimeError(message)
    noted.update(dict.fromkeys(unplaced, message))


def _add_execution_edge(
        source_id: str,
        target_id: str,
        edge,
        prerequisites_graph: dict[str, list[str]],
        edge_reasons: dict[tuple[str, str], str],
) -> None:
    """Record that `source` runs after (or, for a wrap, before) `target`."""
    if edge.execution == "after":
        prerequisites_graph[source_id].append(target_id)
        edge_reasons.setdefault((source_id, target_id), edge.reason)
    elif edge.execution == "before":
        prerequisites_graph[target_id].append(source_id)
        edge_reasons.setdefault((target_id, source_id), "wrapped by")


def _checked_keys(components, keys_of: ComponentKeys, gaps: GraphGaps | None) -> dict:
    """`context_keys_of`; with `gaps`, a component it refuses keeps the keys
    it declares when it can take part in an iteration, else has none."""
    if gaps is None:
        return context_keys_of(components, keys_of.of)
    keys: dict = {}
    for component in components:
        try:
            keys.update(context_keys_of([component], keys_of.of))
        except REFUSALS as error:
            _refuse(gaps, error, component)
            if takes_part_in_iterations(component):
                keys[component.name] = (keys_of.known(component, "reads"), keys_of.known(component, "writes"))
    return keys


def _checked_writers(nodes_by_name, context_keys, gaps: GraphGaps | None = None) -> dict[str, list[str]]:
    """Key -> the component that writes it.

    Two writers of one key are rejected: their order would be a guess, and a
    guess is what the resolution rules refuse to make. (With `gaps`: noted
    on both, and both listed.)
    """
    writers: dict[str, list[str]] = {}
    for name, (_, writes) in context_keys.items():
        for key in writes:
            others = [other for other in writers.get(key, ()) if other != name]
            if others:
                other = nodes_by_name[others[0]]
                _refuse(gaps, RuntimeError(
                    f"iteration_context key '{key}' is written by both "
                    f"{other.id} and {nodes_by_name[name].id}. "
                    "Each key has one writer, so the order of the two is "
                    "never guessed; have one of them write another key."
                ), other, nodes_by_name[name])
            writers[key] = [*others, name]
    return writers


def _order_wanted(component, edge, writers, nodes_by_name, binding_resolver) -> list[tuple[str, str, str]]:
    """The (dependent id, prerequisite id, reason) orders an edge a plan
    went past still says: after each step writing the key, or as declared."""
    if edge.kind is EdgeKind.READS:
        if not isinstance(component, Step):
            return []
        return [(component.id, nodes_by_name[name].id, edge.reason) for name in writers.get(edge.asked, ())
                if name != component.name and isinstance(nodes_by_name[name], Step)]
    try:
        _, node = _resolve_to_node(binding_resolver, nodes_by_name, component, edge.asked)
    except REFUSALS:
        return []
    if node is None or node.id == component.id or edge.execution is None:
        return []
    return [(component.id, node.id, edge.reason) if edge.execution == "after" else (node.id, component.id, "wrapped by")]


def _waits_on(component_id: str, other: str, prerequisites_graph) -> bool:
    """Whether `component_id` runs after `other`, directly or not (or is it)."""
    seen, pending = set(), [component_id]
    while pending:
        current = pending.pop()
        if current == other:
            return True
        if current not in seen:
            seen.add(current)
            pending.extend(prerequisites_graph[current])
    return False


def _break_cycles(components, prerequisites_graph, edge_reasons, gaps: GraphGaps) -> None:
    """Note each cycle on the components in it, and leave out one of its
    orders, so that the rest can be sorted."""
    by_id = {component.id: component for component in components}
    while True:
        remaining = set(prerequisites_graph)
        while placed := {item for item in remaining if not remaining.intersection(prerequisites_graph[item])}:
            remaining -= placed
        if not remaining:
            return
        cycle = _cycle_among(remaining, prerequisites_graph)
        _refuse(gaps, RuntimeError("Cyclic dependency detected in the component graph! "
                                   + _describe_cycle(cycle, edge_reasons)), *(by_id[item] for item in dict.fromkeys(cycle)))
        dependent, prerequisite = cycle[-2:]
        prerequisites_graph[dependent] = [item for item in prerequisites_graph[dependent] if item != prerequisite]


def _add_read_edge(
        reader,
        edge,
        reader_writes,
        writers,
        nodes_by_name,
        prerequisites_graph,
        edge_reasons,
        *,
        planned: bool = False,
        unknown: Mapping[str, Any] | None = None,
        gaps: GraphGaps | None = None,
) -> None:
    """Order a step after the writer of a key it reads, after checking the
    key is there on every iteration the reader runs.

    A hook writes in its pre-iteration callback, before every step, and
    reads in its post-iteration callback, after every step, so hooks are
    checked but add no ordering edge.
    """
    key = edge.asked
    reader_is_step = isinstance(reader, Step)
    if reader_is_step and key in reader_writes:
        raise RuntimeError(
            f"{reader.id} reads and writes iteration_context key '{key}'. A "
            f"step cannot update a key in place: write a new key (e.g. "
            f"'{key}_updated') and read that instead."
        )
    written_by = writers.get(key, [])
    if len(written_by) > 1:
        return      # refused already: which of them it reads is not known
    writer_name = written_by[0] if written_by else None
    if writer_name is None and unknown:
        return      # planned: a component whose keys are unknown may write it
    if writer_name is None:
        available = ", ".join(sorted(writers)) or "none"
        message = (
            f"{reader.id} reads iteration_context key '{key}', which no step "
            f"or hook writes. Declare @writes('{key}') on the step that "
            "produces it, or configure a built-in step that does. Keys "
            f"written in this session: {available}."
        )
        if gaps is not None:
            gaps.missing_reads.setdefault(reader.name, []).append(message)
            return
        raise RuntimeError(message)
    writer = nodes_by_name[writer_name]
    # The context is cleared after every iteration, so a reader may only run
    # on iterations its writer runs on too -- whichever of the two is a step
    # or a hook.
    if planned and not (_has_cadence(writer) and _has_cadence(reader)):
        cadences = None     # a constructor sets one of them
    elif gaps is not None and not all(isinstance(end, Step) or is_valid_cadence(end.call_every) for end in (writer, reader)):
        cadences = None     # refused on the hook whose cadence it is
    else:
        cadences = (iteration_cadence(writer), iteration_cadence(reader))
    if cadences is not None and cadences[1] % cadences[0] != 0:
        writer_cadence, reader_cadence = cadences
        raise RuntimeError(
            f"{reader.id} reads iteration_context key '{key}', which "
            f"{writer.id} writes only every {writer_cadence} iterations, but "
            f"it runs every {reader_cadence}; on the others the key would be "
            "missing. A reader's cadence must be a multiple of its writer's: "
            f"give it a call_every that is a multiple of {writer_cadence}."
        )
    if isinstance(writer, Hook):
        return
    if reader_is_step:
        _add_execution_edge(
            reader.id, writer.id, edge.resolved(writer_name),
            prerequisites_graph, edge_reasons,
        )


def _check_companion(
        component,
        asked,
        resolved_name,
        node,
        registered_class,
        session_scoped,
        session_type,
        active_names,
        explain_missing_component,
        with_explanation,
) -> None:
    if registered_class is None:
        raise RuntimeError(with_explanation(
            f"'{component.name}' activates '{asked}', which resolves to "
            f"'{resolved_name}' and is not registered.",
            explain_missing_component(
                asked,
                resolved_name,
                session_type=session_type,
                consumer=component,
            ),
        ))
    if session_scoped and node is None:
        raise RuntimeError(with_explanation(
            f"'{component.name}' activates '{asked}', which resolves to "
            f"'{resolved_name}' and is not configured in this session. "
            "Activate it too, or build the session from configuration, "
            "which brings it along.",
            explain_missing_component(
                asked,
                resolved_name,
                session_type=session_type,
                consumer=component,
                active_names=active_names,
            ),
        ))


def _cycle_among(remaining: set[str], prerequisites_graph: Mapping[str, list[str]]) -> list[str]:
    """One cycle among the components the sort could not place, each waiting
    on the next, the first again at its end.

    Every one of them waits on at least one other that could not be placed,
    so following those waits from any of them must come back round.
    """
    current = min(remaining)
    path: list[str] = []
    seen: dict[str, int] = {}
    while current not in seen:
        seen[current] = len(path)
        path.append(current)
        current = next(
            prerequisite for prerequisite in prerequisites_graph[current]
            if prerequisite in remaining
        )
    return path[seen[current]:] + [current]


def _describe_cycle(cycle: list[str], edge_reasons: Mapping[tuple[str, str], str]) -> str:
    """The cycle as a chain of reasons."""
    parts = [cycle[0]]
    for dependent, prerequisite in zip(cycle, cycle[1:]):
        reason = edge_reasons.get((dependent, prerequisite), "requires")
        # Read "A -> B (reads 'z')" as: A waits on B because A reads 'z'.
        parts.append(f"{prerequisite} ({reason})")
    return " -> ".join(parts)


def execution_graph_of(
        *,
        resources: Iterable[Resource],
        hooks: Iterable[Hook],
        steps: Iterable[Step],
        max_iterations: int,
        binding_resolver,
        epochs: int | None = None,
        session_type,
        order: Mapping[str, int],
        imported: Mapping[str, str] | None = None,
        planned: bool = False,
        gaps: GraphGaps | None = None,
) -> ExecutionGraph:
    """The session's execution graph as data, in the run order `order`
    (`topological_sort_components`), each dependency resolved for the
    component that declared it, as the sort resolves it. `planned`: the
    components are planned, not built (as for the sort); a node says what is
    not known without its constructor. `gaps`: those the sort was given."""
    ordered = sorted([*resources, *hooks, *steps], key=lambda component: order[component.id])
    ordered_resources = [component for component in ordered if isinstance(component, Resource)]
    ordered_hooks = [component for component in ordered if isinstance(component, Hook)]
    ordered_steps = [component for component in ordered if isinstance(component, Step)]
    # Annotations resolve each dependency for the component that declared it,
    # to the instance it is actually given -- the same way the sort does --
    # so per-consumer wiring is shown as wired.
    nodes_by_name = {component.name: component for component in ordered}
    session_hooks = [component for component in ordered_hooks if isinstance(component, SessionHook)]
    iteration_hooks = [component for component in ordered_hooks if isinstance(component, IterationHook)]

    role_bindings: tuple[SessionRoleBinding, ...] = ()
    consumer_bindings: tuple[ConsumerBinding, ...] = ()
    if binding_resolver:
        # A session-wide binding that reaches local dependencies is marked
        # as the session's check warns about it, from the same findings.
        reaches_local = {
            finding.role: tuple(finding.consumers)
            for finding in binding_resolver.scope_findings(nodes_by_name)
        }
        role_bindings = tuple(
            SessionRoleBinding(role, target, reaches_local.get(role, ()))
            for role, target in binding_resolver.bindings.items())
        consumer_bindings = tuple(
            ConsumerBinding(consumer, role, target)
            for consumer, wiring in binding_resolver.instance_bindings.items()
            for role, target in wiring.items())

    def calls(pairs) -> tuple[ExecutionCall, ...]:
        return tuple(ExecutionCall(component.name, method) for component, method in pairs)

    keys = ComponentKeys(ordered, planned=planned, binding_resolver=binding_resolver,
                         nodes_by_name=nodes_by_name, gaps=gaps)
    edges = _edges(ordered, binding_resolver, nodes_by_name, keys, frozenset() if gaps is None else gaps.unfilled)
    order_unknown = _unknown_places(ordered_steps, edges, keys)
    return ExecutionGraph(
        session_type=session_type,
        max_iterations=max_iterations,
        epochs=epochs,
        nodes=tuple(_node(component, binding_resolver, nodes_by_name, keys, order_unknown.get(component.name))
                    for component in ordered),
        edges=edges,
        role_bindings=role_bindings,
        consumer_bindings=consumer_bindings,
        imported=tuple(ImportedComponent(instance, entry)
                       for instance, entry in sorted((imported or {}).items())),
        dataflow=_dataflow([*ordered_hooks, *ordered_steps], keys),
        setup=calls([(component, "setup") for component in ordered_resources]
                    + [(component, "pre_session") for component in session_hooks]),
        pre_iteration=calls((component, "pre_iteration_callback") for component in iteration_hooks),
        steps=calls((component, "run") for component in ordered_steps),
        post_iteration=calls((component, "post_iteration_callback") for component in reversed(iteration_hooks)),
        teardown=calls([(component, "post_session") for component in reversed(session_hooks)]
                       + [(component, "teardown") for component in reversed(ordered_resources)]),
        planned=planned,
    )


def _unknown_places(steps, edges, keys: ComponentKeys) -> dict[str, str]:
    """Each planned step whose place in the run order is not known, and why:
    what it reads is not and nothing else says what it runs after, it reads
    a key that a step whose writes are not known may write, or it runs after
    a step whose place is not known.
    `steps`: in run order."""
    unknown = keys.unknown
    if not unknown or len(steps) < 2:
        return {}
    names = {step.name for step in steps}
    after: dict[str, list[str]] = {name: [] for name in names}
    for edge in edges:
        if edge.kind in (EdgeKind.READS.value, EdgeKind.REQUIRES.value) and {edge.source, edge.target} <= names:
            after[edge.source].append(edge.target)
    written = {edge.asked for edge in edges if edge.kind == EdgeKind.READS.value}
    may_write = [step.name for step in steps if "writes" in unknown.get(step.name, {})]
    why: dict[str, str] = {}
    for step in steps:
        others = [name for name in may_write if name != step.name]
        unwritten = [key for key in keys.known(step, "reads") if key not in written]
        waits = next((name for name in after[step.name] if name in why), None)
        own = unknown.get(step.name, {})
        if "reads" in own and not after[step.name]:
            why[step.name] = str(own["reads"])
        elif others and unwritten:
            why[step.name] = (f"It reads {' and '.join(map(repr, unwritten))}, and what {' and '.join(others)} "
                              f"write{'s' if len(others) == 1 else ''} is not known yet.")
        elif waits is not None:
            why[step.name] = f"It runs after {waits}, whose place is not known yet."
    return why


def _said(unknown: Mapping[str, KeysNotKnown]) -> str:
    return " ".join(dict.fromkeys(map(str, unknown.values())))


def _node(component, binding_resolver, nodes_by_name, known: ComponentKeys, order_unknown: str | None) -> ExecutionNode:
    unknown = known.unknown.get(component.name, {})

    def keys(side: str) -> tuple[ContextKey, ...]:
        return tuple(ContextKey(name, key) for name, key in (known.of(component, side) or {}).items())

    iteration_hook = isinstance(component, IterationHook)

    return ExecutionNode(
        name=component.name,
        id=component.id,
        component=component.implementation_name,
        category=type(component).category_name,
        requires=tuple(
            Dependency(edge.expected_type.category_name,
                       _dependency_display_name(binding_resolver, nodes_by_name, component, edge.asked))
            for edge in declared_edges(component) if edge.kind is EdgeKind.REQUIRES),
        wraps=tuple(
            _dependency_display_name(binding_resolver, nodes_by_name, component, edge.asked)
            for edge in declared_edges(component) if edge.kind is EdgeKind.WRAPS),
        activates=tuple(_component_companions(component, binding_resolver, nodes_by_name)),
        reads=keys("reads"),
        writes=keys("writes"),
        cadence=cadence if iteration_hook and is_valid_cadence(cadence := getattr(component, "call_every", None)) else None,
        keys_unknown=_said(unknown) if unknown else None,
        keys_at_launch=bool(unknown) and all(reason.at_launch for reason in unknown.values()),
        order_unknown=order_unknown,
        tier=tier.name.lower() if (tier := _hook_tier_of(component)) is not None else None,
        cadence_unknown=iteration_hook and not hasattr(component, "call_every"),
    )


def _edges(components, binding_resolver, nodes_by_name, keys: ComponentKeys,
           unfilled: Collection[tuple[str, str]] = frozenset()) -> tuple[ExecutionEdge, ...]:
    """Every relation between the session's components, by instance name: a
    dependency to the instance its consumer is given, a read to the key's
    writer (planned: a key whose writer is not known has none; one that
    several write, going past that, is read from those before its reader)."""
    writers: dict[str, list[str]] = {}
    for component in components:
        if takes_part_in_iterations(component):
            for key in keys.known(component, "writes"):
                writers.setdefault(key, []).append(component.name)
    place = {component.name: index for index, component in enumerate(components)}
    edges = []
    for component in components:
        for edge in declared_edges(component, keys.known(component, "reads")):
            if (component.name, edge.asked) in unfilled:
                continue
            if edge.kind is EdgeKind.READS:
                # The sort refused a key nothing writes, unless some keys are unknown.
                written_by = writers.get(edge.asked, [])
                if len(written_by) > 1:
                    others = [name for name in written_by if name != component.name]
                    written_by = [name for name in others if not isinstance(component, Step)
                                  or place[name] < place[component.name]] or others
                edges += [ExecutionEdge(component.name, writer, edge.kind.value, edge.asked) for writer in written_by]
                continue
            target = _dependency_display_name(binding_resolver, nodes_by_name, component, edge.asked)
            if target not in nodes_by_name:
                continue        # refused: nothing here is it
            edges.append(ExecutionEdge(component.name, target, edge.kind.value, edge.asked))
    return tuple(edges)


def _dependency_display_name(binding_resolver, nodes_by_name, consumer, name):
    """Name the instance `consumer` is given for `name`, as the sort decides
    (one it could not tell, going past that: the name asked)."""
    try:
        resolved_name, node = _resolve_to_node(
            binding_resolver,
            nodes_by_name,
            consumer,
            name,
        )
    except ComponentDependencyError:
        return name
    return resolved_name if node is None else node.name


def _component_companions(
        component,
        binding_resolver,
        nodes_by_name,
) -> list[str]:
    names = []
    for edge in declared_edges(component):
        if edge.kind is not EdgeKind.COMPANION:
            continue
        name = _dependency_display_name(binding_resolver, nodes_by_name, component, edge.asked)
        names.append(nodes_by_name[name].id if name in nodes_by_name else name)
    return names


def _dataflow(components, keys: ComponentKeys) -> tuple[DataflowKey, ...]:
    """Every declared iteration_context key, its writer and its readers."""
    writers: dict[str, str] = {}
    readers: dict[str, list[str]] = {}
    for component in components:
        for key in keys.known(component, "writes"):
            writers[key] = component.id
        for key in keys.known(component, "reads"):
            readers.setdefault(key, []).append(component.id)
    return tuple(DataflowKey(key, writers.get(key), tuple(readers.get(key, ())))
                 for key in sorted(set(writers) | set(readers)))


def _has_cadence(component) -> bool:
    """Whether a component's cadence is known: a step's always is; an
    iteration hook's once something set `call_every` (its class, or a
    constructor); a planned one may have none yet."""
    return isinstance(component, Step) or hasattr(component, "call_every")
