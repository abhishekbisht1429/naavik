"""The only module of the HPC layer that imports framework internals.

The session-config helpers below are not exported by
`naavik.components`; wrapping them here keeps that dependency in
one place, pinned by compatibility tests. A public session-config editing API
is a deferred framework change.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from naavik.components.naming import implementation_of
from naavik.components.config import (
    COMPONENT_GROUPS,
    SESSION_ONLY_CONFIG_NAMES,
    component_entry,
    find_component_entry,
    reserved_config_names,
    with_component_entry,
)
from naavik.session.config import (
    TRAINING_SESSION_TYPE,
    device_spelling_problem,
    normalize_session_type,
)

__all__ = [
    "COMPONENT_GROUPS",
    "component_entry_of",
    "component_names",
    "find_entry_path",
    "registered_name_of",
    "device_spelling_problem",
    "is_listed_component",
    "reserved_names",
    "session_only_keys",
    "session_type_of",
    "with_entry",
    "without_entry",
]


def reserved_names(session_type: str | None) -> frozenset[str]:
    """Top-level session keys that are not component names."""
    return reserved_config_names(session_type)


def session_only_keys(config: Mapping) -> list[str]:
    """The top-level keys of `config` that set something of the session
    itself (`session_config`, `role_bindings`, `import_components`, ...),
    not a component, as written."""
    return [key for key in config if key in SESSION_ONLY_CONFIG_NAMES]


def is_listed_component(session: Mapping, name: str) -> bool:
    """Whether `name` is listed as a component, at the top level or in a
    `resources`/`hooks`/`steps` group."""
    reserved = reserved_names(session.get("session_type"))
    if name in reserved:
        return False
    return find_component_entry(session, name) is not None


def component_entry_of(session: Mapping, name: str) -> Any:
    """`name`'s entry as written; an empty entry reads as `{}`."""
    entry = component_entry(session, name)
    return {} if entry is None else entry


def with_entry(session: Mapping, name: str, entry: Any) -> dict:
    """A copy of `session` with `name`'s entry replaced where it is listed."""
    return with_component_entry(session, name, entry)


def component_names(session: Mapping) -> list[str]:
    """The components `session` lists, as written: its top-level entries
    that are not reserved names, then each group's members."""
    reserved = reserved_names(session.get("session_type"))
    names = [name for name in session if name not in reserved and name not in COMPONENT_GROUPS]
    for group in COMPONENT_GROUPS:
        members = session.get(group)
        if isinstance(members, Mapping):
            names.extend(members)
    return names


def without_entry(session: Mapping, name: str) -> dict:
    """A copy of `session` without `name`'s entry, wherever it is listed."""
    import copy

    path = find_component_entry(session, name)
    if path is None:
        raise ValueError(f"component '{name}' is not listed in the session")
    updated = copy.deepcopy(dict(session))
    container = updated
    for key in path[:-1]:
        container = container[key]
    del container[path[-1]]
    return updated


def registered_name_of(instance: str) -> str:
    """The registered component an instance name stands for (`logger` for
    `logger` and `logger#2`; a name it cannot explain, as given: the
    catalog then has no such component)."""
    return implementation_of(instance)


def find_entry_path(session: Mapping, name: str) -> tuple[str, ...] | None:
    """The keys to `name`'s entry: `(name,)` at the top level, or
    `(group, name)`; None when it is not listed."""
    return find_component_entry(session, name)


def session_type_of(session: Mapping) -> str:
    """The type of the session `session` (its `session_type`; training when
    it has none). Raises TypeError / ValueError for one that is not a
    non-empty string."""
    given = session.get("session_type")
    return TRAINING_SESSION_TYPE if given is None else normalize_session_type(given)
