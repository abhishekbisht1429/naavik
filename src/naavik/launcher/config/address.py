"""Config addresses (building block B1): one value in a session config."""

from __future__ import annotations

import copy
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from omegaconf import OmegaConf

from naavik.launcher import framework

#: Session-level paths the framework owns; no address may reach them.
FRAMEWORK_OWNED = (("session_config", "sessions_dir"),)

_MISSING = object()


@dataclass(frozen=True)
class Address:
    """`component` (optional) plus a path of segments inside it, or inside
    the selected session when there is no component."""

    component: str | None
    path: tuple[str, ...]

    def describe(self) -> str:
        path = _key(self.path)
        if self.component is None:
            return path
        return f"{self.component}: {path}"

    def as_json(self) -> dict:
        data: dict[str, Any] = {"path": list(self.path)}
        if self.component is not None:
            data["component"] = self.component
        return data


def parse_address(raw: Any, where: str) -> tuple[Address | None, list[str]]:
    """Read `{component?, path}`; return the address or the problems."""
    if not isinstance(raw, Mapping):
        return None, [f"{where} must be a mapping with 'path'"]
    problems = []
    component = raw.get("component")
    if component is not None and (
            not isinstance(component, str) or not component
    ):
        problems.append(f"{where}.component must be a non-empty string")
    if "path" not in raw:
        problems.append(f"{where}.path is required")
        return None, problems
    path = _segments(raw["path"])
    if path is None:
        problems.append(
            f"{where}.path must be a dotted string or a list of non-empty "
            "strings (use a list when a segment contains a dot); segments "
            "may not contain '[' or ']'"
        )
    if problems:
        return None, problems
    return Address(component, path), []


def _segments(raw: Any) -> tuple[str, ...] | None:
    if isinstance(raw, str):
        segments = tuple(raw.split("."))
    elif isinstance(raw, list):
        segments = tuple(raw)
    else:
        return None
    if not segments or not all(
            isinstance(segment, str) and segment
            and "[" not in segment and "]" not in segment
            for segment in segments
    ):
        return None
    return segments


def check_target(address: Address, session: Mapping, owned=FRAMEWORK_OWNED) -> str | None:
    """The problem with `address` as a target in `session`, or None.
    `owned`: paths the caller sets itself (a mission sets each
    experiment's `sessions_dir`; a direct `naavik run` owns none)."""
    groups = framework.COMPONENT_GROUPS
    if address.component is not None:
        if address.component in groups:
            return (
                f"'{address.component}' is a component group, not a "
                "component; name the component inside it"
            )
        if not framework.is_listed_component(session, address.component):
            return (
                f"component '{address.component}' is not listed in the "
                "selected session"
            )
        return None
    if address.path[0] in groups:
        return (
            f"'{address.path[0]}' is a component group; address a component "
            "with 'component' instead of a path through the group"
        )
    for path in owned:
        shorter = min(len(path), len(address.path))
        if address.path[:shorter] == path[:shorter]:
            return (
                f"'{'.'.join(path)}' is set by the HPC layer for every task "
                "and cannot be addressed"
            )
    return None


def _key(path: tuple[str, ...]) -> str:
    """OmegaConf key syntax: `a.b`, with a dotted segment as `a[b.c]`
    (no dot before a bracket)."""
    key = ""
    for segment in path:
        if "." in segment:
            key += f"[{segment}]"
        else:
            key += f".{segment}" if key else segment
    return key


def read(session: Mapping, address: Address) -> Any:
    """The value at `address`, or `_MISSING`."""
    base = (
        framework.component_entry_of(session, address.component)
        if address.component is not None else session
    )
    if not isinstance(base, Mapping):
        return _MISSING
    value: Any = base
    for segment in address.path:
        if isinstance(value, Mapping) and segment in value:
            value = value[segment]
        elif isinstance(value, list) and _index(segment, value) is not None:
            value = value[_index(segment, value)]
        else:
            return _MISSING
    return copy.deepcopy(value)


def is_missing(value: Any) -> bool:
    return value is _MISSING


def write(session: Mapping, address: Address, value: Any) -> dict:
    """A copy of `session` with `value` at `address` (missing keys are
    created; the value replaces what was there)."""
    if address.component is None:
        _check_path(session, address)
        updated = OmegaConf.create(dict(session))
        OmegaConf.update(updated, _key(address.path), value, merge=False)
        return OmegaConf.to_container(updated)
    entry = framework.component_entry_of(session, address.component)
    if not isinstance(entry, Mapping):
        raise ValueError(
            f"component '{address.component}' is configured with a "
            f"non-mapping value ({entry!r}); it has no keys to address"
        )
    _check_path(entry, address)
    updated_entry = OmegaConf.create(dict(entry))
    OmegaConf.update(updated_entry, _key(address.path), value, merge=False)
    return framework.with_entry(
        session, address.component, OmegaConf.to_container(updated_entry),
    )


def _index(segment: str, items: list) -> int | None:
    """`segment` as a position in `items`, or None if it is not one."""
    if not segment.isdigit():
        return None
    position = int(segment)
    return position if position < len(items) else None


def _check_path(base: Mapping, address: Address) -> None:
    """Refuse a write that `OmegaConf.update` would get wrong: a position
    past a list's end, a name on a list, or a key under a value that is not
    a mapping (it would be replaced by one). A missing key, or `null`, is
    filled in: that is how an override adds a setting."""
    value: Any = base
    for depth, segment in enumerate(address.path[:-1]):
        if isinstance(value, Mapping):
            if segment not in value:
                return
            value = value[segment]
        elif isinstance(value, list):
            value = value[_list_position(segment, value, address, depth)]
        if value is None:
            return
        if not isinstance(value, (Mapping, list)):
            raise ValueError(
                f"{address.describe()}: {_where(address, depth + 1)} is {value!r}, not "
                f"a mapping or a list, so it has no '{address.path[depth + 1]}'"
            )
    if isinstance(value, list):
        _list_position(address.path[-1], value, address, len(address.path) - 1)


def _list_position(segment: str, items: list, address: Address, depth: int) -> int:
    position = _index(segment, items)
    if position is None:
        within = _where(address, depth)
        raise ValueError(
            f"{address.describe()}: {within} is a list of {len(items)} item(s); "
            f"'{segment}' is not one of its positions (0-{len(items) - 1})" if items else
            f"{address.describe()}: {within} is an empty list; it has no '{segment}'"
        )
    return position


def _where(address: Address, depth: int) -> str:
    """The first `depth` segments of `address`, as a reader names them."""
    path = _key(address.path[:depth])
    if address.component is None:
        return path or "the session"
    return f"{address.component}.{path}" if path else f"the {address.component} entry"
