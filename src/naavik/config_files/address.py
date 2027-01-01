"""Config addresses (building block B1): one value in a session config.

A path is a list of keys from the session (or from a component's entry):
mapping keys (a number used as a key by its text, one with a dot as
`layers[block.0]`), a list position (`param_groups.0`, or `param_groups[0]`),
or an item selector that
picks the one list item whose key has a value, `param_groups[match=head.*]`
(list form: `["param_groups", {"match": "head.*"}]`). A selector names the
item by what it is, so it still names it when the list is reordered; a
position does not. The paths are followed through the config as it is: a
key not there yet (or a `null`) is filled in, anything else that does not
fit is refused with the address and what it met.
"""

from __future__ import annotations

import copy
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

import yaml

from naavik.launcher import framework

#: Session-level paths the framework owns; no address may reach them.
FRAMEWORK_OWNED = (("session_config", "sessions_dir"),)

_MISSING = object()


@dataclass(frozen=True)
class ItemSelector:
    """A path segment: the one item of a list of mappings whose `key` is
    `value` (a list value is kept as a tuple, so the selector hashes)."""

    key: str
    value: Any

    def matches(self, item: Any) -> bool:
        return isinstance(item, Mapping) and self.key in item and _frozen(item[self.key]) == self.value

    def describe(self) -> str:
        value = self.value if isinstance(self.value, str) else yaml.safe_dump(
            _thawed(self.value), default_flow_style=True).strip()
        return f"[{self.key}={value}]"

    def as_json(self) -> dict:
        return {self.key: _thawed(self.value)}


Segment = str | ItemSelector


@dataclass(frozen=True)
class Address:
    """`component` (optional) plus a path of segments inside it, or inside
    the selected session when there is no component."""

    component: str | None
    path: tuple[Segment, ...]

    def describe(self) -> str:
        path = _key(self.path)
        if self.component is None:
            return path
        return f"{self.component}: {path}" if path else f"the {self.component} entry"

    def as_json(self) -> dict:
        data: dict[str, Any] = {"path": [
            segment.as_json() if isinstance(segment, ItemSelector) else segment
            for segment in self.path
        ]}
        if self.component is not None:
            data["component"] = self.component
        return data


def setting_entry(text: str) -> dict | None:
    """A setting written as text, `component:path` or `path` (a dotted path),
    as `{component?, path}` (what `parse_address` reads); None when a part
    of it is missing. `component:` comes before the path's first `.` or `[`."""
    text = text.strip()
    head = min([index for index in (text.find("."), text.find("[")) if index != -1] or [len(text)])
    if ":" not in text[:head]:
        return {"path": text} if text else None
    component, _, path = text.partition(":")
    path = path.strip()
    return {"path": path, "component": component} if component and path else None


def setting_text(address: Address) -> str:
    """`address` as `setting_entry` reads it: `component:path`, or `path`."""
    path = _key(address.path)
    return path if address.component is None else f"{address.component}:{path}"


_PATH_FORMS = (
    "a dotted string (`optimizer.kwargs.lr`, an item of a list as "
    "`param_groups[match=head.*].kwargs.lr`) or a list of keys, with an "
    "item as a one-key mapping (`[param_groups, {match: head.*}, kwargs, lr]`); "
    "a key that contains a dot is written `layers[block.0]`, or in the list form"
)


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
    path, problem = _segments(raw["path"])
    if path is None:
        problems.append(f"{where}.path: {problem}; a path is {_PATH_FORMS}")
    if problems:
        return None, problems
    return Address(component, path), []


def _segments(raw: Any) -> tuple[tuple[Segment, ...] | None, str | None]:
    """The path's segments, or None and why not."""
    if isinstance(raw, str):
        return _dotted_segments(raw)
    if not isinstance(raw, list) or not raw:
        return None, f"{raw!r} is not a path"
    segments: list[Segment] = []
    for index, segment in enumerate(raw):
        if isinstance(segment, Mapping):
            if index == 0:
                return None, "a path cannot start with an item of a list"
            selector, problem = _selector(segment)
            if selector is None:
                return None, problem
            segments.append(selector)
        elif isinstance(segment, str) and segment and "[" not in segment and "]" not in segment:
            segments.append(segment)
        else:
            return None, f"segment {segment!r} is not a key (keys are non-empty and have no '[' or ']')"
    return tuple(segments), None


def _dotted_segments(raw: str) -> tuple[tuple[Segment, ...] | None, str | None]:
    segments: list[Segment] = []
    position = 0
    while position <= len(raw):
        if raw.startswith("[", position):
            end = raw.find("]", position)
            inside = raw[position + 1:end] if end != -1 else ""
            if "." in inside and "=" not in inside:         # a key with a dot, as `_key` writes it
                segments.append(inside)
            elif not segments or isinstance(segments[-1], ItemSelector):
                return None, f"'{raw}': a '[' must follow a key"
            elif end == -1:
                return None, f"'{raw}' has a '[' with no ']'"
            elif inside.isdigit():                          # a list position
                segments.append(inside)
            else:
                key, equals, text = inside.partition("=")
                if not equals or not key.strip():
                    return None, f"'{raw}': an item is picked as [key=value]"
                # The text as written (`*.bias` is a pattern, not YAML); a value
                # that is not a string is given in the list form.
                selector, problem = _selector({key.strip(): text})
                if selector is None:
                    return None, problem
                segments.append(selector)
            position = end + 1
            if position == len(raw):
                break
            if raw[position] not in ".[":
                return None, f"'{raw}': a ']' is followed by '.' or '['"
            if raw[position] == ".":
                position += 1
            continue
        stops = [index for index in (raw.find(".", position), raw.find("[", position)) if index != -1]
        end = min(stops) if stops else len(raw)
        key = raw[position:end]
        if not key or "]" in key:
            return None, f"'{raw}' has an empty key or a stray ']'"
        segments.append(key)
        if end == len(raw):
            break
        position = end + 1 if raw[end] == "." else end
    return tuple(segments), None


def _selector(raw: Mapping) -> tuple[ItemSelector | None, str | None]:
    if len(raw) != 1:
        return None, f"an item of a list is picked by one key and its value; got {dict(raw)!r}"
    ((key, value),) = raw.items()
    if not isinstance(key, str) or not key:
        return None, f"an item's key must be a non-empty string; got {key!r}"
    if isinstance(value, Mapping) or (isinstance(value, list) and not all(
            not isinstance(item, (Mapping, list)) for item in value)):
        return None, f"{key}: an item is picked by a plain value or a list of them; got {value!r}"
    return ItemSelector(key, _frozen(value)), None


def check_target(address: Address, session: Mapping, owned=FRAMEWORK_OWNED,
                 removed: frozenset[str] = frozenset()) -> str | None:
    """The problem with `address` as a target in `session`, or None.
    `owned`: paths the caller sets itself (a mission sets each
    experiment's `sessions_dir`; a direct `naavik run` owns none).
    `removed`: components the same overrides remove whole, so one may be
    listed again (`GROUP.NAME`, or `NAME` at the top level). A whole entry
    in a group, `GROUP.NAME`, is a new component or one listed there."""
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
        name = address.path[1] if len(address.path) == 2 else None
        if isinstance(name, str):
            listed = (framework.find_entry_path(session, name)
                      if name not in removed and framework.is_listed_component(session, name)
                      else None)
            if listed is None or listed == tuple(address.path):
                return None                 # a whole entry: a new component, or this one in place
            where = f"under '{listed[0]}'" if len(listed) == 2 else "at the top level"
            return (f"component '{name}' is listed {where}; "
                    f"'{address.path[0]}.{name}' would list it a second time")
        return (
            f"'{address.path[0]}' is a component group; address a component "
            "with 'component' instead of a path through the group (a new "
            f"one is added as '{address.path[0]}.NAME')"
        )
    first = address.path[0]
    listed = (framework.find_entry_path(session, first)
              if isinstance(first, str) and first not in removed else None)
    if listed is not None and len(listed) == 2:
        return (
            f"'{first}' is listed under '{listed[0]}'; address it with "
            "'component', or this would list it a second time at the top level"
        )
    for path in owned:
        shorter = min(len(path), len(address.path))
        if address.path[:shorter] == path[:shorter]:
            return (
                f"'{'.'.join(path)}' is set by the HPC layer for every task "
                "and cannot be addressed"
            )
    return None


def _key(path: tuple[Segment, ...]) -> str:
    """How a path is written for a reader: `a.b`, a dotted key as `a[b.c]`,
    an item as `a[key=value]` (no dot before a bracket)."""
    key = ""
    for segment in path:
        if isinstance(segment, ItemSelector):
            key += segment.describe()
        elif "." in segment:
            key += f"[{segment}]"
        else:
            key += f".{segment}" if key else segment
    return key


def _held_key(container: Mapping, segment: str) -> Any:
    """The key of `container` the path segment `segment` names: itself, or the
    number it is the text of (a file's `3:` is read as a number)."""
    if segment in container:
        return segment
    return next((key for key in container if _is_number(key) and str(key) == segment), segment)


def _is_number(key: Any) -> bool:
    return isinstance(key, (int, float)) and not isinstance(key, bool)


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
        if isinstance(value, Mapping) and isinstance(segment, str) and (key := _held_key(value, segment)) in value:
            value = value[key]
        elif isinstance(value, list):
            found = _positions(segment, value)
            if len(found) != 1:
                return _MISSING
            value = value[found[0]]
        else:
            return _MISSING
    return copy.deepcopy(value)


def is_missing(value: Any) -> bool:
    return value is _MISSING


def write(session: Mapping, address: Address, value: Any) -> dict:
    """A copy of `session` with `value` at `address` (missing keys are
    created; the value replaces what was there). ValueError, naming the
    address, for a path the config cannot take."""
    if address.component is None:
        return _with_value(session, address, value)
    entry = framework.component_entry_of(session, address.component)
    if not isinstance(entry, Mapping):
        raise ValueError(
            f"component '{address.component}' is configured with a "
            f"non-mapping value ({entry!r}); it has no keys to address"
        )
    return framework.with_entry(session, address.component, _with_value(entry, address, value))


def _with_value(base: Mapping, address: Address, value: Any) -> dict:
    updated = copy.deepcopy(dict(base))
    container: Any = updated
    for depth, segment in enumerate(address.path):
        last = depth == len(address.path) - 1
        if isinstance(container, dict):
            if isinstance(segment, ItemSelector):
                raise ValueError(f"{address.describe()}: {_where(address, depth)} is a mapping, "
                                 f"not a list, so it has no item {segment.describe()}")
            key = _held_key(container, segment)
            if last:
                container[key] = copy.deepcopy(value)
                break
            if container.get(key) is None:     # absent or null: filled in
                container[key] = {}
            container = container[key]
        elif isinstance(container, list):
            position = _list_position(segment, container, address, depth)
            if last:
                container[position] = copy.deepcopy(value)
                break
            if container[position] is None:
                container[position] = {}
            container = container[position]
        else:
            raise ValueError(
                f"{address.describe()}: {_where(address, depth)} is {container!r}, not "
                f"a mapping or a list, so it has no '{_key((segment,))}'"
            )
    return updated


def _positions(segment: Segment, items: list) -> list[int]:
    """The items `segment` picks: one position, or every item a selector
    matches."""
    if isinstance(segment, ItemSelector):
        return [index for index, item in enumerate(items) if segment.matches(item)]
    if segment.isdigit() and int(segment) < len(items):
        return [int(segment)]
    return []


def _list_position(segment: Segment, items: list, address: Address, depth: int) -> int:
    found = _positions(segment, items)
    if len(found) == 1:
        return found[0]
    within = _where(address, depth)
    if isinstance(segment, ItemSelector):
        count = "no item" if not found else f"{len(found)} items (positions {found})"
        raise ValueError(f"{address.describe()}: {within} has {count} with "
                         f"{segment.key} = {_thawed(segment.value)!r}; a selector picks exactly one")
    if not items:
        raise ValueError(f"{address.describe()}: {within} is an empty list; it has no '{segment}'")
    raise ValueError(
        f"{address.describe()}: {within} is a list of {len(items)} item(s); "
        f"'{segment}' is not one of its positions (0-{len(items) - 1})"
    )


def _where(address: Address, depth: int) -> str:
    """The first `depth` segments of `address`, as a reader names them."""
    path = _key(address.path[:depth])
    if address.component is None:
        return path or "the session"
    return f"{address.component}.{path}" if path else f"the {address.component} entry"


def _frozen(value: Any) -> Any:
    return tuple(_frozen(item) for item in value) if isinstance(value, (list, tuple)) else value


def _thawed(value: Any) -> Any:
    return [_thawed(item) for item in value] if isinstance(value, tuple) else value


class _Remove:
    """What an override that removes its key holds instead of a value."""

    def __repr__(self) -> str:
        return "REMOVE"


#: The value of an override written `remove: true`.
REMOVE = _Remove()


class EntryProblem(str):
    """A problem of one recipe entry: its text, and the entry's `index` in
    the list it was read from (so a client can mark that entry)."""

    index: int

    def __new__(cls, text: str, index: int) -> "EntryProblem":
        problem = super().__new__(cls, text)
        problem.index = index
        return problem


def parse_entries(entries, field: str, where: str, base: Mapping,
                  owned=FRAMEWORK_OWNED) -> tuple[list[tuple[Address, Any]], list[EntryProblem]]:
    """Recipe entries (`overrides`, `vary`) as (address, its `field`), each
    checked against `base` (`owned`: as `check_target`); an override with
    `remove: true` holds REMOVE. Returns the parsed entries and the problems,
    each saying which entry it is about (`EntryProblem.index`)."""
    parsed, problems = [], []
    seen = set()
    removed = frozenset(entry["component"] for entry in entries
                        if isinstance(entry, Mapping) and entry.get("remove") is True
                        and "path" not in entry and isinstance(entry.get("component"), str))
    for index, entry in enumerate(entries):
        here = f"{where}[{index}]"
        removes = isinstance(entry, Mapping) and entry.get("remove") is True
        if removes and "path" not in entry and isinstance(entry.get("component"), str) and entry["component"]:
            target, target_problems = Address(entry["component"], ()), []      # the whole entry
        else:
            target, target_problems = parse_address(entry, here)
        problems.extend(EntryProblem(problem, index) for problem in target_problems)
        if target is None:
            continue
        if problem := check_target(target, base, owned, removed):
            problems.append(EntryProblem(f"{here}: {problem}", index))
            continue
        if target in seen:
            problems.append(EntryProblem(f"{here}: {target.describe()} is addressed twice", index))
            continue
        seen.add(target)
        parsed.append((target, REMOVE if removes else entry[field]))
    return parsed, problems


def apply(session: Mapping, address: Address, value: Any) -> dict:
    """`write`, or `remove` when `value` is REMOVE."""
    return remove(session, address) if value is REMOVE else write(session, address, value)


def remove(session: Mapping, address: Address) -> dict:
    """A copy of `session` without the value at `address` (a key, a list
    item, or with no path the component's whole entry). ValueError, naming
    the address, when there is nothing there to remove."""
    if address.component is not None and not address.path:
        return framework.without_entry(session, address.component)
    if address.component is None:
        return _without_value(session, address)
    entry = framework.component_entry_of(session, address.component)
    if not isinstance(entry, Mapping):
        raise ValueError(f"{address.describe()}: the {address.component} entry has no keys to remove")
    return framework.with_entry(session, address.component, _without_value(entry, address))


def _without_value(base: Mapping, address: Address) -> dict:
    updated = copy.deepcopy(dict(base))
    container: Any = updated
    for depth, segment in enumerate(address.path):
        last = depth == len(address.path) - 1
        if isinstance(container, dict) and isinstance(segment, str):
            key = _held_key(container, segment)
            if key not in container:
                raise ValueError(f"{address.describe()}: {_where(address, depth)} has no "
                                 f"'{segment}' to remove")
            if last:
                del container[key]
                break
            container = container[key]
        elif isinstance(container, list):
            position = _list_position(segment, container, address, depth)
            if last:
                del container[position]
                break
            container = container[position]
        else:
            raise ValueError(f"{address.describe()}: {_where(address, depth)} is {container!r}; "
                             f"it has no '{_key((segment,))}' to remove")
    return updated


def concrete_path(session: Mapping, address: Address) -> tuple[str | int, ...] | None:
    """Where `address` is in `session`: keys and list positions from the
    session's top (a grouped component's entry under its group), or None
    when part of it is not there."""
    prefix: tuple = ()
    base: Any = session
    if address.component is not None:
        found = framework.find_entry_path(session, address.component)
        if found is None:
            return None
        prefix = found
        base = framework.component_entry_of(session, address.component)
    path: list = list(prefix)
    value = base
    for depth, segment in enumerate(address.path):
        if value is None or value is _MISSING:
            # Keys the address would add (no list to pick an item from).
            rest = address.path[depth:]
            if any(not isinstance(item, str) for item in rest):
                return None
            return (*path, *rest)
        if isinstance(value, Mapping) and isinstance(segment, str):
            key = _held_key(value, segment)
            path.append(key)
            value = value[key] if key in value else _MISSING
        elif isinstance(value, list):
            found_at = _positions(segment, value)
            if len(found_at) != 1:
                return None
            path.append(found_at[0])
            value = value[found_at[0]]
        else:
            return None
    return tuple(path)


def address_of(session: Mapping, path: Sequence[str | int], *, by_position: bool = False) -> Address | None:
    """The address a mission file's `overrides`/`vary` writes for the place
    `path` (keys and list positions from the session's top, as an outline
    shows it) in `session`: `{component, path}` inside a component listed in
    a group, else the top-level path, one `check_target` accepts. A list
    item is named by a key whose value is plain and unique among its items
    (`name` first), or, with `by_position`, by its position where it has no
    such key. None when the place is not in the session, or a list item
    there cannot be named (address the list whole)."""
    groups = framework.COMPONENT_GROUPS
    path = tuple(path)
    component, start = None, 0
    if len(path) >= 3 and path[0] in groups and isinstance(path[1], str) \
            and framework.find_entry_path(session, path[1]) == (path[0], path[1]):
        component, start = path[1], 2
    segments: list[Segment] = []
    node: Any = session
    for index, key in enumerate(path):
        if isinstance(node, list):
            if not isinstance(key, int) or not 0 <= key < len(node):
                return None
            segment = selector_of(node, key) or (str(key) if by_position else None)
        elif isinstance(node, Mapping) and key in node:
            segment = key if isinstance(key, str) else str(key) if _is_number(key) else None
        else:
            return None
        if segment is None:
            return None
        node = node[key]
        if index >= start:
            segments.append(segment)
    if not segments:
        return None
    address = Address(component, tuple(segments))
    return address if check_target(address, session, owned=()) is None else None


def selector_of(items: list, index: int) -> ItemSelector | None:
    """What picks `items[index]` in a path: a key of it whose value is plain and
    unique among the items (`name` first); None when it has none. A value
    asked at launch names nothing: it is another once it is given."""
    from naavik.session.ask_at_launch import is_asked

    item = items[index]
    if not isinstance(item, Mapping):
        return None
    keys = sorted(item, key=lambda key: (key != "name", str(key)))
    for key in keys:
        value = item[key]
        if not isinstance(key, str) or isinstance(value, (Mapping, list)) or is_asked(value):
            continue
        if sum(1 for other in items if isinstance(other, Mapping) and other.get(key) == value) == 1:
            return ItemSelector(key, value)
    return None
