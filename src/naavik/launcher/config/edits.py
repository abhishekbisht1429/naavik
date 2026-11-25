"""Editing a session config as a base file plus overrides.

An edit never rewrites its base: it is the base file and the overrides a
recipe would carry (`{component?, path, value}`, or `remove: true`), applied
by the same address rules as the compiler. `resolve` gives the session they
make, where each value comes from (the file that sets it, an override, or
the framework), the base's scalars as written, and the problems -- among
them a conflict when a file the edit started from has changed since.
`overrides_between` goes the other way: the fewest overrides that turn one
session into another, so an edited session can be kept as an edit.

Scalars cross an API as their text and YAML tag (`ScalarText`), never as a
bare number: `3e-4` and `3.0e-4` are both a float in a session file, and a
client shows what was written.
"""

from __future__ import annotations

import copy
import os
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

import yaml

from naavik.config_files import (
    INCLUDES_KEY,
    SESSIONS_KEY,
    ConfigFileError,
    ConfigReader,
    ConfigSource,
    LocalFiles,
    check_no_interpolation,
    load_session,
    yaml_loader,
)
from naavik.launcher import framework
from naavik.launcher.config import address as addresses
from naavik.launcher.config.address import FRAMEWORK_OWNED, Address, ItemSelector
from naavik.launcher.errors import Item, Location, Problem, ProblemKind

#: A leaf's place in a session: keys and list positions from its top.
Path = tuple[str | int, ...]


# -- scalars as text --------------------------------------------------------------------------

#: The YAML tags a config scalar has.
SCALAR_TAGS = ("null", "bool", "int", "float", "str")
_PYTHON_TYPES = {"null": type(None), "bool": bool, "int": int, "float": float, "str": str}


@dataclass(frozen=True)
class ScalarText:
    """A scalar as written (`text`) and what it reads as (`tag`)."""

    text: str
    tag: str

    def __post_init__(self) -> None:
        if self.tag not in SCALAR_TAGS:
            raise ValueError(f"tag must be one of {list(SCALAR_TAGS)}; got {self.tag!r}")

    def as_json(self) -> dict:
        return {"text": self.text, "tag": self.tag}


def scalar_text(value: Any) -> ScalarText:
    """`value` written as a session file would hold it."""
    tag = _tag_of(value)
    if tag is None:
        raise TypeError(f"{value!r} is not a scalar")
    if tag == "str":
        return ScalarText(value, "str")
    return ScalarText(yaml.safe_dump(value, default_flow_style=True).split("\n", 1)[0], tag)


def scalar_value(scalar: ScalarText) -> Any:
    """The value `scalar` stands for. A `str` is its text as is; any other
    tag is read as a session file reads it, and must read as that tag:
    ValueError otherwise (`yes` is not an int)."""
    if scalar.tag == "str":
        return scalar.text
    try:
        value = yaml.load(scalar.text, Loader=yaml_loader())
    except yaml.YAMLError as error:
        raise ValueError(f"{scalar.text!r} is not a YAML scalar ({error})") from None
    if _tag_of(value) != scalar.tag:
        raise ValueError(f"{scalar.text!r} reads as {_tag_of(value) or type(value).__name__}, "
                         f"not {scalar.tag}")
    return value


def scalar_texts(data: bytes) -> dict[Path, ScalarText]:
    """Every scalar of a session (or fragment) file, as written, by its path
    in the session (the earlier `sessions: [entry]` form read as its entry;
    `includes` left out)."""
    root = yaml.compose(data.decode("utf-8"), Loader=yaml_loader())
    found: dict[Path, ScalarText] = {}
    if root is None:
        return found
    if isinstance(root, yaml.MappingNode):
        for key, value in root.value:
            if key.value == SESSIONS_KEY and isinstance(value, yaml.SequenceNode) and value.value:
                root = value.value[0]
                break
    _collect(root, (), found)
    found = {path: text for path, text in found.items() if not path or path[0] != INCLUDES_KEY}
    return found


def _collect(node, path: Path, found: dict) -> None:
    if isinstance(node, yaml.MappingNode):
        for key, value in node.value:
            _collect(value, (*path, key.value), found)
    elif isinstance(node, yaml.SequenceNode):
        for index, value in enumerate(node.value):
            _collect(value, (*path, index), found)
    elif isinstance(node, yaml.ScalarNode):
        tag = node.tag.rsplit(":", 1)[-1]
        if tag in SCALAR_TAGS:
            found[path] = ScalarText(node.value, tag)


def _tag_of(value: Any) -> str | None:
    for tag in ("null", "bool", "int", "float", "str"):
        if type(value) is _PYTHON_TYPES[tag]:
            return tag
    return None


# -- an edit and what it resolves to ----------------------------------------------------------


@dataclass(frozen=True)
class ConfigEdit:
    """A base session file, the files it was built from when the edit
    started (with their content hashes), and the overrides on top."""

    base_file: str
    sources: tuple[ConfigSource, ...]
    overrides: tuple[Mapping, ...] = ()

    def with_overrides(self, overrides) -> ConfigEdit:
        return ConfigEdit(self.base_file, self.sources, tuple(overrides))


def start_edit(base_file: str | os.PathLike, *, reader: ConfigReader | None = None,
               overrides=()) -> ConfigEdit:
    """An edit of `base_file`, recording the files it is built from now."""
    loaded = load_session(base_file, reader=reader)
    return ConfigEdit(os.fspath(base_file), tuple(loaded.sources), tuple(overrides))


@dataclass(frozen=True)
class Origin:
    """Where a value comes from: `base` (set by `file`), `override` (number
    `override` of the edit's), or `framework` (set for every run, such as a
    mission's `sessions_dir`)."""

    kind: str
    file: str | None = None
    override: int | None = None

    def as_json(self) -> dict:
        return {"kind": self.kind, "file": self.file, "override": self.override}


@dataclass(frozen=True)
class ResolvedEdit:
    """The session an edit makes, each leaf's origin, the base's scalars as
    written, and the problems (an empty tuple: the edit applies)."""

    session: dict
    origins: dict[Path, Origin]
    texts: dict[Path, ScalarText]
    problems: tuple[Problem, ...] = field(default=())

    @property
    def conflict(self) -> bool:
        """Whether a file the edit started from has changed."""
        return any(problem.kind is ProblemKind.CONFLICT for problem in self.problems)


def resolve(edit: ConfigEdit, *, reader: ConfigReader | None = None,
            owned=FRAMEWORK_OWNED) -> ResolvedEdit:
    """What `edit` makes of its base as the base is now. `owned`: the
    session paths the framework sets (a mission's `sessions_dir`; a direct
    run owns none). ConfigFileError when the base cannot be loaded."""
    reader = reader or LocalFiles()
    loaded = load_session(edit.base_file, reader=reader)
    problems: list[Problem] = list(_conflicts(edit.sources, loaded.sources))
    base = loaded.session

    raw = {source.path: reader.read(source.path) or b"" for source in loaded.sources}
    files = {source.path: _session_part(raw[source.path]) for source in loaded.sources}
    depth = _depths(loaded.sources)
    texts_of = {path: scalar_texts(data) for path, data in raw.items()}

    origins: dict[Path, Origin] = {}
    texts: dict[Path, ScalarText] = {}
    for path in _leaves(base):
        setting = [source.path for source in loaded.sources if _has(files[source.path], path)]
        file = min(setting, key=lambda name: depth[name]) if setting else edit.base_file
        origins[path] = Origin("base", file=file)
        if path in texts_of.get(file, {}):
            texts[path] = texts_of[file][path]

    entries, found = addresses.parse_entries(edit.overrides, "value", "overrides", base)
    problems.extend(Problem(message, ProblemKind.INVALID_VALUE) for message in found)
    session = base
    indices = {_address_of(entry): index for index, entry in enumerate(edit.overrides)}
    for target, value in entries:
        index = indices.get(target)
        before = addresses.concrete_path(session, target)
        try:
            session = addresses.apply(session, target, value)
        except ValueError as error:
            problems.append(Problem(f"overrides[{index}]: {error}", ProblemKind.INVALID_VALUE,
                                    Location(path=("overrides", Item(index)))))
            continue
        where = before if value is addresses.REMOVE else addresses.concrete_path(session, target)
        for path in list(origins):
            if where is not None and path[:len(where)] == where:
                del origins[path]
                texts.pop(path, None)
        if value is not addresses.REMOVE and where is not None:
            for path in _leaves(_at(session, where), where):
                origins[path] = Origin("override", override=index)
    for path in origins:
        if any(path[:len(owned_path)] == owned_path for owned_path in owned):
            origins[path] = Origin("framework")
    try:
        check_no_interpolation(session, "the edited session")
    except ConfigFileError as error:
        problems.append(Problem(str(error), ProblemKind.INVALID_VALUE))
    return ResolvedEdit(session, origins, texts, tuple(problems))


def _conflicts(started: tuple[ConfigSource, ...], now: list[ConfigSource]):
    before = {source.path: source.sha256 for source in started}
    after = {source.path: source.sha256 for source in now}
    for path in sorted(set(before) | set(after)):
        if before.get(path) == after.get(path):
            continue
        change = ("is no longer included" if path not in after else
                  "is now included" if path not in before else "has changed")
        yield Problem(f"{path} {change} since the edit started; review the edit against it",
                      ProblemKind.CONFLICT, Location(file=path))


def _session_part(data: bytes) -> Any:
    loaded = yaml.load(data.decode("utf-8"), Loader=yaml_loader()) or {}
    if isinstance(loaded, dict) and isinstance(loaded.get(SESSIONS_KEY), list) and loaded[SESSIONS_KEY]:
        loaded = loaded[SESSIONS_KEY][0]
    if isinstance(loaded, dict):
        loaded.pop(INCLUDES_KEY, None)
    return loaded


def _depths(sources) -> dict[str, int]:
    """How deep each file is included: the file loaded is 0. A file overrides
    what it includes, so a value's origin is the shallowest file setting it."""
    parent = {source.path: source.included_by for source in sources}
    depths = {}
    for path in parent:
        depth, here = 0, path
        while parent.get(here) is not None:
            depth, here = depth + 1, parent[here]
        depths[path] = depth
    return depths


def _leaves(value: Any, path: Path = ()) -> list[Path]:
    """The paths of `value`'s scalars and empty containers."""
    if isinstance(value, Mapping) and value:
        return [leaf for key, item in value.items() for leaf in _leaves(item, (*path, key))]
    if isinstance(value, list) and value:
        return [leaf for index, item in enumerate(value) for leaf in _leaves(item, (*path, index))]
    return [path]


def _has(value: Any, path: Path) -> bool:
    for key in path:
        if isinstance(value, Mapping) and key in value:
            value = value[key]
        elif isinstance(value, list) and isinstance(key, int) and key < len(value):
            value = value[key]
        else:
            return False
    return True


def _at(value: Any, path: Path) -> Any:
    for key in path:
        value = value[key]
    return value


def _address_of(entry: Mapping) -> Address | None:
    if entry.get("remove") is True and "path" not in entry and entry.get("component"):
        return Address(entry["component"], ())
    target, _ = addresses.parse_address(entry, "")
    return target


# -- from two sessions to the overrides between them -----------------------------------------

#: `item_key(component, path)`: the key naming the items of the list at
#: `path` (inside `component`'s entry, or in the session when None), or None
#: for a list replaced whole. A client reads it from the component catalog
#: (`x-naavik-item-key`).
ItemKeyOf = Callable[[str | None, tuple], str | None]


def overrides_between(base: Mapping, edited: Mapping, *, item_key: ItemKeyOf | None = None) -> list[dict]:
    """The fewest overrides that make `edited` from `base`, in the recipe
    form, paths in the list form. A component's values are addressed through
    the component; one only in `edited` is added at the top level, one only
    in `base` removed whole. A keyed list (`item_key`) is edited item by
    item while its items keep their order; any other list changed is
    replaced whole. ValueError for a key an address cannot name."""
    item_key = item_key or (lambda component, path: None)
    found: list[dict] = []
    base_components = framework.component_names(base)
    edited_components = framework.component_names(edited)
    for name in base_components:
        if name not in edited_components:
            found.append({"component": name, "remove": True})
    for name in edited_components:
        if name not in base_components:
            found.append({"path": [name], "value": copy.deepcopy(_written_entry(edited, name))})
            continue
        before, after = _written_entry(base, name), _written_entry(edited, name)
        if not isinstance(before, Mapping) or not isinstance(after, Mapping):
            if before != after:
                found.append({"component": name, "remove": True})
                found.append({"path": [name], "value": copy.deepcopy(after)})
            continue
        _diff(before, after, (), name, item_key, found)
    skipped = {*base_components, *edited_components, *framework.COMPONENT_GROUPS}
    rest_before = {key: value for key, value in base.items() if key not in skipped}
    rest_after = {key: value for key, value in edited.items() if key not in skipped}
    _diff(rest_before, rest_after, (), None, item_key, found)
    return found


def _written_entry(session: Mapping, name: str) -> Any:
    """`name`'s entry exactly as written (an empty one stays None)."""
    return _at(session, framework.find_entry_path(session, name))


def _diff(before: Any, after: Any, path: tuple, component: str | None, item_key: ItemKeyOf,
          found: list) -> None:
    if before == after and type(before) is type(after):
        return
    if isinstance(before, Mapping) and isinstance(after, Mapping):
        for key in before:
            if key not in after:
                found.append(_entry(component, (*path, _segment(key, path)), remove=True))
        for key, value in after.items():
            segment = _segment(key, path)
            if key not in before:
                found.append(_entry(component, (*path, segment), value))
            else:
                _diff(before[key], value, (*path, segment), component, item_key, found)
        return
    if isinstance(before, list) and isinstance(after, list):
        key = item_key(component, path)
        names_before = _item_names(before, key)
        names_after = _item_names(after, key)
        kept = [name for name in names_before if name in names_after] if names_before is not None else None
        if names_before is not None and names_after is not None and kept == names_after:
            # The same items in the same order, some perhaps removed: by key.
            for name, item in zip(names_before, before):
                selector = ItemSelector(key, name)
                if name not in names_after:
                    found.append(_entry(component, (*path, selector), remove=True))
                else:
                    _diff(item, after[names_after.index(name)], (*path, selector), component,
                          item_key, found)
            return
    found.append(_entry(component, path, after))


def _item_names(items: list, key: str | None) -> list | None:
    """The items' `key` values (hashable), or None when they do not all have
    one or two share one."""
    if key is None or not all(isinstance(item, Mapping) and key in item for item in items):
        return None
    names = [ItemSelector(key, _hashable(item[key])).value for item in items]
    return names if len(set(names)) == len(names) else None


def _hashable(value: Any) -> Any:
    return tuple(_hashable(item) for item in value) if isinstance(value, list) else value


def _segment(key: Any, path: tuple) -> str:
    if not isinstance(key, str) or not key or "[" in key or "]" in key:
        raise ValueError(f"{_shown(path)}: the key {key!r} cannot be addressed by an override "
                         "(keys are non-empty strings without '[' or ']')")
    return key


def _shown(path: tuple) -> str:
    return Address(None, path).describe() if path else "the session"


def _entry(component: str | None, path: tuple, value: Any = None, *, remove: bool = False) -> dict:
    entry = Address(component, path).as_json()
    if remove:
        entry["remove"] = True
    else:
        entry["value"] = copy.deepcopy(value)
    return entry
