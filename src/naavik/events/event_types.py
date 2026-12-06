"""Event types: the registry of what may be emitted.

An event type is a frozen dataclass registered with `@event_type`. Its name
is namespaced (`session.progress`) and is a permanent contract: stores are
read for months, so a type never changes meaning, and its fields are only
ever added, with defaults (raising `version`). Readers ignore unknown types
and unknown fields.
"""

from __future__ import annotations

import dataclasses
import re
from dataclasses import dataclass
from enum import Enum
from typing import Any, Callable, TypeVar

_NAME = re.compile(r"\A[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+\Z")


class Delivery(str, Enum):
    """How a type's events reach the store."""

    #: Every event is written (checkpoints, warnings, errors, lifecycle).
    ALL = "all"
    #: Coalesced at the writer: at most one per `min_interval`, and the
    #: last value always written before the writer closes (progress).
    LATEST = "latest"


@dataclass(frozen=True)
class EventTypeInfo:
    name: str
    version: int
    delivery: Delivery
    min_interval: float
    cls: type

    @property
    def fields(self) -> tuple[str, ...]:
        return tuple(field.name for field in dataclasses.fields(self.cls))


_REGISTRY: dict[str, EventTypeInfo] = {}
_BY_CLASS: dict[type, EventTypeInfo] = {}

T = TypeVar("T", bound=type)


def event_type(name: str, *, version: int = 1, delivery: Delivery | str = Delivery.ALL,
               min_interval: float = 0.0) -> Callable[[T], T]:
    """Register the decorated frozen dataclass as event type `name`."""
    if not isinstance(name, str) or not _NAME.match(name):
        raise ValueError(f"an event type name is namespaced lowercase words "
                         f"(e.g. 'session.progress'); got {name!r}")
    if not isinstance(version, int) or isinstance(version, bool) or version < 1:
        raise ValueError(f"event type {name!r}: version must be a positive integer")
    delivery = Delivery(delivery)
    if min_interval < 0 or (delivery is Delivery.ALL and min_interval):
        raise ValueError(f"event type {name!r}: min_interval applies to delivery "
                         "'latest' only and cannot be negative")

    def register(cls: T) -> T:
        if not dataclasses.is_dataclass(cls) or not cls.__dataclass_params__.frozen:
            raise TypeError(f"event type {name!r} must be a frozen dataclass")
        existing = _REGISTRY.get(name)
        if existing is not None and existing.cls.__qualname__ != cls.__qualname__:
            raise ValueError(f"event type {name!r} is already registered by "
                             f"{existing.cls.__module__}.{existing.cls.__qualname__}")
        info = EventTypeInfo(name, version, delivery, float(min_interval), cls)
        _REGISTRY[name] = info
        _BY_CLASS[cls] = info
        return cls

    return register


def type_info(name_or_data: str | Any) -> EventTypeInfo:
    """The registered type named `name_or_data`, or of that event data."""
    info = (_REGISTRY.get(name_or_data) if isinstance(name_or_data, str)
            else _BY_CLASS.get(type(name_or_data)))
    if info is None:
        raise LookupError(f"{name_or_data!r} is not a registered event type")
    return info


def event_types() -> dict[str, EventTypeInfo]:
    """Every registered event type, by name."""
    return dict(_REGISTRY)


def whole_type_names(patterns) -> frozenset[str] | None:
    """`patterns` (shell patterns over type names, as `naavik events --type`
    takes them) when each is a whole name, with no `*`, `?` or `[`: a store
    then skips the other events itself (`EventStore.read(types=)`). None
    when any is a pattern, or there are none."""
    if not patterns or any(char in pattern for pattern in patterns for char in "*?["):
        return None
    return frozenset(patterns)


def decode(event) -> Any | None:
    """`event`'s data as its type's dataclass; None for a type this process
    does not know. Unknown fields are ignored; fields added since the event
    was written take their defaults."""
    info = _REGISTRY.get(event.type)
    if info is None:
        return None
    known = set(info.fields)
    return info.cls(**{key: value for key, value in event.data.items() if key in known})


# The writer's and the store's own events: written by every `EventWriter`, or derived by a view
# (`source: derived`).

@event_type("writer.opened")
@dataclass(frozen=True)
class WriterOpened:
    writer_id: str
    epoch: int


@event_type("store.repaired")
@dataclass(frozen=True)
class StoreRepaired:
    #: Bytes after the last complete event, cut when the store was reopened.
    bytes_dropped: int


@event_type("writer.closed")
@dataclass(frozen=True)
class WriterClosed:
    #: How the producer ended (e.g. succeeded, failed, cancelled).
    outcome: str


@event_type("writer.abandoned")
@dataclass(frozen=True)
class WriterAbandoned:
    """Derived: the writer is gone without closing."""

    reason: str = "the producer is gone and its writer never closed"


@event_type("writer.conflicting")
@dataclass(frozen=True)
class WriterConflicting:
    """Derived: an older writer still appended after a newer one opened."""

    epochs: tuple[int, ...] = ()


#: Where a `log.message` came from: Python's `logging` or `warnings`.
LOG_MESSAGE_ORIGINS = ("logging", "warnings")


@event_type("log.message")
@dataclass(frozen=True)
class LogMessage:
    """One message from Python's `logging` or `warnings` (see
    `LogMessageHandler`)."""

    #: "logging" or "warnings" (`LOG_MESSAGE_ORIGINS`).
    origin: str
    #: The rank that produced it; None outside a launched run.
    rank: int | None
    #: The `logging` level name ("WARNING", "ERROR", ...); "WARNING" for a warning.
    level: str
    #: The logger's name, or the warning's category ("DeprecationWarning").
    name: str
    message: str
    #: Where it was logged or warned.
    filename: str
    lineno: int

    def __post_init__(self) -> None:
        if self.origin not in LOG_MESSAGE_ORIGINS:
            raise ValueError(f"a log message's origin is one of {LOG_MESSAGE_ORIGINS}; "
                             f"got {self.origin!r}")


@event_type("output.text")
@dataclass(frozen=True)
class OutputText:
    """A chunk of captured program output (a text-output store's events)."""

    text: str


__all__ = ["Delivery", "EventTypeInfo", "LOG_MESSAGE_ORIGINS", "WriterAbandoned", "WriterClosed", "WriterConflicting",
           "WriterOpened", "LogMessage", "StoreRepaired", "OutputText", "decode", "event_type",
           "event_types", "type_info", "whole_type_names"]
