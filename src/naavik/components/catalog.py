"""The component catalog: what a project's components are and accept.

`component_catalog(session_type)` describes every component registered for
a session type (the built-ins and whatever a `components_package`
registered): its kind, dependencies, context keys, decorations and the
JSON Schema of its configuration. `role_catalog` describes the declared
roles, `event_catalog` the event types. Each entry is written as JSON by
`as_json` and read back by `from_json`.

Nothing is stored. Each call reads every fact from the place that defines
it -- the registries, the decorators' class attributes, the class and its
`config_schema` -- so the catalog cannot fall behind the code. To read it
without importing a project's code into this process, see
`naavik.components.isolated_project`.
"""

from __future__ import annotations

import inspect
import os
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from naavik.components.base import COMPONENT_CATEGORIES, Component, StatefulResource
from naavik.components.dependencies import dependency_declaration, required_attribute
from naavik.components.json_schema import JSON_SCHEMA_DIALECT, UNTYPED_KEYWORD, json_schema
from naavik.components.registry import (
    _component_type,
    RoleDeclaration,
    component_registry,
    declared_roles,
    registration_deprecation,
    role_named_by,
)
from naavik.session.components import component_group
from naavik.session.config import ANALYSIS_SESSION_TYPE, TRAINING_SESSION_TYPE

#: The framework's modules that register event types (at import). A test
#: fails when a module defining one is missing here.
EVENT_TYPE_MODULES = (
    "naavik.events.event_types",
    "naavik.components.builtin.checkpointing",
    "naavik.data_files",
    "naavik.quantities",
    "naavik.components.builtin.observability",
    "naavik.engine.session_events",
    "naavik.session.stages",
    "naavik.launcher.actions.reporting",
    "naavik.launcher.actions.annotations",
    "naavik.launcher.actions.combine_choices",
    "naavik.bridge.operations",
    "naavik.launcher.services.mission_events",
    "naavik.launcher.services.launch_states",
    "naavik.launcher.services.launch_state_observer",
    "naavik.launcher.services.launch_progress",
    "naavik.launcher.remote.step_events",
    "naavik.runs.registry",
)

#: The session types a catalog can be asked for.
SESSION_TYPES = (TRAINING_SESSION_TYPE, ANALYSIS_SESSION_TYPE)



@dataclass(frozen=True)
class Dependency:
    """One component a component requires."""

    name: str
    kind: str
    local: bool
    """Wired only by the consumer's own `dependency_bindings`."""
    description: str | None
    role: bool = False
    """Its name is a declared role's (`role=True`, or `role()` declares it
    for the session type), not a component's."""


#: Where a registered component comes from (`ComponentEntry.origin`).
FRAMEWORK_ORIGIN = "framework"
PROJECT_ORIGIN = "project"
_FRAMEWORK_PACKAGES = ("naavik", "training_framework")


def origin_of(cls: type) -> str:
    """`framework` for a class of the framework's own packages (`naavik`, and
    its old name `training_framework`), `project` for any other."""
    return FRAMEWORK_ORIGIN if cls.__module__.split(".")[0] in _FRAMEWORK_PACKAGES else PROJECT_ORIGIN


def source_file_of(cls: type) -> str | None:
    """The Python file defining `cls`, absolute; None when Python cannot
    tell (a class defined at run time, or in a compiled module)."""
    try:
        found = inspect.getsourcefile(cls)
    except (TypeError, OSError):
        return None
    return None if found is None else os.path.abspath(found)


@dataclass(frozen=True)
class ComponentEntry:
    """What the catalog says about one registered component name."""

    name: str
    kind: str
    """`resource`, `stateful_resource`, `hook` or `step`."""
    group: str
    """The group a session may list it under besides the top level
    (`resources`, `hooks` or `steps`: `session.components.component_group`)."""
    implementation: str
    """The class, as `module.QualifiedName`."""
    session_types: tuple[str, ...]
    summary: str | None
    description: str | None
    dependencies: tuple[Dependency, ...]
    reads: tuple[str, ...]
    writes: tuple[str, ...]
    activates: tuple[str, ...]
    singleton: bool
    rank_zero_only: bool
    deprecated: str | None
    config_schema: dict[str, Any] = field(repr=False)
    origin: str = "project"
    """`framework` (a class of `naavik` itself) or `project` (the project's own code)."""
    source_file: str | None = None
    """The Python file defining the class, as an absolute path; None when
    Python cannot tell (a class defined at run time, or compiled)."""

    def as_json(self) -> dict[str, Any]:
        return {
            "name": self.name, "kind": self.kind, "group": self.group,
            "implementation": self.implementation,
            "session_types": list(self.session_types), "summary": self.summary,
            "description": self.description,
            "dependencies": [vars(dependency) for dependency in self.dependencies],
            "reads": list(self.reads), "writes": list(self.writes),
            "activates": list(self.activates), "singleton": self.singleton,
            "rank_zero_only": self.rank_zero_only, "deprecated": self.deprecated,
            "config_schema": self.config_schema, "origin": self.origin,
            "source_file": self.source_file,
        }

    @classmethod
    def from_json(cls, data: dict[str, Any]) -> "ComponentEntry":
        """The entry `as_json` wrote."""
        return cls(**{**data, "session_types": tuple(data["session_types"]),
                      "dependencies": tuple(Dependency(**item) for item in data["dependencies"]),
                      "reads": tuple(data["reads"]), "writes": tuple(data["writes"]),
                      "activates": tuple(data["activates"])})


@dataclass(frozen=True)
class RoleEntry:
    """A declared role: a name components are bound to, with no required
    implementation."""

    name: str
    kind: str
    description: str | None
    deprecated: str | None

    def as_json(self) -> dict[str, Any]:
        return dict(vars(self))

    @classmethod
    def from_json(cls, data: dict[str, Any]) -> "RoleEntry":
        return cls(**data)


@dataclass(frozen=True)
class EventTypeEntry:
    """A registered event type and the JSON Schema of its data."""

    name: str
    version: int
    delivery: str
    min_interval: float
    summary: str | None
    data_schema: dict[str, Any] = field(repr=False)

    def as_json(self) -> dict[str, Any]:
        return dict(vars(self))

    @classmethod
    def from_json(cls, data: dict[str, Any]) -> "EventTypeEntry":
        return cls(**data)


@dataclass(frozen=True)
class OptionalComponentEntry:
    """An optional built-in (`naavik.components.optional`): what it is, read
    without importing it, and whether its package imports here, as naming
    it in a session would import it (`unavailable`: why not; None: it does,
    and `entry` is its full catalog entry)."""

    name: str
    kind: str
    group: str
    summary: str
    #: The package registering it.
    module: str
    #: naavik's extra that installs what it needs (`naavik[<extra>]`).
    extra: str
    unavailable: str | None
    entry: ComponentEntry | None = None

    def as_json(self) -> dict[str, Any]:
        return {**{key: value for key, value in vars(self).items() if key != "entry"},
                "entry": None if self.entry is None else self.entry.as_json()}

    @classmethod
    def from_json(cls, data: dict[str, Any]) -> "OptionalComponentEntry":
        entry = data.get("entry")
        return cls(**{**data, "entry": None if entry is None else ComponentEntry.from_json(entry)})


def optional_component_catalog(session_type: str = TRAINING_SESSION_TYPE) -> list[OptionalComponentEntry]:
    """Every optional built-in, by name, each with whether a session of
    `session_type` can name it here: its package is imported to know (as
    naming one would), so the available ones have their full entry."""
    from naavik.components.optional import (
        OPTIONAL_COMPONENT_DESCRIPTIONS,
        OPTIONAL_COMPONENTS,
        load_optional_component,
        optional_load_failure,
    )

    registry = component_registry(_checked(session_type))
    found = []
    for name in sorted(OPTIONAL_COMPONENTS):
        package, described = OPTIONAL_COMPONENTS[name], OPTIONAL_COMPONENT_DESCRIPTIONS[name]
        imported = load_optional_component(name)
        entry = component_entry(name, session_type) if imported and name in registry else None
        unavailable = None if imported else (
            f"{package.module} cannot be imported here ({optional_load_failure(name)}); "
            f"pip install naavik[{package.extra}]")
        found.append(OptionalComponentEntry(name, described.kind, described.group, described.summary,
                                            package.module, package.extra, unavailable, entry))
    return found


def component_catalog(session_type: str = TRAINING_SESSION_TYPE) -> list[ComponentEntry]:
    """Every component name registered for `session_type`, by name."""
    registry = component_registry(_checked(session_type))
    return [component_entry(name, session_type) for name in sorted(registry)]


def component_entry(name: str, session_type: str = TRAINING_SESSION_TYPE) -> ComponentEntry:
    """The catalog entry of component `name` in `session_type`; KeyError
    names the registered ones when there is no such component."""
    registry = component_registry(_checked(session_type))
    if name not in registry:
        raise KeyError(f"no component {name!r} is registered for {session_type} sessions; "
                       f"registered: {', '.join(sorted(registry))}")
    cls = registry[name]
    summary, description = _docstring(cls)
    return ComponentEntry(
        name=name,
        kind=_kind(cls),
        group=component_group(cls),
        implementation=f"{cls.__module__}.{cls.__qualname__}",
        origin=origin_of(cls),
        source_file=source_file_of(cls),
        session_types=tuple(other for other in SESSION_TYPES
                            if component_registry(other).get(name) is cls),
        summary=summary,
        description=description,
        dependencies=_dependencies(cls, declared_roles(session_type)),
        reads=tuple(getattr(cls, "declared_reads", ())),
        writes=tuple(getattr(cls, "declared_writes", ())),
        activates=tuple(getattr(cls, "activated_components", ()) or ()),
        singleton=bool(getattr(cls, "singleton", False)),
        rank_zero_only=bool(getattr(cls, "rank_zero_only", False)),
        deprecated=registration_deprecation(cls, name),
        config_schema=_config_schema(cls, name),
    )


def role_catalog(session_type: str = TRAINING_SESSION_TYPE) -> list[RoleEntry]:
    """Every role declared for `session_type`, by name."""
    roles = declared_roles(_checked(session_type))
    return [RoleEntry(name, _kind(roles[name].category), roles[name].description,
                      roles[name].deprecated)
            for name in sorted(roles)]


def event_catalog() -> list[EventTypeEntry]:
    """Every registered event type, by name: the framework's (its event-type
    modules are imported first) and any a loaded package registered."""
    import importlib

    from naavik import events

    for module in EVENT_TYPE_MODULES:
        importlib.import_module(module)

    entries = []
    for name, info in sorted(events.event_types().items()):
        summary, _ = _docstring(info.cls)
        entries.append(EventTypeEntry(
            name=name, version=info.version, delivery=str(info.delivery.value),
            min_interval=info.min_interval, summary=summary,
            data_schema=json_schema(info.cls, title=name),
        ))
    return entries


def _checked(session_type: str) -> str:
    if session_type not in SESSION_TYPES:
        raise ValueError(f"unknown session type {session_type!r}; one of {', '.join(SESSION_TYPES)}")
    return session_type


def _kind(cls: type) -> str:
    """Its category's name; a stateful resource is told apart (it is
    checkpointed)."""
    if issubclass(cls, StatefulResource):
        return "stateful_resource"
    return _component_type(cls).category_name


def _docstring(cls: type) -> tuple[str | None, str | None]:
    """The class's own docstring: its first paragraph, and the whole."""
    doc = cls.__dict__.get("__doc__")
    if not doc:
        return None, None
    text = inspect.cleandoc(doc)
    return " ".join(text.split("\n\n", 1)[0].split()), text


def _dependencies(cls: type[Component], roles: Mapping[str, RoleDeclaration]) -> tuple[Dependency, ...]:
    found = []
    for category in COMPONENT_CATEGORIES:
        for name in getattr(cls, required_attribute(category), ()) or ():
            declaration = dependency_declaration(cls, name, category)
            found.append(Dependency(name, _kind(category), declaration.local, declaration.description,
                                    declaration.role or role_named_by(declaration, roles) is not None))
    return tuple(found)


def _config_schema(cls: type, name: str) -> dict[str, Any]:
    """The JSON Schema of `name`'s configuration. A class without a
    `config_schema` is handed its config unparsed: untyped."""
    schema = getattr(cls, "config_schema", None)
    if schema is None:
        return {"$schema": JSON_SCHEMA_DIALECT, "title": name, "type": "object",
                UNTYPED_KEYWORD: True}
    return json_schema(schema, title=name)
