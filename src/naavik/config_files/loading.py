"""Loading a session file, and the files it includes.

A session file is one session: its top level is the session's entry
(`session_config`, components, `includes`, ...). `includes` lists files
holding fragments of a session (a model, an optimizer recipe, data
settings). They are merged in order, then the file itself on top; a
fragment may include others. Paths are relative to the file that names them.

```yaml
includes: [common/vit_s16.yaml, common/dino_optimizer.yaml]
session_config: {...}
optimizer: {optimizer: {kwargs: {lr: 0.0005}}}
```

An item may take only some components of a file: `{file: PATH,
components: [NAME, ...]}`. The file is read as any included file (its own
includes merged), then only the named components' entries are kept, at
the keys they have there (top level, or in their group); nothing else of
the file is. Each name must be a component the file lists.

The earlier form, `sessions: [entry]` with exactly one entry, is still read
as that entry; `LoadedSession.wrapped` says so, for the caller to warn. A
`sessions` list with several entries is an error: a file is one session.

Merging is strict, so a setting cannot change without anyone seeing it:
mappings merge key by key, every other value (lists included) is replaced
whole; two fragments setting one value differently is an error naming both
files -- only the file that includes them may override. OmegaConf
interpolation (`${...}`) is refused: values are never resolved, so it would
reach a component as a literal string (`interpolation` has the rules, and
the one exception, path placeholders, which a caller asks for).

The result has no `includes` left: a run records one complete config.
`ConfigSource`s say which files each session was built from.
"""

from __future__ import annotations

import hashlib
import os
import posixpath
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Protocol

import yaml
from omegaconf import OmegaConf
from omegaconf.errors import OmegaConfBaseException

from naavik.config_files.errors import ConfigFileError
from naavik.config_files.interpolation import check_no_interpolation, dataset_references, path_placeholders

INCLUDES_KEY = "includes"
#: The keys of an `includes` item taking only some components of a file.
INCLUDE_FILE_KEY = "file"
INCLUDE_COMPONENTS_KEY = "components"
#: The session settings: each session's own, never given by a shared file.
SESSION_CONFIG_KEY = "session_config"
#: The earlier form's top-level key: `sessions: [entry]`.
SESSIONS_KEY = "sessions"
#: Written next to a run's `config.yaml`: the files its config came from.
SOURCES_FILE = "config_sources.yaml"


class SessionsListWarning(FutureWarning):
    """A config file in the earlier `sessions: [entry]` form was read.

    Its own class so that a program writing that form on purpose (the
    launcher's experiment configs, read by whichever framework version a
    mission runs) can ignore exactly this warning."""


@dataclass(frozen=True)
class ConfigSource:
    """A file a session's config was built from."""

    path: str
    sha256: str
    #: The file that included it; None for the file that was loaded.
    included_by: str | None
    #: The components taken from it (an `includes` item with `components`);
    #: None when the whole file is taken.
    components: tuple[str, ...] | None = None

    def as_json(self) -> dict[str, Any]:
        written = {"path": self.path, "sha256": self.sha256, "included_by": self.included_by}
        if self.components is not None:
            written["components"] = list(self.components)
        return written


@dataclass(frozen=True)
class SharedSettings(ConfigSource):
    """An included file giving a session what is each session's own."""

    #: Those top-level keys (`framework.session_only_keys`), as the file has them.
    keys: tuple[str, ...] = ()


@dataclass
class LoadedSession:
    """A session file, includes merged.

    `sources` lists the files the session was built from: the file loaded,
    then each included file in the order it was read. `wrapped` is true for
    the earlier form (`sessions: [entry]`); `rest` holds that form's other
    top-level keys (such as a block of YAML anchors), which no session reads.
    """

    session: dict[str, Any]
    sources: list[ConfigSource]
    wrapped: bool = False
    rest: dict[str, Any] = field(default_factory=dict)
    #: The included files that give the session more than components
    #: (`shared_settings_problem` says why that stops a launch).
    shared_settings: list[SharedSettings] = field(default_factory=list)

    def unwrap_advice(self, path: str) -> str:
        """What to tell the user about an earlier-form file."""
        advice = (
            f"{path}: a config file is now one session; 'sessions: [...]' is an "
            "earlier form. Move the entry's keys to the top of the file"
        )
        if self.rest:
            names = ", ".join(sorted(str(key) for key in self.rest))
            advice += (f" and drop its other top-level keys ({names}): no session "
                       "reads them, and at the top of a session file they would be "
                       "unknown keys of the session")
        return advice


@dataclass
class LoadedConfig:
    """A configuration file in the earlier shape `{"sessions": [entry]}`,
    includes merged (`load_config`).

    `sources[i]` lists the files session `i` was built from: the file
    loaded, then each included file in the order it was read.
    """

    config: dict[str, Any]
    sources: list[list[ConfigSource]]


class ConfigReader(Protocol):
    def read(self, path: str) -> bytes | None:
        """The file's bytes, or None when there is no such file."""

    def resolve(self, path: str, relative_to: str | None) -> str:
        """`path` as named in the file `relative_to` (None: the file loaded),
        as the key the file is read and reported by."""


class LocalFiles:
    """Files on this machine; an included path may be absolute."""

    def read(self, path: str) -> bytes | None:
        try:
            with open(path, "rb") as handle:
                return handle.read()
        except FileNotFoundError:
            return None
        except OSError as error:
            raise ConfigFileError(f"{path}: cannot be read ({error})") from None

    def resolve(self, path: str, relative_to: str | None) -> str:
        if relative_to is not None and not os.path.isabs(path):
            path = os.path.join(os.path.dirname(relative_to), path)
        return os.path.realpath(path)


class RepositoryFiles:
    """Files of a repository at one commit, by repository-relative path; an
    included path may not leave the repository, so the commit is the whole
    source of the config."""

    def __init__(self, read) -> None:
        self._read = read

    def read(self, path: str) -> bytes | None:
        return self._read(path)

    def resolve(self, path: str, relative_to: str | None) -> str:
        if posixpath.isabs(path) or "\\" in path:
            raise ConfigFileError(
                f"include {path!r}: a batch's config can only include files of "
                "the repository, by a relative path with / separators"
            )
        base = posixpath.dirname(relative_to) if relative_to is not None else ""
        resolved = posixpath.normpath(posixpath.join(base, path))
        if resolved == ".." or resolved.startswith("../"):
            raise ConfigFileError(
                f"include {path!r} (in {relative_to}) leaves the repository; a "
                "batch's config can only include files of the repository"
            )
        return resolved


def read_yaml(text: str | bytes) -> Any:
    """The value the YAML `text` reads as in a session file: read by
    OmegaConf, as `load_session` reads (`3e-4` is a float, unlike
    `yaml.safe_load`; a date stays a string; a key written twice is
    refused). Any top: a mapping, a list, one scalar (its quoting kept:
    `'3e-4'` is a string), or None for an empty text. Raises
    `yaml.YAMLError` for text that is not one YAML document."""
    if isinstance(text, bytes):
        text = text.decode("utf-8")
    root = yaml.compose(text, Loader=yaml.BaseLoader)    # untyped: only its shape is used
    if root is None:
        return None
    if isinstance(root, yaml.ScalarNode):
        # OmegaConf reads only a mapping or a list: the scalar, as written,
        # under one key (BaseDumper adds no tags, so its style is kept).
        holder = yaml.MappingNode("tag:yaml.org,2002:map",
                                  [(yaml.ScalarNode("tag:yaml.org,2002:str", "value"), root)])
        return read_yaml(yaml.serialize(holder, Dumper=yaml.BaseDumper))["value"]
    try:
        return OmegaConf.to_container(OmegaConf.create(text), resolve=False)
    except OmegaConfBaseException as error:     # YAML OmegaConf refuses (a `null` key, a set)
        raise yaml.YAMLError(f"not readable as a config: {error}") from None


def load_session(path: str | os.PathLike, *, reader: ConfigReader | None = None,
                 allow_path_placeholders: bool = False) -> LoadedSession:
    """The session file at `path`, its includes merged. Raises
    `ConfigFileError` naming the file (and the chain of includes) for
    anything that cannot be used, including a `sessions` list that is not
    exactly one mapping.

    Escaped `\\${` stay escaped, so the result can be written out and loaded
    again; `unescape` it last, where the values are used.

    A path placeholder (`${path:NAME}`) is refused with `UnfilledPathError`.
    `allow_path_placeholders` keeps named paths and dataset references for
    the launcher and for readers or editors that preserve them. A caller
    that uses the resulting values must check them (`check_no_interpolation`).
    """
    reader = reader or LocalFiles()
    top = reader.resolve(os.fspath(path), None)
    config, digest = _read_mapping(reader, top, (), what="configuration",
                                    allow_path_placeholders=allow_path_placeholders)
    sources = [ConfigSource(top, digest, None)]
    shared_settings: list[SharedSettings] = []
    if SESSIONS_KEY not in config:
        session = _expand(reader, config, top, (top,), sources, shared_settings, "", allow_path_placeholders)
        return LoadedSession(session=session, sources=sources, shared_settings=shared_settings)
    entries = config[SESSIONS_KEY]
    if not isinstance(entries, list) or not entries:
        raise ConfigFileError(
            f"{top}: 'sessions' must be a list with one session; a config file is "
            "now the session itself (its keys at the top of the file)"
        )
    if len(entries) > 1:
        raise ConfigFileError(
            f"{top}: {len(entries)} sessions in one file; a config file is now one "
            "session. Split it into one file per session, each with that entry's "
            "keys at the top of the file"
        )
    if not isinstance(entries[0], Mapping):
        raise ConfigFileError(f"{top}: sessions[0] must be a mapping")
    if INCLUDES_KEY in config:
        raise ConfigFileError(
            f"{top}: {INCLUDES_KEY!r} belongs in a session entry "
            f"(sessions[0].{INCLUDES_KEY}) in the 'sessions: [...]' form, not at the "
            "top of the file; or move the entry's keys to the top of the file"
        )
    session = _expand(reader, dict(entries[0]), top, (top,), sources, shared_settings, "sessions[0]",
                      allow_path_placeholders)
    rest = {key: value for key, value in config.items() if key != SESSIONS_KEY}
    return LoadedSession(session=session, sources=sources, wrapped=True, rest=rest,
                         shared_settings=shared_settings)


def shared_settings_problem(source: ConfigSource, key: str = SESSION_CONFIG_KEY) -> str:
    """Why `source` (in `LoadedSession.shared_settings`) setting `key` (one
    of its `keys`) stops a launch."""
    return (f"{source.path} sets {key}, and {source.included_by} includes it; a shared file holds only "
            f"components, and session settings ({key}) belong to each session. Move them into the sessions "
            f"that include it")


def load_config(path: str | os.PathLike, *, reader: ConfigReader | None = None) -> LoadedConfig:
    """The session file at `path` in the earlier shape `{"sessions":
    [session]}` (with `load_session`'s rules; an earlier-form file keeps its
    other top-level keys); kept for callers written against that shape. New
    code uses `load_session`."""
    loaded = load_session(path, reader=reader)
    return LoadedConfig(config={**loaded.rest, SESSIONS_KEY: [loaded.session]},
                        sources=[loaded.sources])


def sources_document(sources: Sequence[ConfigSource]) -> dict[str, Any]:
    """What `config_sources.yaml` holds."""
    return {"sources": [source.as_json() for source in sources]}


def write_config_sources(session_dir: str, sources: Sequence[ConfigSource]) -> str:
    """Write `config_sources.yaml` into a run directory; its path."""
    os.makedirs(session_dir, exist_ok=True)
    path = os.path.join(session_dir, SOURCES_FILE)
    with open(path, "w", encoding="utf-8") as handle:
        yaml.safe_dump(sources_document(sources), handle, sort_keys=False)
    return path


# -- reading and merging -------------------------------------------------------------


def _read_mapping(reader, path, chain, *, what, allow_path_placeholders) -> tuple[dict, str]:
    raw = reader.read(path)
    if raw is None:
        raise ConfigFileError(_with_chain(f"{path}: no such file", chain))
    try:
        loaded = OmegaConf.to_container(OmegaConf.create(raw.decode("utf-8")))
    except Exception as error:  # OmegaConf and YAML raise several types
        raise ConfigFileError(_with_chain(f"{path}: not readable YAML ({error})", chain)) from None
    if loaded is None:
        loaded = {}
    if not isinstance(loaded, dict):
        raise ConfigFileError(_with_chain(
            f"{path}: a {what} file must be a mapping, not a {type(loaded).__name__}", chain,
        ))
    check_no_interpolation(loaded, _with_chain(path, chain),
                           allow_path_placeholders=allow_path_placeholders)
    return loaded, hashlib.sha256(raw).hexdigest()


def _expand(reader, entry, file, chain, sources, shared_settings, where, allow_path_placeholders) -> dict:
    """`entry` with its includes merged under it; each included file giving
    it more than components added to `shared_settings`."""
    from naavik.launcher.framework import session_only_keys

    includes = entry.pop(INCLUDES_KEY, None)
    if includes is None:
        return entry
    key = f"{where}.{INCLUDES_KEY}" if where else INCLUDES_KEY
    items = _include_items(includes, file, key, chain)
    if path_placeholders(includes) or dataset_references(includes):
        raise ConfigFileError(_with_chain(
            f"{file}: {key} cannot have path placeholders or dataset references: the files are read "
            f"before any is filled; got {includes!r}", chain[:-1],
        ))
    layers: list[tuple[str, dict]] = []
    for name, components in items:
        path = reader.resolve(name, file)
        if path in chain:
            cycle = " -> ".join((*chain[chain.index(path):], path))
            raise ConfigFileError(f"includes form a cycle: {cycle}")
        fragment, digest = _read_mapping(reader, path, chain, what="fragment",
                                         allow_path_placeholders=allow_path_placeholders)
        if SESSIONS_KEY in fragment:
            raise ConfigFileError(_with_chain(
                f"{path}: an included file is a fragment of a session and "
                "cannot have 'sessions'", chain,
            ))
        source = ConfigSource(path, digest, file, components)
        sources.append(source)
        before = len(shared_settings)
        if keys := session_only_keys(fragment):
            shared_settings.append(SharedSettings(path, digest, file, components, tuple(keys)))
        expanded = _expand(reader, fragment, path, (*chain, path), sources, shared_settings, "(fragment)",
                           allow_path_placeholders)
        if components is not None:     # taking only components: none of its settings
            expanded = _taken(expanded, components, name, file, chain)
            del shared_settings[before:]
        layers.append((path, expanded))
    merged = _merge_fragments(layers, file)
    return _overlay(merged, entry)


def _include_items(includes: Any, file: str, key: str, chain: tuple) -> list[tuple[str, tuple[str, ...] | None]]:
    """Each item of `includes` (written at `key` in `file`): the path it
    names, and the components it takes (None: the whole file)."""
    def refused(message: str) -> ConfigFileError:
        return ConfigFileError(_with_chain(f"{file}: {message}", chain[:-1]))

    if not isinstance(includes, list) or not all(
            (isinstance(item, str) and item) or isinstance(item, Mapping) for item in includes):
        raise refused(f"{key} must be a list of file paths (or of {{{INCLUDE_FILE_KEY}: PATH, "
                      f"{INCLUDE_COMPONENTS_KEY}: [NAME, ...]}} items); got {includes!r}")
    form = f"{{{INCLUDE_FILE_KEY}: PATH, {INCLUDE_COMPONENTS_KEY}: [NAME, ...]}}"
    items: list[tuple[str, tuple[str, ...] | None]] = []
    for index, item in enumerate(includes):
        if isinstance(item, str):
            items.append((item, None))
            continue
        at = f"{key}[{index}]"
        unknown = [str(name) for name in item if name not in (INCLUDE_FILE_KEY, INCLUDE_COMPONENTS_KEY)]
        if unknown:
            raise refused(f"{at} has keys it does not know ({', '.join(unknown)}); an item taking "
                          f"some components of a file is {form}")
        if INCLUDE_COMPONENTS_KEY not in item:
            raise refused(f"{at} names no {INCLUDE_COMPONENTS_KEY}; a whole file is included by its "
                          f"path alone, some of its components by {form}")
        name, components = item.get(INCLUDE_FILE_KEY), item[INCLUDE_COMPONENTS_KEY]
        if not isinstance(name, str) or not name:
            raise refused(f"{at}.{INCLUDE_FILE_KEY} must be a file path; got {name!r}")
        if (not isinstance(components, list) or not components
                or not all(isinstance(component, str) and component for component in components)):
            raise refused(f"{at}.{INCLUDE_COMPONENTS_KEY} must be a list of one or more component "
                          f"names; got {components!r}")
        repeated = sorted({component for component in components if components.count(component) > 1})
        if repeated:
            raise refused(f"{at}.{INCLUDE_COMPONENTS_KEY} names {', '.join(repeated)} more than once")
        items.append((name, tuple(components)))
    return items


def _taken(fragment: dict, components: tuple[str, ...], name: str, file: str, chain: tuple) -> dict:
    """The entries of `components` in `fragment` (the file `name`, as `file`
    includes it, its own includes merged), each at the keys it has there."""
    from naavik.launcher.framework import component_names

    listed = component_names(fragment)
    for component in components:
        if component not in listed:
            raise ConfigFileError(_with_chain(
                f"{file}: includes takes the component {component!r} from {name}, which lists no "
                f"such component (it lists: {', '.join(listed) or 'none'})", chain[:-1],
            ))
    return taken_entries(fragment, components)


def taken_entries(config: Any, components: Iterable[str]) -> dict:
    """The entries of `components` in `config`, each at the keys it has
    there (`(name,)` or `(group, name)`); a name `config` does not list is
    left out, as is everything that is not one of their entries."""
    from naavik.launcher.framework import component_names, find_entry_path

    if not isinstance(config, Mapping):
        return {}
    listed = set(component_names(config))
    taken: dict = {}
    for component in components:
        if component not in listed:
            continue
        keys = find_entry_path(config, component)
        value: Any = config
        holder = taken
        for index, entry_key in enumerate(keys):
            value = value[entry_key]
            if index < len(keys) - 1:
                holder = holder.setdefault(entry_key, {})
        holder[keys[-1]] = value
    return taken


def _merge_fragments(layers: list[tuple[str, dict]], file: str) -> dict:
    """Fragments merged in order; one fragment changing a value another set
    is an error, so their order never decides a setting."""
    merged: dict = {}
    origin: dict[tuple, str] = {}
    for path, layer in layers:
        for leaf, value in _leaves(layer, ()):
            for depth in range(1, len(leaf) + 1):
                prefix = leaf[:depth]
                if prefix not in origin:
                    continue
                if depth < len(leaf):
                    earlier = _get(merged, prefix)
                    if earlier is None or isinstance(earlier, dict):
                        continue  # a null entry, the same as an empty one
                    clash = f"{_dotted(prefix)} is a value in {origin[prefix]} and a mapping in {path}"
                else:
                    earlier = _get(merged, prefix)
                    if earlier == value and type(earlier) is type(value):
                        break
                    if _merges(earlier, value):
                        break
                    clash = (
                        f"{_dotted(prefix)} is {earlier!r} in {origin[prefix]} and "
                        f"{value!r} in {path}"
                    )
                raise ConfigFileError(
                    f"{file}: two included files set the same value: {clash}. "
                    "Set it in one of them, or override it in the including file"
                )
            mapping_prefix = _mapping_leaf_under(origin, leaf)
            if mapping_prefix is not None and not _merges({}, value):
                raise ConfigFileError(
                    f"{file}: two included files set the same value: "
                    f"{_dotted(leaf)} is a mapping in {origin[mapping_prefix]} and "
                    f"{value!r} in {path}. Set it in one of them, or override it "
                    "in the including file"
                )
            origin[leaf] = path
        merged = _overlay(merged, layer)
    return merged


def _merges(earlier: Any, value: Any) -> bool:
    """Whether two fragments' values at one path merge rather than clash:
    both a mapping or null, a null entry being the same as an empty one."""
    return (
        (earlier is None or isinstance(earlier, dict))
        and (value is None or isinstance(value, dict))
    )


def _mapping_leaf_under(origin, leaf):
    """An earlier leaf strictly below `leaf` (so `leaf` was a mapping)."""
    for known in origin:
        if len(known) > len(leaf) and known[:len(leaf)] == leaf:
            return known
    return None


def _overlay(base: Any, top: Any) -> Any:
    """`top` merged onto `base`: mappings key by key, anything else
    replaced; a null merged with a mapping is that mapping."""
    if isinstance(base, dict) and isinstance(top, dict):
        result = dict(base)
        for key, value in top.items():
            result[key] = _overlay(base[key], value) if key in base else value
        return result
    if top is None and isinstance(base, dict):
        return base
    return top


def _leaves(value: Any, path: tuple):
    """(path, value) of every value that is not a mapping, and of every
    empty mapping below the top: `model: {}` sets `model` as much as
    `model: 3` does, so a fragment giving it either is recorded."""
    if isinstance(value, dict) and (value or not path):
        for key, item in value.items():
            yield from _leaves(item, (*path, key))
    else:
        yield path, value


def _get(config: dict, path: tuple) -> Any:
    value: Any = config
    for key in path:
        value = value.get(key) if isinstance(value, dict) else None
    return value


def _dotted(path: tuple) -> str:
    return ".".join(str(part) for part in path)


def _with_chain(message: str, chain: tuple) -> str:
    if len(chain) <= 1:
        return message
    return f"{message} (included via {' -> '.join(chain)})"
