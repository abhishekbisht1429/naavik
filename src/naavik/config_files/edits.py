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
import os
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

import yaml

from naavik.config_files.interpolation import check_no_interpolation
from naavik.config_files.loading import (
    INCLUDE_COMPONENTS_KEY,
    INCLUDE_FILE_KEY,
    INCLUDES_KEY,
    SESSIONS_KEY,
    ConfigFileError,
    ConfigReader,
    ConfigSource,
    LocalFiles,
    load_session,
    read_yaml,
    shared_settings_problem,
    taken_entries,
)
from naavik.launcher import framework
from naavik.config_files import address as addresses
from naavik.config_files.address import FRAMEWORK_OWNED, Address, ItemSelector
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
        value = read_yaml(scalar.text)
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
    text = data.decode("utf-8")
    return _scalar_texts(text, read_yaml(text))


def _scalar_texts(text: str, value: Any) -> dict[Path, ScalarText]:
    """`scalar_texts` of `text`, `value` its session read (`read_yaml`)."""
    # The text as written from untyped nodes; what each reads as from the
    # session read of the same text, at the same place.
    root = yaml.compose(text, Loader=yaml.BaseLoader)
    found: dict[Path, ScalarText] = {}
    if root is None:
        return found
    if isinstance(root, yaml.MappingNode) and isinstance(value, dict):
        for key, item in root.value:
            if (key.value == SESSIONS_KEY and isinstance(item, yaml.SequenceNode) and item.value
                    and isinstance(value.get(SESSIONS_KEY), list)):
                root, value = item.value[0], value[SESSIONS_KEY][0]
                break
    _collect(root, value, (), found)
    found = {path: text for path, text in found.items() if not path or path[0] != INCLUDES_KEY}
    return found


def _collect(node, value: Any, path: Path, found: dict) -> None:
    """The scalars under `node`, each tagged as `value` (the read of the
    same text) holds it there. Keys are kept as written; a `<<` merge key
    is passed over, its values found where they are written."""
    if isinstance(node, yaml.MappingNode) and isinstance(value, dict):
        # Every key read as a string: each is its text. Otherwise a key is read as written.
        as_written = all(isinstance(read, str) for read in value)
        for key, item in node.value:
            if key.value == "<<" and key.style is None:
                continue
            read_key = key.value if as_written else read_yaml(yaml.serialize(key, Dumper=yaml.BaseDumper))
            if read_key in value:
                _collect(item, value[read_key], (*path, key.value), found)
    elif isinstance(node, yaml.SequenceNode) and isinstance(value, list):
        for index, (item, read) in enumerate(zip(node.value, value)):
            _collect(item, read, (*path, index), found)
    elif isinstance(node, yaml.ScalarNode) and (tag := _tag_of(value)) is not None:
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
    """A session file of a repository: `path` (relative to its root), why
    it cannot be loaded (`problem`; None when it loads), and its
    `session_type` (None when it does not load)."""

    path: str
    problem: str | None = None
    session_type: str | None = None


def is_session_file(path: str | os.PathLike, *, reader: ConfigReader | None = None) -> bool:
    """Whether the YAML file at `path` reads as a session file by its own
    content: its top (or its earlier-form `sessions[0]`) has a key of
    SESSION_FILE_KEYS. A file that is not YAML, or cannot be read, is not.
    (Which files of a repository are sessions -- a file others include is a
    fragment -- is the config file graph's: `session_files`.)"""
    reader = reader or LocalFiles()
    try:
        top = read_yaml(reader.read(os.fspath(path)) or b"")
    except (yaml.YAMLError, UnicodeDecodeError, ConfigFileError):
        return False
    if isinstance(top, dict) and isinstance(top.get(SESSIONS_KEY), list) and top[SESSIONS_KEY]:
        top = top[SESSIONS_KEY][0]
    return isinstance(top, dict) and any(key in top for key in SESSION_FILE_KEYS)


def session_files(root: str | os.PathLike, *, reader: ConfigReader | None = None) -> list[SessionFile]:
    """The session files of the repository at `root`, as its config file
    graph has them (`graph.read_config_file_graph`): every working-tree
    `.yaml` / `.yml` file that is a session, those that do not load listed
    with their problem. A fragment (a file another includes) is not one,
    unless it has its own `session_config`; mission and project files are
    not."""
    from naavik.config_files.graph import SESSION, read_config_file_graph

    graph = read_config_file_graph(root, (), reader=reader)
    return [SessionFile(item.path, item.problem, item.session_type) for item in graph.of_kind(SESSION)]


# -- an edit and what it resolves to ----------------------------------------------------------


@dataclass(frozen=True)
class ConfigEdit:
    """A base session file, the files it was built from when the edit
    started (with their content hashes), and the overrides on top;
    `includes`, files it includes besides (after its own), as its
    `includes:` would name them -- a shared file about to be included: a
    path, or `{file, components}` for only some of its components."""

    base_file: str
    sources: tuple[ConfigSource, ...]
    overrides: tuple[Mapping, ...] = ()
    includes: tuple[str | Mapping, ...] = ()

    def with_overrides(self, overrides) -> ConfigEdit:
        return ConfigEdit(self.base_file, self.sources, tuple(overrides), self.includes)


def with_includes(text: bytes, includes: Sequence[str | Mapping]) -> bytes:
    """A session file's `text` also including `includes` (paths, or
    `{file, components}` items; after what it includes already; an item it
    has already is not written twice)."""
    from naavik.config_files import writing

    if not includes:
        return text
    writer, document = writing.round_trip(text.decode("utf-8"))
    own = document[SESSIONS_KEY][0] if SESSIONS_KEY in document else document
    written = own.get(INCLUDES_KEY)
    if isinstance(written, list):
        written.extend(name for name in includes if name not in written)
    else:
        own.insert(0, INCLUDES_KEY, list(includes))
    return writing.dumped(writer, document)


def start_edit(base_file: str | os.PathLike, *, reader: ConfigReader | None = None,
               overrides=()) -> ConfigEdit:
    """An edit of `base_file`, recording the files it is built from now."""
    loaded = load_session(base_file, reader=reader, allow_path_placeholders=True)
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
    written, and the problems (an empty tuple: the edit applies).
    `launch_problems`: what stops the session it makes from launching but
    not the edit (an included file that sets `session_config`)."""

    session: dict
    origins: dict[Path, Origin]
    texts: dict[Path, ScalarText]
    problems: tuple[Problem, ...] = field(default=())
    launch_problems: tuple[Problem, ...] = field(default=())
    #: The base's components that files it includes give (whatever the base
    #: file itself sets of them), each with those files. Such a component is
    #: changed in its shared file, or copied into the session: never on top
    #: of what the shared file gives it.
    shared: Mapping[str, tuple[str, ...]] = field(default_factory=dict)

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
    return _resolved(edit, load_session(edit.base_file, reader=reader, allow_path_placeholders=True), reader, owned)


def start_resolved_edit(base_file: str | os.PathLike, *, reader: ConfigReader | None = None,
                        owned=FRAMEWORK_OWNED) -> tuple[ConfigEdit, ResolvedEdit]:
    """An edit of `base_file` started now (`start_edit`) and what it makes
    (`resolve`), both from one load of the file and its includes."""
    reader = reader or LocalFiles()
    loaded = load_session(base_file, reader=reader, allow_path_placeholders=True)
    edit = ConfigEdit(os.fspath(base_file), tuple(loaded.sources), ())
    return edit, _resolved(edit, loaded, reader, owned)


def _resolved(edit: ConfigEdit, loaded, reader: ConfigReader, owned) -> ResolvedEdit:
    """`resolve`'s answer from `loaded`, the base as it is now."""
    problems: list[Problem] = list(_conflicts(edit.sources, loaded.sources))
    if edit.includes:       # read as if the base file included them already
        base_path = loaded.sources[0].path
        reader = PendingFiles(reader, {base_path: with_includes(reader.read(base_path) or b"", edit.includes)})
        try:
            loaded = load_session(edit.base_file, reader=reader, allow_path_placeholders=True)
        except ConfigFileError as error:
            problems.append(Problem(f"includes: {error}", ProblemKind.INVALID_VALUE, Location(path=("includes",))))
    base = loaded.session

    texts = {source.path: (reader.read(source.path) or b"").decode("utf-8") for source in loaded.sources}
    read = {path: read_yaml(text) for path, text in texts.items()}     # each file parsed once here
    files = _taken_parts(loaded.sources, read=read)
    depth = _depths(loaded.sources)
    texts_of = {path: _scalar_texts(text, read[path]) for path, text in texts.items()}
    included = [path for path in files if path != loaded.sources[0].path]
    shared = {component.instance: given for component in session_components(base)
              if (given := tuple(path for path in included if _has(files[path], component.path)))}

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
        if isinstance(value, UnreadableValue):
            problems.append(value.problem)
            continue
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
        check_no_interpolation(session, "the edited session", allow_path_placeholders=True)
    except ConfigFileError as error:
        problems.append(Problem(str(error), ProblemKind.INVALID_VALUE))
    launch_problems = tuple(
        Problem(shared_settings_problem(source, key), ProblemKind.INVALID_VALUE,
                Location(file=source.path, path=(key,)))
        for source in loaded.shared_settings for key in source.keys)
    return ResolvedEdit(session, origins, texts, tuple(problems), launch_problems, shared)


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
    return _part_of(read_yaml(data.decode("utf-8")))


def _part_of(read: Any) -> Any:
    """A file's own part of a session from its read (`read_yaml`): its
    entry in the earlier `sessions:` form, without its includes; `read`
    is left as it is."""
    loaded = read or {}
    if isinstance(loaded, dict) and isinstance(loaded.get(SESSIONS_KEY), list) and loaded[SESSIONS_KEY]:
        loaded = loaded[SESSIONS_KEY][0]
    if isinstance(loaded, dict):
        loaded = {key: value for key, value in loaded.items() if key != INCLUDES_KEY}
    return loaded


def _taken_parts(sources: Sequence[ConfigSource], raw: Mapping[str, bytes] | None = None, *,
                 read: Mapping[str, Any] | None = None) -> dict[str, Any]:
    """What the session takes from each file it is built from (by path; the
    file's own part, without its includes): all of it, or, through
    `includes` items taking only some components, those components' entries.
    What a file includes is taken only as far as the items above it take
    it; a file the session reaches twice gives what either reach takes.
    Each file from its bytes (`raw`), or its read already (`read`)."""
    taken: dict[str, frozenset[str] | None] = {}
    latest: dict[str, frozenset[str] | None] = {}     # the reach being read, by path
    for source in sources:          # in the order read: each file right after the one including it
        above = latest.get(source.included_by) if source.included_by is not None else None
        own = None if source.components is None else frozenset(source.components)
        reach = own if above is None else above if own is None else above & own
        latest[source.path] = reach
        if source.path in taken:
            before = taken[source.path]
            taken[source.path] = None if before is None or reach is None else before | reach
        else:
            taken[source.path] = reach
    parts = {}
    for path, components in taken.items():
        part = _part_of(read[path]) if read is not None else _session_part(raw[path])
        parts[path] = part if components is None else taken_entries(part, sorted(components))
    return parts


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
class UnreadableValue:
    """An override's value that does not read (`OverrideText.entry` keeping
    it): held in its place, so the edit's other overrides keep their
    indices and still apply; `resolve` reports its `problem`."""

    problem: Problem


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

    def entry(self, index: int, *, keep_unreadable: bool = False) -> dict:
        """The override as `ConfigEdit.overrides` holds it (the `index`th):
        a key of a component listed in a group (`GROUP.NAME.KEY`) as that
        component's, its removal (`GROUP.NAME`) as its whole entry's;
        UnreadableEdit, located where it goes, when its value does not read
        (with `keep_unreadable`, the value an `UnreadableValue` instead)."""
        entry = self._addressed()
        if self.remove:
            return {**entry, "remove": True}
        try:
            if self.scalar is not None:
                entry["value"] = scalar_value(self.scalar)
            else:
                entry["value"] = read_yaml(self.value_yaml)
        except (ValueError, yaml.YAMLError) as error:
            message = f"overrides[{index}]: {error}"
            problem = Problem(message, ProblemKind.INVALID_VALUE, self._location())
            if keep_unreadable:
                return {**entry, "value": UnreadableValue(problem)}
            raise UnreadableEdit(message, (problem,)) from None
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


def override_entries_keeping_unreadable(overrides) -> tuple[dict, ...]:
    """As `override_entries`, a value that does not read kept as an
    `UnreadableValue`: resolving the edit reports it and applies the rest
    (`resolve_or_refuse` refuses it, as any problem)."""
    return tuple(override.entry(index, keep_unreadable=True) for index, override in enumerate(overrides))


def overrides_from_text(edit: ConfigEdit, text: str, *,
                        reader: ConfigReader | None = None) -> list[OverrideText]:
    """The fewest overrides that make the session written as `text` from
    `edit`'s base as it is now (`edit`'s own overrides are not used): each
    at its path in the session (a component's entry where it is listed), a
    scalar as `text` writes it. PlanError when the base does not resolve,
    UnreadableEdit when `text` is no session."""
    base = resolve_or_refuse(edit.with_overrides(()), reader=reader, owned=()).session
    try:
        edited = read_yaml(text)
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
                      expected_sha256: str | None = None, root: str | os.PathLike | None = None,
                      history: "naavik.config_files.versions.History | None" = None) -> ConfigSource:
    """Write `edit` as a new session file at `target`: the base file with
    the edit's changes, its comments, order and untouched text kept, its
    `includes` kept (pointing at the same files from `target`'s folder).

    Refused (`PlanError`, every problem) when the edit does not apply, a
    file it started from has changed (a conflict), a change cannot be
    written into the file (removing what an include sets, changing a
    component an included file gives), or the written file would not load
    back as the edit's session. `target` must not exist,
    unless `expected_sha256` is its current content's hash (it was not
    changed since it was read). `history`: how the save is recorded in the
    version history of the repository at `root` (`versions.recording`;
    None: not recorded). Returns what was written."""
    from naavik.config_files import versions, writing

    if history is not None and root is None:
        raise ValueError("recording a save in the version history needs the repository's root")
    target_path = os.path.realpath(os.fspath(target))
    writing.check_target_file(target_path, expected_sha256)
    _refuse_changes_of_shared_components(edit)
    data = edited_file_text(edit, target_path)
    changed = [override.get("path") or override.get("component") for override in edit.overrides]
    summary = (f"edited {', '.join(map(str, changed[:6]))}" + (f" and {len(changed) - 6} more" if len(changed) > 6
                                                                 else "")) if changed else "saved"
    with versions.recording(root or os.path.dirname(target_path), versions.SESSION_CONFIGS, [target_path], history,
                            summary=summary):
        sha256 = writing.replace_file(target_path, data, expected_sha256)
    return ConfigSource(target_path, sha256, None)


def _refuse_changes_of_shared_components(edit: ConfigEdit) -> None:
    """`PlanError` when `edit` changes a component a file its base includes
    gives: one file cannot hold such a change (`session_edit` changes the
    shared file, or copies the component into the session)."""
    if not edit.overrides:
        return
    reader = LocalFiles()
    base = resolve_or_refuse(edit.with_overrides(()), reader=reader, owned=())
    problems = []
    for index, override in enumerate(edit.overrides):
        for name in changed_components(base.session, override, base.shared):
            problems.append(Problem(
                f"overrides[{index}]: {name} comes from {', '.join(base.shared[name])}, a shared file: change it there, "
                "or copy it into this session first (the session's canvas does both)",
                ProblemKind.INVALID_VALUE, Location(path=("overrides", Item(index)))))
    if problems:
        raise PlanError(problems)


def edited_file_text(edit: ConfigEdit, target: str, *, reader: ConfigReader | None = None) -> bytes:
    """The text of the file at `target` that is `edit`'s base file with the
    edit's changes: its comments, order and untouched text kept, its
    `includes` pointing at the same files from `target`'s folder. `edit`'s
    base may be any file a session is built from (a session file, or a
    fragment it includes). Refused (`PlanError`) as `save_session_file`
    says; nothing is written."""
    from naavik.config_files import writing

    reader = reader or LocalFiles()
    target_path = os.fspath(target)
    result = resolve(edit, reader=reader, owned=())
    if result.problems:
        raise PlanError(list(result.problems))
    base_path = reader.resolve(edit.base_file, None)
    text = with_includes(reader.read(base_path) or b"", edit.includes)
    loaded = load_session(base_path, reader=PendingFiles(reader, {base_path: text}), allow_path_placeholders=True)

    yaml_rt, document = writing.round_trip(text.decode("utf-8"))
    own = document
    if loaded.wrapped:
        own = document[SESSIONS_KEY][0]       # written in the current form
    problems: list[Problem] = []
    for override in overrides_between(loaded.session, result.session):
        try:
            _apply_to_file(own, loaded.session, result.session, override, base_path, reader)
        except ValueError as error:
            problems.append(Problem(str(error), ProblemKind.INVALID_VALUE))
    if problems:
        raise PlanError(problems)
    includes = own.get(INCLUDES_KEY)
    if isinstance(includes, list):
        for index, item in enumerate(includes):
            # An item taking some components names its file under `file`.
            holder, key = (item, INCLUDE_FILE_KEY) if isinstance(item, Mapping) else (includes, index)
            name = holder[key]
            included = reader.resolve(name, base_path)
            relative = os.path.relpath(included, os.path.dirname(target_path))
            if relative != name:
                holder[key] = relative

    data = writing.dumped(yaml_rt, own)
    _check_written(data, target_path, result.session, reader)
    return data


class PendingFiles:
    """A reader that reads `pending` (path -> the text about to be written
    there) in place of those files, and everything else through `reader`."""

    def __init__(self, reader: ConfigReader, pending: Mapping[str, bytes]):
        self._reader = reader
        self._pending = dict(pending)

    def read(self, path: str) -> bytes | None:
        return self._pending[path] if path in self._pending else self._reader.read(path)

    def resolve(self, path: str, relative_to: str | None) -> str:
        return self._reader.resolve(path, relative_to)


def _check_written(data: bytes, target_path: str, session: dict, reader: ConfigReader) -> None:
    """The file to write loads back as `session`, includes and all."""
    try:
        reloaded = load_session(target_path, reader=PendingFiles(reader, {target_path: data}),
                                allow_path_placeholders=True).session
    except ConfigFileError as error:
        raise PlanError([Problem(f"the file to write would not load: {error}")]) from None
    if reloaded != session:
        raise PlanError([Problem("the file to write would not load as the edited session "
                                 f"({differences(session, reloaded)}); nothing was written")])


#: How many differing values `differences` names before it counts the rest.
_NAMED_DIFFERENCES = 4


def differences(wanted: Mapping, made: Mapping) -> str:
    """Where the session `made` differs from the one `wanted`, in words."""
    found: list[str] = []

    def compare(path: Path, want: Any, have: Any) -> None:
        if want == have:
            return
        if isinstance(want, Mapping) and isinstance(have, Mapping):
            for key in dict.fromkeys([*want, *have]):
                if key not in have:
                    found.append(f"{_shown_path((*path, key))} would be missing")
                elif key not in want:
                    found.append(f"{_shown_path((*path, key))} would still be set")
                else:
                    compare((*path, key), want[key], have[key])
            return
        found.append(f"{_shown_path(path)} would be {have!r}, not {want!r}")

    compare((), wanted, made)
    named = "; ".join(found[:_NAMED_DIFFERENCES])
    return named + (f"; and {len(found) - _NAMED_DIFFERENCES} more" if len(found) > _NAMED_DIFFERENCES else "")


def changed_components(session: Mapping, override: Mapping, names: Iterable[str]) -> list[str]:
    """Those of `names` (components of `session`) whose entry `override`
    changes; none for one it takes out of the session whole."""
    removing = override.get("remove") is True
    if removing and "path" not in override:
        return []
    target, _ = addresses.parse_address(override, "")
    where = None if target is None else addresses.concrete_path(session, target)
    if where is None:
        return []
    entries = {name: framework.find_entry_path(session, name) for name in names}
    if removing and tuple(where) in {tuple(entry) for entry in entries.values() if entry}:
        return []
    return [name for name, entry in entries.items() if entry
            and all(one == other for one, other in zip(entry, where))]


def _apply_to_file(own, merged: dict, edited: dict, override: Mapping,
                   file: str, reader: ConfigReader) -> None:
    """Make `override` (an override from the merged base to the edited
    session) in the file's own content `own`: at the place it has in the
    merged session, so a grouped component's change lands in its group."""
    from naavik.config_files import writing

    if override.get("remove") is True and "path" not in override:
        component = override["component"]
        path = framework.find_entry_path(merged, component)
        includes = own.get(INCLUDES_KEY)
        replacements = narrowed_includes(includes, file, component, path, reader)
        if replacements:
            replace_includes(own, replacements)
        if _has(own, path) or not replacements:
            _remove_from_file(own, path)
        # Its group left empty stays in the edited session: keep it in the file too.
        group = tuple(path)[:-1]
        if group and not _has(own, group) and _has(edited, group) and _at(edited, group) == {}:
            writing.set_in(own, group, edited)
        return
    target, _ = addresses.parse_address(override, "")
    removing = override.get("remove") is True
    where = addresses.concrete_path(merged if removing else edited, target)
    if where is None:
        raise ValueError(f"{target.describe()}: cannot be placed in the file")
    if removing:
        _remove_from_file(own, where)
    else:
        writing.set_in(own, where, edited)


def narrowed_includes(includes: Any, file: str, component: str, path: Path,
                      reader: ConfigReader) -> list[tuple[Any, Any]]:
    """Replace each direct include that supplies this component, keeping its other entries."""
    replacements = []
    for item in (includes if isinstance(includes, list) else ()):
        selective = isinstance(item, Mapping)
        name = item[INCLUDE_FILE_KEY] if selective else item
        values = load_session(reader.resolve(name, file), reader=reader, allow_path_placeholders=True).session
        given = taken_entries(values, item[INCLUDE_COMPONENTS_KEY]) if selective else values
        if not _has(given, path):
            continue
        others = [name for name in framework.component_names(given) if name != component]
        if not selective:
            retained = taken_entries(given, others)
            extra = [leaf for leaf in _leaves(given) if leaf[:len(path)] != tuple(path) and not _has(retained, leaf)]
            if extra:
                if settings := framework.session_only_keys(given):
                    raise ValueError(f"{component} cannot leave a shared file that sets {', '.join(settings)}: session "
                                     f"settings belong to each session. Move them into the sessions that include it "
                                     f"({name}), then take {component} out")
                keys = sorted({str(leaf[0]) for leaf in extra if leaf})
                raise ValueError(f"{name} gives {', '.join(keys)} besides components, which an include "
                                 f"taking some of its components cannot keep; take them out of {name} first")
        replacements.append((item, {INCLUDE_FILE_KEY: name, INCLUDE_COMPONENTS_KEY: others} if others else None))
    return replacements


def replace_includes(own, replacements: Sequence[tuple[Any, Any]]) -> None:
    """Replace include entries in place, retaining the other entries and their order."""
    includes = own.get(INCLUDES_KEY)
    if not replacements or not isinstance(includes, list):
        return
    for item, replacement in replacements:
        if item in includes:
            index = includes.index(item)
            if replacement is None:
                del includes[index]
            else:
                includes[index] = replacement
    if not includes:
        del own[INCLUDES_KEY]


def _remove_from_file(own, path: Path) -> None:
    from naavik.config_files import writing

    try:
        writing.remove_in(own, path)
    except LookupError:
        raise ValueError(f"{_shown_path(path)} is set by an included file; a session file "
                         "cannot remove what it includes (drop the include, or edit that file)") from None


def _shown_path(path: Path) -> str:
    text = ""
    for key in path:
        text += f"[{key}]" if isinstance(key, int) else (f".{key}" if text else str(key))
    return text


