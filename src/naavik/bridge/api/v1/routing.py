"""How a route serves a domain function: the one template every read
route uses, and what such routes share.

A route is a function that calls a domain function and returns what it
gave (an object, a list of them, or a mapping of them), registered with
`domain_route`. The template turns that result into the route's response
model, which reads the domain objects by their attributes (`FromDomain`).
Errors are domain exceptions, answered by `errors.install` by their type;
a route catches nothing.
"""

from __future__ import annotations

import functools
from collections.abc import Callable
from typing import Any, Generic, Literal, TypeVar

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, TypeAdapter

from naavik.bridge.api.errors import ApiError
from naavik.components.catalog import SESSION_TYPES
from naavik.session.config import TRAINING_SESSION_TYPE

Item = TypeVar("Item")


class FromDomain(BaseModel):
    """A response model built from a domain object's attributes."""

    model_config = ConfigDict(from_attributes=True)


class Reported(FromDomain):
    """A response that carries what its domain call warned about."""

    warnings: list[str] = []


class Page(FromDomain, Generic[Item]):
    """One page of a listing; `next_cursor` asks for the next (None: last)."""

    items: list[Item]
    next_cursor: str | None


class Reading:
    """What a domain read of missions needs (a route's dependency): the
    default host selection and receipts, and a reporter keeping its
    warnings for the response (`Reported`)."""

    def __init__(self) -> None:
        from naavik.launcher.actions.hosts import HostSelection
        from naavik.launcher.actions.reporting import OperationReporter, OperationWarning

        self.warnings: list[str] = []

        def keep(data) -> None:
            if isinstance(data, OperationWarning):
                self.warnings.append(data.text)

        self.arguments = {"receipts_dir": None, "selection": HostSelection(),
                          "report": OperationReporter(listeners=[keep])}


def domain_route(router: APIRouter, path: str, response_model: Any, **options) -> Callable:
    """Register the decorated function as `GET path`: it returns a domain
    result, served as `response_model` (read from the result's attributes;
    a `Reported` one also gets the warnings of the route's `Reading`)."""
    adapter = TypeAdapter(response_model)

    def register(function: Callable) -> Callable:
        @functools.wraps(function)
        def route(*args, **kwargs):
            served = adapter.validate_python(function(*args, **kwargs), from_attributes=True)
            reading = next((value for value in kwargs.values() if isinstance(value, Reading)), None)
            if reading is not None and isinstance(served, Reported):
                served = served.model_copy(update={"warnings": reading.warnings})
            return served

        router.get(path, response_model=response_model, **options)(route)
        return function

    return register


def run_registry():
    """The run registry of this machine (a route's dependency)."""
    from naavik.runs.registry import registry_dir

    root = registry_dir()
    if root is None:
        raise ApiError(404, "registry_off", "the run registry is turned off on this machine")
    return root


def repository_catalog(request: Request,
                       session_type: Literal[SESSION_TYPES] = TRAINING_SESSION_TYPE,
                       components_package: str | None = None):
    """The catalog of the bridge's repository for `session_type`, with a
    project's `components_package` imported first (a route's dependency),
    read in a separate process: `isolated_catalog.read_catalog`."""
    from naavik.components.isolated_catalog import read_catalog

    return read_catalog(request.app.state.settings.repository, session_type=session_type,
                        components_package=components_package)
