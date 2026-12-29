"""The component catalog of the repository's code: components, roles,
event types (`naavik.components.isolated_project.read_catalog`, which
reads it in a separate process: project code never runs in the bridge)."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, Request

from naavik.bridge.api.v1.routing import FromDomain, domain_route, repository_catalog
from naavik.components.catalog import SESSION_TYPES
from naavik.session.config import TRAINING_SESSION_TYPE

router = APIRouter(tags=["catalog"])

class Dependency(FromDomain):
    """A component another requires (`catalog.Dependency`)."""

    name: str
    kind: str
    #: Wired only by the consumer's own `dependency_bindings`.
    local: bool
    description: str | None
    #: Its name is a declared role's, not a component's.
    role: bool = False


class Component(FromDomain):
    """A registered component (`catalog.ComponentEntry`)."""

    name: str
    #: "resource", "stateful_resource", "hook" or "step".
    kind: str
    #: The group a session may list it under besides the top level
    #: ("resources", "hooks" or "steps").
    group: str
    #: Its class, as `module.QualifiedName`.
    implementation: str
    session_types: list[str]
    summary: str | None
    description: str | None
    dependencies: list[Dependency]
    #: Context keys it reads and writes, and the phases it activates in.
    reads: list[str]
    writes: list[str]
    activates: list[str]
    singleton: bool
    rank_zero_only: bool
    deprecated: str | None
    #: The JSON Schema (2020-12) of its configuration.
    config_schema: dict[str, Any]
    #: "framework" (naavik's own) or "project" (the project's code).
    origin: str
    #: The Python file defining its class (absolute); None when Python
    #: cannot tell (a class defined at run time, or compiled).
    source_file: str | None = None


class OptionalComponent(FromDomain):
    """An optional built-in (`catalog.OptionalComponentEntry`): named in a
    session, its package is imported; `unavailable` says why the repository's
    code cannot (its extra is not installed), else `entry` is its catalog entry."""

    name: str
    kind: str
    group: str
    summary: str
    #: The package registering it, and naavik's extra installing what it needs.
    module: str
    extra: str
    unavailable: str | None
    entry: Component | None


class Role(FromDomain):
    """A declared role (`catalog.RoleEntry`)."""

    name: str
    kind: str
    description: str | None
    deprecated: str | None


class EventType(FromDomain):
    """A registered event type (`catalog.EventTypeEntry`)."""

    name: str
    version: int
    #: Which subscribers receive it.
    delivery: str
    min_interval: float
    summary: str | None
    #: The JSON Schema of its data.
    data_schema: dict[str, Any]


@domain_route(router, "/catalog/components", list[Component])
def list_components(catalog=Depends(repository_catalog)):
    """Every component registered for a session type (with a project's
    `components_package` imported first)."""
    return catalog.components


@domain_route(router, "/catalog/components/{name}", Component)
def component(name: str, catalog=Depends(repository_catalog)):
    """One component; 404 when none is registered by that name."""
    return catalog.component(name)


@domain_route(router, "/catalog/optional-components", list[OptionalComponent])
def list_optional_components(request: Request, session_type: Literal[SESSION_TYPES] = TRAINING_SESSION_TYPE):
    """Every optional built-in, with whether the repository's environment
    can import its package (`isolated_project.read_optional_catalog`)."""
    from naavik.components.isolated_project import read_optional_catalog

    return read_optional_catalog(request.app.state.settings.repository, session_type=session_type)


@domain_route(router, "/catalog/roles", list[Role])
def list_roles(catalog=Depends(repository_catalog)):
    """Every role declared for a session type."""
    return catalog.roles


@domain_route(router, "/catalog/events", list[EventType])
def list_events(catalog=Depends(repository_catalog)):
    """Every event type: the framework's and those the package registers
    (the same for every session type)."""
    return catalog.events
