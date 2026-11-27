"""Editing a session config as a base file plus overrides.

An edit never rewrites its base: it is the base file and the overrides a
recipe would carry (`{component?, path, value}`, or `remove: true`), applied
by the same address rules as the compiler. `resolve` gives the session they
make, where each value comes from (the file that sets it, an override, or
the framework), the base's scalars as written, and the problems -- among
them a conflict when a file the edit started from has changed since.
`overrides_between` goes the other way: the fewest overrides that turn one
session into another, so an edited session can be kept as an edit. An edit
is kept as a recipe's overrides, or `save_session_file` writes it as a new
session file, the base's comments and text kept.

Scalars cross an API as their text and YAML tag (`ScalarText`), never as a
bare number: `3e-4` and `3.0e-4` are both a float in a session file, and a
client shows what was written.
"""

from __future__ import annotations

import copy
import hashlib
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
from naavik.launcher.errors import Item, Location, PlanError, Problem, ProblemKind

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


# -- the session files of a repository -------------------------------------------------------

#: The keys that make a file a session file, at its top (or in its
#: earlier-form `sessions[0]`): its config, or the files it is built on.
SESSION_FILE_KEYS = ("session_config", INCLUDES_KEY)


@dataclass(frozen=True)
class SessionFile:
    """A session file of a repository: `path` (relative to its root), and
    why it cannot be loaded (`problem`; None when it loads)."""

    path: str
    problem: str | None = None


def is_session_file(path: str | os.PathLike, *, reader: ConfigReader | None = None) -> bool:
    """Whether the YAML file at `path` is a session file: its top (or its
    earlier-form `sessions[0]`) has a key of SESSION_FILE_KEYS. A file that
    is not YAML, or cannot be read, is not."""
    reader = reader or LocalFiles()
    try:
        top = yaml.load((reader.read(os.fspath(path)) or b"").decode("utf-8"), Loader=yaml_loader())
    except (yaml.YAMLError, UnicodeDecodeError, ConfigFileError):
        return False
    if isinstance(top, dict) and isinstance(top.get(SESSIONS_KEY), list) and top[SESSIONS_KEY]:
        top = top[SESSIONS_KEY][0]
    return isinstance(top, dict) and any(key in top for key in SESSION_FILE_KEYS)


def session_files(root: str | os.PathLike, *, reader: ConfigReader | None = None) -> list[SessionFile]:
    """The session files (`is_session_file`) of the repository at `root`:
    every `.yaml` / `.yml` file of its working tree (tracked, or untracked
    and not ignored) that is one, those that do not load listed with their
    problem. Mission and project files are not session files."""
    from naavik.launcher.ports.repository import GitRepository

    repository = GitRepository(root)
    reader = reader or LocalFiles()
    found = []
    for name in repository.working_files("*.yaml", "*.yml"):
        path = os.path.join(repository.root, name)
        if not is_session_file(path, reader=reader):
            continue
        try:
            load_session(path, reader=reader)
            found.append(SessionFile(name))
        except ConfigFileError as error:
            found.append(SessionFile(name, str(error)))
    return found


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

    @property
    def components(self) -> list[SessionComponent]:
        """The components the session lists (`session_components`)."""
        return session_components(self.session)


@dataclass(frozen=True)
class SessionComponent:
    """A component a session lists: its instance name (its key), the
    registered component that implements it, and the keys to its entry."""

    instance: str
    component: str
    path: tuple[str, ...]


def session_components(session: Any) -> list[SessionComponent]:
    """The components `session` lists, in the order it lists them."""
    if not isinstance(session, Mapping):
        return []
    return [SessionComponent(name, framework.registered_name_of(name),
                             tuple(framework.find_entry_path(session, name) or (name,)))
            for name in framework.component_names(session)]


def resolve_or_refuse(edit: ConfigEdit, *, reader: ConfigReader | None = None,
                      owned=FRAMEWORK_OWNED) -> ResolvedEdit:
    """What `edit` makes of its base (`resolve`), refused unless it applies:
    PlanError with every problem (a conflict when a file it started from
    changed)."""
    resolved = resolve(edit, reader=reader, owned=owned)
    if resolved.problems:
        raise PlanError(list(resolved.problems))
    return resolved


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

    entries, found = addresses.parse_entries(edit.overrides, "value", "overrides", base, owned)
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
    the component; one only in `edited` is added where `edited` lists it
    (`[GROUP, NAME]` in a group), one only in `base` removed whole. A keyed list (`item_key`) is edited item by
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
            found.append({"path": list(framework.find_entry_path(edited, name)),
                          "value": copy.deepcopy(_written_entry(edited, name))})
            continue
        before, after = _written_entry(base, name), _written_entry(edited, name)
        if not isinstance(before, Mapping) or not isinstance(after, Mapping):
            if before == after and type(before) is type(after):
                continue
            if framework.find_entry_path(base, name) == framework.find_entry_path(edited, name):
                found.append({"path": list(framework.find_entry_path(edited, name)),
                              "value": copy.deepcopy(after)})                    # replaced in place
            else:
                found.append({"component": name, "remove": True})
                found.append({"path": list(framework.find_entry_path(edited, name)),
                              "value": copy.deepcopy(after)})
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


# -- saving an edit as a new session file ------------------------------------------------------


# -- an edit as an editor writes it ---------------------------------------------------------


class UnreadableEdit(ValueError):
    """What an editor gave that does not read as an edit: an override that
    is not one value, or a session's text that is not a session. `problems`:
    each, where it goes in the session when that is known."""

    def __init__(self, message: str, problems: tuple[Problem, ...] = ()):
        super().__init__(message)
        self.problems = problems


@dataclass(frozen=True)
class OverrideText:
    """One override as an editor writes it (a recipe's `{component?, path,
    value}`): `path` dotted, in the session (through a component group too:
    `hooks.checkpointer.checkpoint_every` is the checkpointer's) or in
    `component`'s entry; the value a scalar as its text (`scalar`), a
    mapping or list as YAML text (`value_yaml`), or `remove` -- exactly one
    (UnreadableEdit otherwise)."""

    path: str
    component: str | None = None
    scalar: ScalarText | None = None
    value_yaml: str | None = None
    remove: bool = False

    def __post_init__(self) -> None:
        if (self.scalar is not None) + (self.value_yaml is not None) + self.remove != 1:
            raise UnreadableEdit("an override has exactly one of a scalar, YAML text, remove")

    def entry(self, index: int) -> dict:
        """The override as `ConfigEdit.overrides` holds it (the `index`th):
        a key of a component listed in a group (`GROUP.NAME.KEY`) as that
        component's, its removal (`GROUP.NAME`) as its whole entry's;
        UnreadableEdit, located where it goes, when its value does not read."""
        entry = self._addressed()
        if self.remove:
            return {**entry, "remove": True}
        try:
            if self.scalar is not None:
                entry["value"] = scalar_value(self.scalar)
            else:
                entry["value"] = yaml.load(self.value_yaml, Loader=yaml_loader())
        except (ValueError, yaml.YAMLError) as error:
            message = f"overrides[{index}]: {error}"
            raise UnreadableEdit(message, (Problem(message, ProblemKind.INVALID_VALUE,
                                                   self._location()),)) from None
        return entry

    def _addressed(self) -> dict:
        """`{component?, path?}` as the edit addresses it: a key through a
        component group (`hooks.<name>.<key>...`) as `{component: <name>,
        path: the rest}`; `hooks.<name>` removed as `{component: <name>}`
        (its whole entry), set as itself (a component added in its group)."""
        if self.component is not None:
            return {"component": self.component, "path": self.path}
        segments = self._segments()
        if (segments is not None and len(segments) >= 2
                and segments[0] in framework.COMPONENT_GROUPS and isinstance(segments[1], str)):
            rest = segments[2:]
            if rest:
                return {"component": segments[1], "path": Address(None, rest).describe()}
            if self.remove:
                return {"component": segments[1]}
        return {"path": self.path}

    def _segments(self) -> tuple | None:
        """The session path `path` names (None: not read, left to the edit
        to refuse)."""
        address, problems = addresses.parse_address({"path": self.path}, "path")
        if problems or address is None:
            return None
        return tuple(address.path)

    def _location(self) -> Location | None:
        """Where in the session the value goes: the path it sets (None for a
        component's, which is inside its entry, or a path not read)."""
        if self.component is not None:
            return None
        segments = self._segments()
        if segments is None or not all(isinstance(segment, (str, int)) for segment in segments):
            return None
        return Location(None, segments)


def override_entries(overrides) -> tuple[dict, ...]:
    """`overrides` (OverrideTexts) as `ConfigEdit.overrides` holds them."""
    return tuple(override.entry(index) for index, override in enumerate(overrides))


def overrides_from_text(edit: ConfigEdit, text: str, *,
                        reader: ConfigReader | None = None) -> list[OverrideText]:
    """The fewest overrides that make the session written as `text` from
    `edit`'s base as it is now (`edit`'s own overrides are not used): each
    at its path in the session (a component's entry where it is listed), a
    scalar as `text` writes it. PlanError when the base does not resolve,
    UnreadableEdit when `text` is no session."""
    base = resolve_or_refuse(edit.with_overrides(()), reader=reader, owned=()).session
    try:
        edited = yaml.load(text, Loader=yaml_loader())
        texts = scalar_texts(text.encode("utf-8"))
    except yaml.YAMLError as error:
        raise UnreadableEdit(f"the session is not YAML: {error}") from None
    if not isinstance(edited, dict):
        raise UnreadableEdit("the session is a mapping of keys to values")
    try:
        entries = overrides_between(base, edited)
    except ValueError as error:
        raise UnreadableEdit(str(error)) from None
    return [_override_text(entry, base, edited, texts) for entry in entries]


def _override_text(entry: dict, base: dict, edited: dict, texts: dict) -> OverrideText:
    """One `overrides_between` entry at its path in the session, a scalar as
    it is written in `texts`."""
    segments: tuple = ()
    if entry.get("path"):
        address, _ = addresses.parse_address({"path": entry["path"]}, "path")
        segments = address.path
    if entry.get("component") is not None:
        name = entry["component"]
        segments = (*(framework.find_entry_path(edited, name) or framework.find_entry_path(base, name)),
                    *segments)
    path = Address(None, segments).describe()
    if entry.get("remove"):
        return OverrideText(path, remove=True)
    value = entry["value"]
    if isinstance(value, (dict, list)):
        return OverrideText(path, value_yaml=yaml.safe_dump(value, default_flow_style=True).strip())
    return OverrideText(path, scalar=texts.get(tuple(segments)) or scalar_text(value))


def save_session_file(edit: ConfigEdit, target: str | os.PathLike, *,
                      expected_sha256: str | None = None) -> ConfigSource:
    """Write `edit` as a new session file at `target`: the base file with
    the edit's changes, its comments, order and untouched text kept, its
    `includes` kept (pointing at the same files from `target`'s folder).

    Refused (`PlanError`, every problem) when the edit does not apply, a
    file it started from has changed (a conflict), a change cannot be
    written into the file (removing what an include sets), or the written
    file would not load back as the edit's session. `target` must not exist,
    unless `expected_sha256` is its current content's hash (it was not
    changed since it was read). Returns what was written."""
    from ruamel.yaml import YAML
    from ruamel.yaml.util import load_yaml_guess_indent

    reader = LocalFiles()
    result = resolve(edit, reader=reader, owned=())
    if result.problems:
        raise PlanError(list(result.problems))
    loaded = load_session(edit.base_file, reader=reader)
    base_path = loaded.sources[0].path
    target_path = os.path.realpath(os.fspath(target))
    _check_target_file(target_path, expected_sha256)

    text = (reader.read(base_path) or b"").decode("utf-8")
    _, indent, sequence_offset = load_yaml_guess_indent(text) if text.strip() else (None, 2, 0)
    yaml_rt = YAML()
    yaml_rt.preserve_quotes = True
    yaml_rt.width = 4096
    yaml_rt.indent(mapping=max(indent - sequence_offset, 2) if sequence_offset else indent,
                   sequence=indent, offset=sequence_offset)
    document = yaml_rt.load(text) if text.strip() else None
    if document is None:
        from ruamel.yaml.comments import CommentedMap

        document = CommentedMap()
    own = document
    if loaded.wrapped:
        own = document[SESSIONS_KEY][0]       # written in the current form
    problems: list[Problem] = []
    for override in overrides_between(loaded.session, result.session):
        try:
            _apply_to_file(own, loaded.session, result.session, override)
        except ValueError as error:
            problems.append(Problem(str(error), ProblemKind.INVALID_VALUE))
    if problems:
        raise PlanError(problems)
    includes = own.get(INCLUDES_KEY)
    if isinstance(includes, list):
        for index, name in enumerate(includes):
            included = reader.resolve(name, base_path)
            relative = os.path.relpath(included, os.path.dirname(target_path))
            if relative != name:
                includes[index] = relative

    import io

    written = io.StringIO()
    yaml_rt.dump(own, written)
    data = written.getvalue().encode("utf-8")
    _check_written(data, target_path, result.session)
    temporary = f"{target_path}.{os.getpid()}.tmp"
    with open(temporary, "wb") as handle:
        handle.write(data)
    _check_target_file(target_path, expected_sha256)      # nothing changed it meanwhile
    os.replace(temporary, target_path)
    return ConfigSource(target_path, hashlib.sha256(data).hexdigest(), None)


def _check_target_file(path: str, expected_sha256: str | None) -> None:
    if not os.path.exists(path):
        if expected_sha256 is not None:
            raise PlanError([Problem(f"{path} no longer exists; it was expected with content "
                                     f"{expected_sha256[:12]}", ProblemKind.CONFLICT, Location(file=path))])
        return
    if expected_sha256 is None:
        raise PlanError([Problem(f"{path} already exists; saving never overwrites a file it "
                                 "was not given the content hash of", ProblemKind.CONFLICT,
                                 Location(file=path))])
    with open(path, "rb") as handle:
        current = hashlib.sha256(handle.read()).hexdigest()
    if current != expected_sha256:
        raise PlanError([Problem(f"{path} has changed since it was read; read it again",
                                 ProblemKind.CONFLICT, Location(file=path))])


def _check_written(data: bytes, target_path: str, session: dict) -> None:
    """The file to write loads back as `session`, includes and all."""

    class _Pending(LocalFiles):
        def read(self, path: str) -> bytes | None:
            return data if path == target_path else super().read(path)

    try:
        reloaded = load_session(target_path, reader=_Pending()).session
    except ConfigFileError as error:
        raise PlanError([Problem(f"the file to write would not load: {error}")]) from None
    if reloaded != session:
        raise PlanError([Problem("the file to write would not load as the edited session; "
                                 "nothing was written")])


def _apply_to_file(own, merged: dict, edited: dict, override: Mapping) -> None:
    """Make `override` (an override from the merged base to the edited
    session) in the file's own content `own`: at the place it has in the
    merged session, so a grouped component's change lands in its group."""
    if override.get("remove") is True and "path" not in override:
        path = framework.find_entry_path(merged, override["component"])
        _remove_from_file(own, path)
        return
    target, _ = addresses.parse_address(override, "")
    removing = override.get("remove") is True
    where = addresses.concrete_path(merged if removing else edited, target)
    if where is None:
        raise ValueError(f"{target.describe()}: cannot be placed in the file")
    if removing:
        _remove_from_file(own, where)
    else:
        _set_in_file(own, where, edited)


def _set_in_file(own, path: Path, edited: dict) -> None:
    """Set the edited value at `path` in the file's content. A mapping the
    file does not have yet is added empty (the file overlays its includes
    key by key); a list it does not hold as it is (absent, or another
    length) is written whole, as lists are merged."""
    from ruamel.yaml.comments import CommentedMap

    node, value = own, edited
    for depth, key in enumerate(path):
        value = value[key]
        if depth == len(path) - 1:
            node[key] = _written(value)
            return
        held = (isinstance(node, Mapping) and key in node) or (
            isinstance(node, list) and isinstance(key, int) and key < len(node))
        child = node[key] if held else None
        if isinstance(child, Mapping) or (isinstance(child, list) and len(child) == len(value)):
            node = child
        elif isinstance(value, Mapping) and not held:
            node[key] = CommentedMap()
            node = node[key]
        else:
            node[key] = _written(value)
            return


def _remove_from_file(own, path: Path) -> None:
    container = own
    for depth, key in enumerate(path):
        last = depth == len(path) - 1
        present = (isinstance(container, Mapping) and key in container) or (
            isinstance(container, list) and isinstance(key, int) and key < len(container))
        if not present:
            raise ValueError(f"{_shown_path(path)} is set by an included file; a session file "
                             "cannot remove what it includes (drop the include, or edit that file)")
        if last:
            del container[key]
            return
        container = container[key]


def _shown_path(path: Path) -> str:
    text = ""
    for key in path:
        text += f"[{key}]" if isinstance(key, int) else (f".{key}" if text else str(key))
    return text


def _written(value: Any) -> Any:
    """`value` for ruamel to write so the session loader reads it back the
    same: a string it would read as something else is quoted."""
    from ruamel.yaml.scalarstring import SingleQuotedScalarString

    if isinstance(value, Mapping):
        return {key: _written(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_written(item) for item in value]
    if isinstance(value, str):
        try:
            reads = yaml.load(value, Loader=yaml_loader())
        except yaml.YAMLError:
            reads = None
        if reads != value or not value or value != value.strip():
            return SingleQuotedScalarString(value)
    return value
