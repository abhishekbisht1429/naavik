"""The repository's config files as one graph.

Every `.yaml` / `.yml` file of the working tree (tracked, or untracked and
not ignored) is a node, and so is every file one of them names (read even
when it is ignored; a `missing` node when it is not there). The edges are
the paths files name: a file `includes` fragments, a mission `runs`
sessions and `uses_project` a project file, a mission or project file
`installs` a requirements file. Each edge says where in its source the
path is written.

What a file is (its kind) is decided once, here, in this order:

1. its own content: `session_config` at its top (or in the earlier form's
   `sessions[0]`) makes a session; a kind given to `read_config_file_graph`
   (the launcher's mission and project files) recognizes its own;
2. else what names it: a file another includes is a fragment, a file named
   as a project file is one, a file installed is a requirements file;
3. else a file that names includes and nothing includes is a session (it
   is the top of a chain; one whose merge has no `session_config` is
   `other`);
4. else `other`: nothing recognizes it and nothing names it.

Problems are data, never raised: a file two kinds claim, includes forming
a cycle, a path that leaves the repository, a named file that is not
there, a mission running a file that is not a session.

Sessions and fragments are this package's own kinds; the others (the
launcher's mission and project files, campaign files) are passed in
explicitly (`naavik.launcher.config.config_file_kinds.REPOSITORY_KINDS`),
so this module never imports the launcher's schema.

The graph's questions are asked of it as a `naavik.graphs.Graph`
(`ConfigFileGraph.as_graph`): one implementation of each.
"""

from __future__ import annotations

import os
import threading
import time
from collections import deque
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, replace
from functools import cached_property
from datetime import datetime, timezone
from typing import Any, Protocol

import yaml

from naavik.config_files.loading import (
    INCLUDE_COMPONENTS_KEY,
    INCLUDE_FILE_KEY,
    INCLUDES_KEY,
    SESSION_CONFIG_KEY,
    SESSIONS_KEY,
    ConfigFileError,
    ConfigReader,
    LocalFiles,
    RepositoryFiles,
    load_session,
    read_yaml,
)
from naavik.file_stamps import changed, stamp
from naavik.graphs import Direction, Edge, Graph, Node, Schema, cycles, reachable
from naavik.graphs import Relation as GraphRelation
from naavik.launcher.errors import Item, Location, Problem, ProblemKind

# -- the kinds of file ----------------------------------------------------------------------

SESSION = "session"
FRAGMENT = "fragment"
MISSION = "mission"
PROJECT = "project"
REQUIREMENTS = "requirements"
#: A YAML file nothing recognizes and nothing names.
OTHER = "other"
#: A file named by another, not there.
MISSING = "missing"
#: Every kind this package and the launcher give a file (a `ConfigFileKind`
#: given to `read_config_file_graph` may give others).
FILE_KINDS = (SESSION, FRAGMENT, MISSION, PROJECT, REQUIREMENTS, OTHER, MISSING)

CONFIG_SUFFIXES = (".yaml", ".yml")


@dataclass(frozen=True)
class Relation:
    """How a file names another."""

    name: str
    #: The kind a target gets when its own content says none (None: it gets
    #: none from this relation).
    implies: str | None
    #: The kind the target must be (None: any); anything else is a problem.
    expects: str | None
    #: Whether the path is relative to the file naming it (else to the
    #: repository's root).
    relative_to_source: bool


INCLUDES = Relation("includes", implies=FRAGMENT, expects=None, relative_to_source=True)
RUNS = Relation("runs", implies=None, expects=SESSION, relative_to_source=False)
USES_PROJECT = Relation("uses_project", implies=PROJECT, expects=PROJECT, relative_to_source=False)
INSTALLS = Relation("installs", implies=REQUIREMENTS, expects=None, relative_to_source=False)
#: Every relation, in the order a target named by several takes its kind.
RELATIONS = (INCLUDES, USES_PROJECT, INSTALLS, RUNS)


@dataclass(frozen=True)
class NamedFile:
    """A path a file names, as written, and where it is written (keys and
    list positions from the file's top; None when the file uses earlier
    names, so the place is not where it is written)."""

    relation: Relation
    name: str
    at: tuple[str | int, ...] | None
    #: The components an `includes` item takes from the file (None: the whole file).
    components: tuple[str, ...] | None = None


class ConfigFileKind(Protocol):
    """A kind of config file besides sessions and fragments."""

    #: The kind its files get (`MISSION`, `PROJECT`).
    name: str

    def recognizes(self, path: str, top: Any) -> bool:
        """Whether the file at `path` (relative to the repository's root),
        whose YAML reads as `top`, is one of this kind's."""

    def references(self, path: str, top: Any) -> list[NamedFile]:
        """The paths a file of this kind names."""

    def declared_name(self, path: str, top: Any) -> str | None:
        """The name a file of this kind gives itself (a mission's `name`);
        None: the kind gives none, or the file does not."""


# -- the graph ------------------------------------------------------------------------------


@dataclass(frozen=True)
class ConfigFile:
    """One node: `path` relative to the repository's root, its `kind`, why it
    cannot be used (`problem`; None when it can), and a session's
    `session_type` (None for the other kinds, and a session that does not
    load), a mission's `runs_session_types` (the session types of the
    session files it runs, sorted: several for a mission mixing them; None
    for the other kinds, and a mission running none or one that does not
    load as a session), when it was last changed on disk (`modified`:
    ISO 8601, UTC; None for a missing file, or one not on disk), and the
    name the file gives itself (`declared_name`: a mission's `name`; None for
    the other kinds, and a file that gives none)."""

    path: str
    kind: str
    problem: str | None = None
    session_type: str | None = None
    modified: str | None = None
    runs_session_types: tuple[str, ...] | None = None
    declared_name: str | None = None


@dataclass(frozen=True)
class Reference:
    """One edge: `source` names `target` (both relative to the root) by
    `relation`, written at `at` in `source`; an `includes` item taking only
    some components of `target` says which (`components`; None: all of it)."""

    source: str
    target: str
    relation: Relation
    at: tuple[str | int, ...] | None
    components: tuple[str, ...] | None = None


@dataclass(frozen=True)
class ConfigFileGraph:
    """The repository's config files (sorted by path), the references
    between them, and the problems found reading them."""

    files: tuple[ConfigFile, ...]
    references: tuple[Reference, ...]
    problems: tuple[Problem, ...]

    def as_graph(self) -> Graph:
        """The files and references as a `naavik.graphs.Graph`: a node per
        file (its path, its kind, the `ConfigFile`), an edge per reference
        (its relation's name, the `Reference`), in this graph's order. Each
        relation joins files of any kind: a mission running a fragment is
        an edge, and one of this graph's `problems`."""
        return self._graph

    @cached_property
    def _graph(self) -> Graph:
        kinds = dict.fromkeys((*FILE_KINDS, *(item.kind for item in self.files)))
        relations = dict.fromkeys((*(relation.name for relation in RELATIONS),
                                   *(reference.relation.name for reference in self.references)))
        sources = tuple(kind for kind in kinds if kind != MISSING)
        schema = Schema(tuple(kinds), tuple(GraphRelation(name, sources, tuple(kinds)) for name in relations))
        return Graph(schema, tuple(Node(item.path, item.kind, item) for item in self.files),
                     tuple(Edge(reference.source, reference.target, reference.relation.name, reference)
                           for reference in self.references))

    def file(self, path: str) -> ConfigFile | None:
        return self._graph.node(path).data if path in self._graph else None

    def of_kind(self, kind: str) -> list[ConfigFile]:
        if kind not in self._graph.schema.node_kinds:
            return []
        return [node.data for node in self._graph.of_kind(kind)]

    def uses(self, path: str) -> list[Reference]:
        """The references `path` makes, in the order it writes them."""
        return [edge.data for edge in self._graph.out_edges(path)] if path in self._graph else []

    def used_by(self, path: str) -> list[Reference]:
        """The references made to `path`."""
        return [edge.data for edge in self._graph.in_edges(path)] if path in self._graph else []

    def affected_by(self, path: str, *, component: str | None = None) -> list[ConfigFile]:
        """Every file a change of `path` changes: those naming it, those
        naming them, and so on (sorted by path; `path` itself left out).
        `component`: a change of that component's entry only, which an
        `includes` item taking other components of a file does not pass on
        (None: any change, passed on by every reference)."""
        if path not in self._graph:
            return []

        def passes_on(edge: Edge) -> bool:
            taken = edge.data.components
            return component is None or taken is None or component in taken

        found = set(reachable(self._graph, path, direction=Direction.IN, follow=passes_on))
        return [item for item in self.files if item.path in found]


def read_config_file_graph(root: str | os.PathLike, kinds: Iterable[ConfigFileKind], *,
                           reader: ConfigReader | None = None) -> ConfigFileGraph:
    """The graph of the config files of the repository at `root`. `kinds`:
    the kinds besides sessions and fragments (the launcher's
    `REPOSITORY_KINDS`; none: missions and project files read as `other`).
    Files are read through `reader` (default: this machine's)."""
    top, listed = _working_config_files(root)
    return _Reading(top, tuple(kinds), reader or LocalFiles()).graph(listed)


class ConfigFileGraphCache:
    """The config file graph of the repository at `root`
    (`read_config_file_graph(root, kinds, reader=reader)`), kept between
    asks: `graph()` reads it again only when it may differ, when the
    working tree's config files are not those listed last, or a file of the
    graph (a named one too, and one named but missing) is no longer as it
    was (`file_stamps`). A graph with a file changed while it was read, or
    just before (a file system's coarse times may not tell a later change
    apart), is not kept. Callers asking at once share one read."""

    #: How recently changed a file of a graph may be for the graph to be kept (ns).
    SETTLED_NS = 2_000_000_000

    def __init__(self, root: str | os.PathLike, kinds: Iterable[ConfigFileKind], *,
                 reader: ConfigReader | None = None) -> None:
        self._root = root
        self._kinds = tuple(kinds)
        self._reader = reader or LocalFiles()
        self._lock = threading.Lock()
        self._kept: tuple[tuple[str, ...], dict[str, list[int] | None], ConfigFileGraph] | None = None

    def graph(self) -> ConfigFileGraph:
        with self._lock:
            top, listed = _working_config_files(self._root)
            if self._kept is not None:
                kept_listed, stamps, graph = self._kept
                if kept_listed == listed and not changed(stamps):
                    return graph
            started = time.time_ns()
            graph = _Reading(top, self._kinds, self._reader).graph(listed)
            stamps = {path: stamp(path) for path in (os.path.join(top, item.path) for item in graph.files)}
            settled = all(given is None or given[0] < started - self.SETTLED_NS for given in stamps.values())
            self._kept = (listed, stamps, graph) if settled else None
            return graph


def _working_config_files(root: str | os.PathLike) -> tuple[str, tuple[str, ...]]:
    """The repository's top folder, and its working tree's config files
    (tracked, or untracked and not ignored), from that folder."""
    from naavik.launcher.ports.repository import GitRepository

    repository = GitRepository(root)
    return str(repository.root), tuple(repository.working_files(*(f"*{suffix}" for suffix in CONFIG_SUFFIXES)))


# -- reading --------------------------------------------------------------------------------

_UNREAD = object()
#: Resolves a named path inside the repository (`RepositoryFiles`' rules:
#: relative, `/` separators, never leaving the root).
_INSIDE = RepositoryFiles(read=None)


@dataclass
class _Node:
    path: str
    exists: bool = True
    top: Any = _UNREAD
    unreadable: str | None = None
    claimed_by: str | None = None
    includes_at: tuple[str | int, ...] | None = None


class _Reading:
    def __init__(self, root: str, kinds: tuple[ConfigFileKind, ...], reader: ConfigReader) -> None:
        self.root = root
        self.kinds = kinds
        self.reader = reader
        self.nodes: dict[str, _Node] = {}
        self.references: list[Reference] = []
        self.problems: list[Problem] = []

    def graph(self, working_files: Iterable[str]) -> ConfigFileGraph:
        waiting = deque(working_files)
        while waiting:
            path = waiting.popleft()
            if path in self.nodes:
                continue
            node = self._read(path)
            self.nodes[path] = node
            for reference in self._references_of(node):
                self.references.append(reference)
                if reference.target not in self.nodes:
                    waiting.append(reference.target)
        files = tuple(replace(self._classified(self.nodes[path]), modified=self._modified(path))
                      for path in sorted(self.nodes))
        files = self._with_run_session_types(files)
        kinds = {item.path: item.kind for item in files}
        self._check_references(kinds)
        self._check_cycles(ConfigFileGraph(files, tuple(self.references), ()).as_graph())
        return ConfigFileGraph(files, tuple(self.references), tuple(self.problems))

    # -- one file ---------------------------------------------------------------------------

    def _absolute(self, path: str) -> str:
        return os.path.join(self.root, path)

    def _read(self, path: str) -> _Node:
        node = _Node(path)
        try:
            raw = self.reader.read(self._absolute(path))
        except ConfigFileError as error:
            node.unreadable = str(error)
            return node
        if raw is None:
            node.exists = False
            return node
        if not path.endswith(CONFIG_SUFFIXES):
            return node
        try:
            node.top = read_yaml(raw)
        except (yaml.YAMLError, UnicodeDecodeError) as error:
            node.unreadable = f"not readable YAML ({error})"
            return node
        claims = ([SESSION] if _session_entry(node.top, SESSION_CONFIG_KEY) else []) + [
            kind.name for kind in self.kinds if kind.recognizes(path, node.top)]
        if len(claims) > 1:
            self._problem(f"{path} reads as a {claims[0]} and as a {', a '.join(claims[1:])}; "
                          f"it is taken as a {claims[0]}", ProblemKind.CONFLICT, path, ())
        node.claimed_by = claims[0] if claims else None
        return node

    def _references_of(self, node: _Node) -> list[Reference]:
        if node.top is _UNREAD or node.unreadable:
            return []
        named: list[NamedFile] = []
        if node.claimed_by in (None, SESSION):
            named.extend(self._includes(node))
        for kind in self.kinds:
            if kind.name == node.claimed_by:
                named.extend(kind.references(node.path, node.top))
        found = []
        for item in named:
            try:
                target = _INSIDE.resolve(item.name, node.path if item.relation.relative_to_source else None)
            except ConfigFileError as error:
                self._problem(str(error), ProblemKind.INVALID_VALUE, node.path, item.at)
                continue
            found.append(Reference(node.path, target, item.relation, item.at, item.components))
        return found

    def _includes(self, node: _Node) -> list[NamedFile]:
        top = node.top
        entry, at = top, ()
        if _earlier_form(top):
            entry, at = top[SESSIONS_KEY][0], (SESSIONS_KEY, 0)
        if not isinstance(entry, Mapping) or INCLUDES_KEY not in entry:
            return []
        node.includes_at = (*at, INCLUDES_KEY)
        includes = entry[INCLUDES_KEY]
        if not isinstance(includes, list):
            return []       # loading the session says what is wrong with it
        named = []
        for index, item in enumerate(includes):
            if isinstance(item, str) and item:
                named.append(NamedFile(INCLUDES, item, (*at, INCLUDES_KEY, index)))
            elif isinstance(item, Mapping):
                name, components = item.get(INCLUDE_FILE_KEY), item.get(INCLUDE_COMPONENTS_KEY)
                if (isinstance(name, str) and name and isinstance(components, list) and components
                        and all(isinstance(component, str) and component for component in components)):
                    named.append(NamedFile(INCLUDES, name, (*at, INCLUDES_KEY, index, INCLUDE_FILE_KEY),
                                           tuple(components)))
        return named        # an item that does not read: loading the session says what is wrong

    def _modified(self, path: str) -> str | None:
        try:
            seconds = os.stat(self._absolute(path)).st_mtime
        except OSError:
            return None
        return datetime.fromtimestamp(seconds, timezone.utc).isoformat()

    # -- kinds ------------------------------------------------------------------------------

    def _classified(self, node: _Node) -> ConfigFile:
        if not node.exists:
            namers = sorted({reference.source for reference in self.references if reference.target == node.path})
            return ConfigFile(node.path, MISSING, f"no such file (named by {', '.join(namers)})")
        if node.claimed_by == SESSION:
            return self._session(node)
        if node.claimed_by is not None:
            kind = next(kind for kind in self.kinds if kind.name == node.claimed_by)
            return ConfigFile(node.path, node.claimed_by, declared_name=kind.declared_name(node.path, node.top))
        implied = self._implied(node.path)
        if implied is not None:
            problem = node.unreadable
            if implied == FRAGMENT and problem is None:
                if node.top is _UNREAD:
                    problem = "a fragment must be a .yaml / .yml file"
                elif node.top is not None and not isinstance(node.top, Mapping):  # empty: {}
                    problem = f"a fragment must be a mapping, not a {type(node.top).__name__}"
            return ConfigFile(node.path, implied, problem)
        if node.includes_at is not None:
            return self._session(node, unless_without_session_config=True)
        return ConfigFile(node.path, OTHER, node.unreadable)

    def _with_run_session_types(self, files: tuple[ConfigFile, ...]) -> tuple[ConfigFile, ...]:
        """`files`, each mission's `runs_session_types` filled from the session files it runs."""
        types = {item.path: item.session_type for item in files if item.kind == SESSION}
        runs: dict[str, set[str]] = {}
        for reference in self.references:
            if reference.relation == RUNS:
                runs.setdefault(reference.source, set()).add(reference.target)

        def run_types(path: str) -> tuple[str, ...] | None:
            found = [types.get(target) for target in runs.get(path, ())]
            return tuple(sorted(set(found))) if found and None not in found else None  # type: ignore[arg-type]

        return tuple(replace(item, runs_session_types=run_types(item.path)) if item.kind == MISSION else item
                     for item in files)

    def _implied(self, path: str) -> str | None:
        relations = {reference.relation for reference in self.references
                     if reference.target == path and reference.relation.implies is not None}
        ordered = [relation for relation in RELATIONS if relation in relations]
        if len({relation.implies for relation in ordered}) > 1:
            self._problem(f"{path} is named as a {' and as a '.join(r.implies for r in ordered)}; "
                          f"it is taken as a {ordered[0].implies}", ProblemKind.CONFLICT, path, ())
        return ordered[0].implies if ordered else None

    def _session(self, node: _Node, *, unless_without_session_config: bool = False) -> ConfigFile:
        from naavik.launcher.framework import session_type_of

        try:
            session = load_session(self._absolute(node.path), reader=self.reader,
                                   allow_path_placeholders=True).session
        except ConfigFileError as error:
            return ConfigFile(node.path, SESSION, str(error))
        if unless_without_session_config and SESSION_CONFIG_KEY not in session:
            return ConfigFile(node.path, OTHER)
        try:
            return ConfigFile(node.path, SESSION, session_type=session_type_of(session))
        except (TypeError, ValueError) as error:
            return ConfigFile(node.path, SESSION, f"{node.path}: {error}")

    # -- checks -----------------------------------------------------------------------------

    def _check_references(self, kinds: Mapping[str, str]) -> None:
        for reference in self.references:
            kind = kinds[reference.target]
            if kind == MISSING:
                self._problem(f"{reference.source} {reference.relation.name} {reference.target}, "
                              "which is not there", ProblemKind.MISSING_REFERENCE,
                              reference.source, reference.at)
            elif reference.relation.expects not in (None, kind):
                self._problem(f"{reference.source} {reference.relation.name} {reference.target}, "
                              f"which is a {kind}, not a {reference.relation.expects}",
                              ProblemKind.INVALID_VALUE, reference.source, reference.at)

    def _check_cycles(self, graph: Graph) -> None:
        """Each cycle of includes once, from its smallest path."""
        for cycle in cycles(graph, [INCLUDES.name]):
            self._problem("includes form a cycle: " + " -> ".join((*cycle, cycle[0])),
                          ProblemKind.CONFLICT, cycle[0], ())

    def _problem(self, message, kind, file, at) -> None:
        path = () if at is None else tuple(Item(key) if isinstance(key, int) else key for key in at)
        self.problems.append(Problem(message, kind, Location(file, path)))


def _earlier_form(top: Any) -> bool:
    return (isinstance(top, Mapping) and isinstance(top.get(SESSIONS_KEY), list)
            and bool(top[SESSIONS_KEY]))


def _session_entry(top: Any, key: str) -> bool:
    """Whether the session entry at `top` (or its earlier-form
    `sessions[0]`) has `key`."""
    if _earlier_form(top):
        top = top[SESSIONS_KEY][0]
    return isinstance(top, Mapping) and key in top
