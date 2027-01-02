"""Check a session config without building the session.

`check_session_config` finds what building the session would refuse before
any component is constructed -- the session settings, the config layout,
every component name, the wiring, companions, singletons, and each planned
component's `config_schema` -- and says what it cannot check without
building: the order of the components' work (it needs them built),
configs a component reads itself in its constructor, what an import brings
from a checkpoint that is not readable here, and whether the device is
available (it depends on the machine that runs). How the device is spelled
is checked.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from naavik.components.execution_graph import ExecutionGraph

#: What a check never covers, said once with the result.
NOT_CHECKED = (
    "the order of the components' work (it needs them built)",
    "configs a component reads in its own constructor (no config_schema)",
    "whether the device is available (it depends on the machine that runs the session)",
)


@dataclass
class ConfigCheck:
    problems: list[str] = field(default_factory=list)
    #: Parts of this config that could not be checked, and why.
    notes: list[str] = field(default_factory=list)
    #: The components building the session would construct
    #: (`PlannedComponent`), when planning got that far.
    components: list = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.problems


def check_session_config(config: Mapping, session_type: str | None = None, *,
                         import_root: Path | None = None) -> ConfigCheck:
    """Check one session's config (an entry of a config file's `sessions`).
    `session_type` defaults to the entry's own, else training. Imports the
    session's components package, as building it would.

    A config that imports components (`import_components`) is planned with
    what each import brings, read from its checkpoint's manifest under
    `import_root` (default: the working directory), as the session canvas
    plans it, and everything else is checked as for any session. An import
    whose checkpoint is not readable here (on another machine, or chosen
    when the session starts) is a note, and so is each dependency on what it
    would bring: those are checked when the session is built."""
    from naavik.components.config_schema import _message, component_config_problems
    from naavik.session.ask_at_launch import ASK_AT_LAUNCH, asked_in, place_text
    from naavik.session.components import PlanningGaps
    from naavik.session.config import device_spelling_problem, unused_run_length, unused_run_length_note
    from naavik.session.imports import IMPORT_COMPONENTS_KEY

    result = ConfigCheck()
    if not _is_session_entry(config):
        result.problems.append(_NOT_A_SESSION)
        return result
    # Values the file leaves to its launch (`ask_at_launch`) are not yet given: said in a note, never a problem
    # of their own; the rest is checked as it is written.
    if asked := list(asked_in(config)):
        result.notes.append(
            f"asked at launch ({ASK_AT_LAUNCH}): {', '.join(place_text(at) for at in asked)}. A launch gives each "
            "(a mission's override or vary, or --override); a component holding one is checked with it then")
    gaps = PlanningGaps() if config.get(IMPORT_COMPONENTS_KEY) else None
    try:
        kind, session_class, settings = _settings(config, session_type)
        if unused := unused_run_length(config["session_config"], session_class.run_length_fields):
            result.notes.append(unused_run_length_note(kind, unused))
        device_problem = device_spelling_problem(settings["device"])
        if device_problem is not None:
            result.problems.append(device_problem)
        components, plan, _ = _plan(config, kind, session_class, settings, gaps,
                           None if gaps is None else (import_root or Path.cwd()))
    except Exception as error:      # what building would raise, first problem first
        result.problems.append(_message(error))
        return result
    if gaps is not None:
        _gaps_found(gaps, result)
    result.components = list(plan.components)
    for planned in plan.components:
        if planned.config is None or (gaps is not None and planned.name in gaps.unconfigured):
            continue
        result.problems += [f"{planned.name}: {problem}"
                            for problem in component_config_problems(planned.component_class, planned.config)]
    result.notes += [f"{name}.{deprecation}" for name, found in _config_deprecations(components, plan, gaps).items()
                     for deprecation in found]
    result.problems += _batch_split_problems(plan.components)
    return result


def _config_deprecations(components, plan, gaps) -> dict[str, tuple[str, ...]]:
    """The deprecated keys each component's config writes
    (`component_config_deprecations`): a planned one's own, an imported
    one's as its checkpoint recorded it (when that can be read)."""
    from naavik.components.config_schema import component_config_deprecations

    configs = [(planned.name, planned.component_class, planned.config) for planned in plan.components]
    if gaps is not None:
        configs += [(name, type(components.components[name]), config)
                    for name, config in gaps.imported_configs.items() if name in components.components]
    return {name: component_config_deprecations(component_class, config) for name, component_class, config in configs}


def plan_execution_graph(config: Mapping, session_type: str | None = None, *,
                         keep_invalid_components: bool = False,
                         import_root: Path | None = None,
                         launch_checkpoints: Mapping[str, Mapping[str, str]] | None = None) -> "ExecutionGraph":
    """The execution graph building the session would print, worked out from
    its config without building it (`ExecutionGraph`, `planned`): the
    components it would construct, each an unconstructed instance
    (`PlannedComponent.unconstructed_instance`), sorted as the session sorts
    them. What only a constructor sets is marked unknown on its node (its
    context keys; an iteration hook's cadence) instead of being guessed.
    `session_type` defaults to the entry's own, else training. Imports the
    session's components package, as building it would.

    Raises what building would raise before any constructor runs (the first
    problem), `ImportsNotPlanned` for a config that imports components, and
    ValueError for a config that is not a session's. With
    `keep_invalid_components`, a component whose config its schema refuses
    is planned anyway, where it goes, unparsed, and so is one nothing makes
    without a config (with an empty one): its node's `config_problem` says
    why; a dependency no registered component fills is left out, its
    consumer's node's `unfilled` saying why; a step nothing orders runs
    first, its node's `unplaced` saying so; whatever else the session would
    refuse (a key two components write, a cycle, a cadence) is on the nodes
    it is about (`refused`), or in the graph's `problems` when it is no
    component's. Only project code that cannot be imported still raises.
    A value left to the launch (`ask_at_launch`) is not known yet, so is no
    problem, as `check_session_config` has it: its component is planned
    where it goes, unparsed, checked without it; a run length asked is None.
    With `import_root` as well, checkpoint manifests inside that directory
    can supply imported nodes and wiring. Unavailable entries are reported
    in the preview and component state is never read; the config each was
    built with is (`ExecutionNode.imported_config`). An import naming a
    launch's checkpoint (`checkpoint_references`) is read where
    `launch_checkpoints` says it is on this machine: reference ->
    {"path"}, or {"problem"} when it is known not to be had; one it does not
    name, like one asked at launch, is left to the launch, which is no
    problem (`ImportPreview.at_launch`)."""
    from naavik.components import Hook, Resource, Step, describe_execution_graph
    from naavik.components.config_schema import component_config_problems
    from naavik.components.graph import GraphGaps

    from naavik.session.components import PlanningGaps

    if not _is_session_entry(config):
        raise ValueError(_NOT_A_SESSION)
    gaps = PlanningGaps() if keep_invalid_components else None
    try:
        kind, session_class, settings = _settings(config, session_type)
    except (TypeError, ValueError) as error:
        if gaps is None:
            raise
        gaps.problems.append(f"session_config: {error}")
        kind, session_class, settings = _settings_as_written(config, session_type)
    components, plan, defaults = _plan(config, kind, session_class, settings, gaps, import_root, launch_checkpoints)
    instances = list(components.components.values())
    refused = dict(gaps.unconfigured) if gaps else {}
    asking = {planned.name for planned in plan.components if planned.asks}
    for planned in plan.components:
        try:
            if planned.name in asking:
                if found := component_config_problems(planned.component_class, planned.config):
                    raise ValueError(found[0])
                instances.append(planned.unparsed_instance())
            else:
                instances.append(planned.unconstructed_instance())
        except (TypeError, ValueError) as error:       # its config, as parsing says
            if not keep_invalid_components:
                raise
            instances.append(planned.unparsed_instance())
            refused.setdefault(planned.name, str(error))
    # Left out of the plan: what nothing fills, and what an unreadable import would.
    found = GraphGaps(unfilled={(name, asked) for left in (gaps.unfilled, gaps.unavailable, gaps.at_launch,
                                             gaps.import_refused)
                                for name, asked_names in left.items() for asked in asked_names}) if gaps else None
    graph = describe_execution_graph(
        resources=[item for item in instances if isinstance(item, Resource)],
        hooks=[item for item in instances if isinstance(item, Hook)],
        steps=[item for item in instances if isinstance(item, Step)],
        **_planned_length(session_class, settings, components, plan),
        role_bindings=components.role_bindings,
        session_type=kind,
        imported=components.imported,
        planned=True,
        gaps=found,
    )
    deprecated = _config_deprecations(components, plan, gaps)
    graph = replace(graph, nodes=tuple(replace(node, config_deprecations=deprecated.get(node.name, ()))
                                       for node in graph.nodes))

    def default(node):
        return None if node.name not in defaults else dict(defaults[node.name])

    def keys_unknown(node):
        if not node.keys_unknown:
            return node.keys_unknown
        return ("Keys known once its config is valid." if refused.get(node.name)
                else "Keys known once a launch gives what its config asks." if node.name in asking
                else node.keys_unknown)

    if gaps is None:
        return replace(graph, nodes=tuple(replace(node, default_config=default(node), keys_unknown=keys_unknown(node))
                                          for node in graph.nodes))
    return replace(graph, problems=tuple(gaps.problems), import_previews=tuple(gaps.import_previews), nodes=tuple(
        replace(node, config_problem=refused.get(node.name),
                keys_unknown=keys_unknown(node),
                unfilled=(*gaps.bindings.get(node.name, ()), *gaps.unfilled.get(node.name, {}).values(),
                          *found.missing_reads.get(node.name, ())),
                refused=(*gaps.refused.get(node.name, ()), *found.refused.get(node.name, ())),
                unavailable=(*gaps.unavailable.get(node.name, {}).values(),
                             *gaps.import_refused.get(node.name, {}).values()),
                awaited=tuple(gaps.awaited.get(node.name, {}).values()),
                unplaced=found.unplaced.get(node.name), default_config=default(node),
                imported_config=gaps.imported_configs.get(node.name))
        for node in graph.nodes))


_NOT_A_SESSION = "a session config must be a mapping with a 'session_config' mapping"


def _is_session_entry(config: Any) -> bool:
    return isinstance(config, Mapping) and isinstance(config.get("session_config"), Mapping)


#: What a session setting asked at launch is normalized as, in its place: any value its kind admits (the
#: launch's own is checked when it is given).
_SETTING_STAND_INS = {"rng_seed": 0, "sessions_dir": "sessions", "device": "cpu", "show_execution_graph": True,
                      "max_iterations": 0, "epochs": 0}


def _with_asked(normalize, written: Mapping) -> dict:
    """`session_config` as `normalize` makes it, while it leaves settings to
    its launch (`ask_at_launch`): each stands as a value of its kind, a run
    length as none (not known yet). Raises for one that cannot be asked."""
    from naavik.session.ask_at_launch import is_asked

    asked = {key for key, value in written.items() if is_asked(value)}
    if "components_package" in asked:
        raise ValueError("session_config.components_package cannot be asked at launch: "
                         "the session's components are read from it")
    settings = normalize({key: _SETTING_STAND_INS.get(key, value) if key in asked else value
                          for key, value in written.items()})
    return {**settings, **{key: None for key in asked & {"max_iterations", "epochs"} if key in settings}}


def _settings(config: Mapping, session_type: str | None):
    """(the session's type, its class, its normalized `session_config`)."""
    from naavik.session.config import (
        TRAINING_SESSION_TYPE,
        normalize_session_config,
        normalize_session_type,
    )
    from naavik.session.registry import session_class_for_type

    kind = normalize_session_type(session_type or config.get("session_type") or TRAINING_SESSION_TYPE)
    session_class = session_class_for_type(kind)
    return kind, session_class, _with_asked(
        lambda written: normalize_session_config(written, run_length=session_class.run_length_fields),
        config["session_config"])


def _planned_length(session_class, settings: Mapping, components, plan) -> dict:
    """The planned graph's `max_iterations` and `epochs`: as the settings
    give them; of a session that takes no length, its one pass (one epoch of
    its `data_manager`, counted when it is built, or one iteration)."""
    from naavik.session.run_length import EPOCH_SOURCE_NAME

    if session_class.run_length_fields:
        return {"max_iterations": settings.get("max_iterations"), "epochs": settings.get("epochs")}
    planned = {item.name for item in plan.components} | set(components.components)
    if components.resolve_name(EPOCH_SOURCE_NAME) in planned:
        return {"max_iterations": None, "epochs": 1}
    return {"max_iterations": 1, "epochs": None}


def _settings_as_written(config: Mapping, session_type: str | None):
    """As `_settings`, `session_config` taken as written (it does not
    normalize): what planning needs of it, a run length that is no count
    left out, and a components package asked at launch (none to import)."""
    from naavik.session.ask_at_launch import is_asked
    from naavik.session.config import TRAINING_SESSION_TYPE, normalize_session_type
    from naavik.session.registry import session_class_for_type

    kind = normalize_session_type(session_type or config.get("session_type") or TRAINING_SESSION_TYPE)
    written = config["session_config"]

    def count(key):
        value = written.get(key)
        return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None

    return kind, session_class_for_type(kind), {
        "components_package": None if is_asked(written.get("components_package")) else written.get("components_package"),
        "max_iterations": count("max_iterations"), "epochs": count("epochs")}


def _readable_view(body: Mapping, kind: str, gaps):
    """`body` read (`read_session_config`), each entry of it that cannot be
    left out and noted in `gaps`: a component whose value is no mapping, one
    listed twice or under another kind's group, bindings that are none."""
    from naavik.components.config import COMPONENT_GROUPS
    from naavik.session.components import read_session_config

    try:
        return read_session_config(body, session_type=kind)
    except (TypeError, ValueError):
        pass
    kept: dict = {}

    def add(entry: Mapping) -> None:
        try:
            read_session_config({**kept, **entry}, session_type=kind)
        except (TypeError, ValueError) as error:
            gaps.problems.append(str(error))
        else:
            kept.update(entry)

    for key, value in body.items():
        if key in COMPONENT_GROUPS and isinstance(value, Mapping):
            for name, component in value.items():
                add({key: {**kept.get(key, {}), name: component}})
        else:
            add({key: value})
    return read_session_config(kept, session_type=kind)


def _without_refused_bindings(view, kind: str, gaps):
    """`view` without the bindings that cannot be (to no registered
    component, say, or of a role configured as a component), each noted in
    `gaps` (a consumer's own on it; a session-wide one as the session's).
    One of a declared role to a component of another category still raises:
    no config makes that right."""
    from naavik.components.naming import implementation_of
    from naavik.components.registry import RoleBindings, component_registry, declared_roles

    registry = component_registry(kind)
    declared = declared_roles(kind)

    def unregistered(target) -> bool:
        if not isinstance(target, str) or not target:
            return False        # malformed: RoleBindings says why
        try:
            return implementation_of(target) not in registry
        except (TypeError, ValueError):
            return False

    def refusal(roles, wiring) -> str | None:
        try:
            RoleBindings(roles, dependency_bindings=wiring, session_type=kind).validate_config(view.components)
        except (TypeError, ValueError) as error:
            return str(error)
        return None

    roles: dict = {}
    for role, target in view.role_bindings.items():
        if unregistered(target):
            gaps.problems.append(f"role_bindings.{role}: '{target}' is not a registered component")
        elif why := refusal({**roles, role: target}, {}):
            if (role in declared and isinstance(target, str) and target
                    and not issubclass(registry[implementation_of(target)], declared[role].category)):
                raise ValueError(why)
            gaps.problems.append(f"role_bindings.{role}: {why}")
        else:
            roles[role] = target
    wiring = {}
    for consumer, bindings in view.dependency_bindings.items():
        wiring[consumer] = {}
        if why := refusal({}, {consumer: {}}):
            del wiring[consumer]        # no component of that name: its own entry says so, when it has one
            if consumer not in view.components:
                gaps.problems.append(why)
            continue
        for dependency, target in bindings.items():
            if unregistered(target):
                gaps.bindings.setdefault(consumer, []).append(
                    f"dependency_bindings.{dependency}: '{target}' is not a registered component")
            elif why := refusal({}, {consumer: {dependency: target}}):
                gaps.bindings.setdefault(consumer, []).append(f"dependency_bindings.{dependency}: {why}")
            else:
                wiring[consumer][dependency] = target
    return replace(view, role_bindings=roles, dependency_bindings=wiring)


def _plan(config: Mapping, kind: str, session_class, settings, gaps=None, import_root=None,
          launch_checkpoints=None):
    """(the session's components, before any is built; what building it
    would construct; the default instances it does not write, each with
    its values), its components package imported."""
    from naavik.session.components import SessionComponents, read_session_config
    from naavik.util import import_all_modules

    if package := settings["components_package"]:
        import_all_modules(package)
    body = {key: value for key, value in config.items()
            if key not in ("session_type", "session_kwargs")}
    if gaps is None:
        view = read_session_config(body, session_type=kind)
    else:
        view = _without_refused_bindings(_readable_view(body, kind, gaps), kind, gaps)
    components = SessionComponents(role_bindings=view.role_bindings,
                                   dependency_bindings=view.dependency_bindings,
                                   session_type=kind)
    defaults = session_class.default_component_configs_for(view.components)
    plan = components.plan_from_config(body, default_configs=defaults, view=view, gaps=gaps,
                                       import_root=import_root.resolve() if import_root is not None else None,
                                       launch_checkpoints=launch_checkpoints)
    written = {components.resolve_name(name) for name in view.components}
    return components, plan, {name: config for name, config in defaults.items() if name not in written}


def _gaps_found(gaps, result: ConfigCheck) -> None:
    """What planning an importing session kept going past: problems, as
    building would raise them, and notes for what only an import's
    unreadable checkpoint could settle."""
    result.problems += gaps.problems
    for preview in gaps.import_previews:
        if preview.at_launch is not None:
            result.notes.append(f"not checked: {preview.entry}: {preview.at_launch}")
        elif preview.problem is None:
            continue
        elif preview.entry in gaps.unreadable_imports:
            result.notes.append(f"not checked: {preview.problem}; what it brings is checked when the "
                                "session is built")
        else:
            # One error for what it is; what it leaves unfilled is part of it.
            waiting = gaps.waiting_on.get(preview.entry)
            result.problems.append(preview.problem + (
                f" Needed by {', '.join(waiting)}." if waiting else ""))
    result.problems += [f"{name}: {why}" for name, why in gaps.unconfigured.items()]
    result.problems += [f"{consumer}: {why}" for consumer, found in gaps.bindings.items() for why in found]
    result.problems += list(dict.fromkeys(why for found in gaps.refused.values() for why in found))
    result.problems += [f"{consumer}: {why}" for consumer, asked in gaps.unfilled.items() for why in asked.values()]
    result.notes += [f"not checked: {consumer}: {why}"
                     for left in (gaps.unavailable, gaps.at_launch)
                     for consumer, asked in left.items() for why in asked.values()]


def _batch_split_problems(components) -> list[str]:
    """The training data manager's global `batch_size` split over the DDP
    `world_size` (the rule its setup applies), when both are numbers in
    the config: a rule across two components, so no schema sees it."""
    from naavik.components.builtin.data import DataManager, world_size_problem
    from naavik.components.builtin.distributed import DDPResource

    sizes = [planned.config.get("world_size") for planned in components
             if issubclass(planned.component_class, DDPResource)
             and isinstance(planned.config, Mapping)]
    world_size = sizes[0] if len(sizes) == 1 else None
    if isinstance(world_size, bool) or not isinstance(world_size, int) or world_size <= 0:
        return []
    problems = []
    for planned in components:
        if not issubclass(planned.component_class, DataManager) or not isinstance(planned.config, Mapping):
            continue
        batch_size = planned.config.get("batch_size")
        if isinstance(batch_size, bool) or not isinstance(batch_size, int) or batch_size <= 0:
            continue                    # the schema says what is wrong with it
        if (problem := world_size_problem(batch_size, world_size)) is not None:
            result = f"{planned.name}: {problem} (batch_size {batch_size}, ddp.world_size {world_size})"
            problems.append(result)
    return problems
