"""Editing a session without its files: the session edit.

A session is built from its own file and the fragments it includes. A
`SessionEdit` changes the session's values -- each change an override
(`edits` addresses: `{component, path, value}`, or `remove: true`) and a
scope -- and the framework places each change in a file:

- `this_session` (the default): the session's own file. It is merged on top
  of its fragments, so the change applies to this session only.
- `shared`: the file that sets the value now (a fragment, when the value
  comes from one), so every session including that file gets it too.

`plan_session_edit` says what saving would write (`would_write`, by file),
whom each change reaches (`shared_with`) and what every affected session's
check says with the plan applied; `save_session_edit` writes all the files
of the plan or none.
"""

from __future__ import annotations

import os
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from naavik.config_files import address as addresses
from naavik.config_files.edits import ConfigEdit, PendingFiles, edited_file_text, resolve
from naavik.config_files.graph import MISSION, SESSION, read_config_file_graph
from naavik.config_files.loading import ConfigFileError, ConfigSource, LocalFiles, load_session
from naavik.launcher import framework
from naavik.launcher.errors import Item, Location, PlanError, Problem, ProblemKind

THIS_SESSION = "this_session"
SHARED = "shared"
SCOPES = (THIS_SESSION, SHARED)


@dataclass(frozen=True)
class SessionChange:
    """One change of a session edit: an override of the session (an `edits`
    override entry) and where it applies (`THIS_SESSION` or `SHARED`)."""

    override: Mapping
    scope: str = THIS_SESSION


@dataclass(frozen=True)
class SessionEdit:
    """A session file, the files it was built from when the edit started
    (with their content hashes), and the changes."""

    session_file: str
    sources: tuple[ConfigSource, ...]
    changes: tuple[SessionChange, ...] = ()

    def with_changes(self, changes: Sequence[SessionChange]) -> SessionEdit:
        return SessionEdit(self.session_file, self.sources, tuple(changes))


def start_session_edit(session_file: str | os.PathLike, *, reader=None,
                       changes: Sequence[SessionChange] = ()) -> SessionEdit:
    """An edit of the session at `session_file`, recording the files it is
    built from now."""
    reader = reader or LocalFiles()
    loaded = load_session(session_file, reader=reader)
    return SessionEdit(loaded.sources[0].path, tuple(loaded.sources), tuple(changes))


@dataclass(frozen=True)
class PlacedChange:
    """Where change number `index` of the edit is written (`file`), and the
    other sessions and missions that file reaches (`shared_with`; empty for
    a change of this session only)."""

    index: int
    change: SessionChange
    file: str
    shared_with: tuple[str, ...]


@dataclass(frozen=True)
class SessionEditPlan:
    """What saving an edit would do. `placed`: each change's file, in the
    edit's order; `would_write`: each file's new text; `problems`: why the
    edit cannot be saved as it is (a change that cannot be placed or
    applied, a file changed since the edit started); `checks`: each affected
    session (the edited one first) and its check's problems with the plan
    applied."""

    edit: SessionEdit
    placed: tuple[PlacedChange, ...]
    would_write: dict[str, bytes]
    problems: tuple[Problem, ...] = ()
    checks: dict[str, tuple[str, ...]] = field(default_factory=dict)

    @property
    def saveable(self) -> bool:
        """Whether saving would write it: no problems, and every affected
        session checks."""
        return not self.problems and not any(self.checks.values())


#: Sessions (file -> its config) -> each one's check problems.
SessionsCheck = Callable[[Mapping[str, Mapping]], Mapping[str, Sequence[str]]]


def check_in_this_process(sessions: Mapping[str, Mapping]) -> dict[str, tuple[str, ...]]:
    """Each session's `check_session_config` problems, checked here (it
    imports the sessions' components packages into this process)."""
    from naavik.session.check import check_session_config

    return {name: tuple(check_session_config(config).problems) for name, config in sessions.items()}


def plan_session_edit(edit: SessionEdit, *, root: str | os.PathLike, reader=None,
                      kinds=None, check: bool = True,
                      check_sessions: SessionsCheck = check_in_this_process) -> SessionEditPlan:
    """What saving `edit` would write, as the files are now. `root`: the
    repository whose files may share what the edit changes (the config file
    graph of `root`, `kinds` its kinds -- the repository's, by default).
    `check`: check every affected session with the plan applied, through
    `check_sessions` (`check_in_this_process`, or one that checks elsewhere,
    such as `naavik.components.isolated_project.check_sessions`)."""
    from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS

    reader = reader or LocalFiles()
    base = ConfigEdit(edit.session_file, edit.sources)
    resolved = resolve(base, reader=reader, owned=())
    problems = list(resolved.problems)
    if problems:            # a file changed since the edit started
        return SessionEditPlan(edit, (), {}, tuple(problems))
    graph = _Repository(root, REPOSITORY_KINDS if kinds is None else kinds, reader)

    placed: list[PlacedChange] = []
    for index, change in enumerate(edit.changes):
        try:
            placed.append(_place(edit, index, change, resolved, graph))
        except _Refused as refused:
            problems.append(refused.problem)
    if problems:
        return SessionEditPlan(edit, tuple(placed), {}, tuple(problems))

    would_write: dict[str, bytes] = {}
    for file in dict.fromkeys(item.file for item in placed):
        overrides = tuple(item.change.override for item in placed if item.file == file)
        try:
            would_write[file] = edited_file_text(
                ConfigEdit(file, _sources_of(file, edit, reader), overrides), file, reader=reader)
        except PlanError as error:
            problems.extend(error.problems)
    if problems:
        return SessionEditPlan(edit, tuple(placed), {}, tuple(problems))
    problems.extend(_makes_the_edited_session(edit, would_write, reader))
    affected = _affected_sessions(edit, would_write, graph)
    checks = _checks(affected, would_write, reader, check_sessions) if check else {}
    return SessionEditPlan(edit, tuple(placed), would_write, tuple(problems), checks)


def save_session_edit(edit: SessionEdit, *, root: str | os.PathLike, reader=None, kinds=None,
                      check_sessions: SessionsCheck = check_in_this_process,
                      may_write: Callable[[str], None] | None = None) -> tuple[ConfigSource, ...]:
    """Write every file `plan_session_edit` would, or none. Refused
    (`PlanError`, every problem) unless the plan is saveable: every change
    placed and applied, no file changed since the edit started, every
    affected session checking. `may_write(file)` raises for a file the
    caller may not write (asked of each first, before any other refusal).
    Returns the files written, with their new contents' hashes."""
    from naavik.config_files import writing

    plan = plan_session_edit(edit, root=root, reader=reader, kinds=kinds, check_sessions=check_sessions)
    for file in plan.would_write:       # what may not be written is refused first
        if may_write is not None:
            may_write(file)
    if not plan.saveable:
        raise PlanError(list(plan.problems) + [
            Problem(f"{session}: {message}", ProblemKind.INVALID_VALUE, Location(file=session))
            for session, messages in plan.checks.items() for message in messages])
    hashes = {source.path: source.sha256 for source in edit.sources}
    written = writing.replace_files({file: (data, hashes[file]) for file, data in plan.would_write.items()})
    return tuple(ConfigSource(file, sha256, None) for file, sha256 in written.items())


class _Repository:
    """The config file graph of the repository at `root`, asked and
    answering by full path (the graph names files relative to its root)."""

    def __init__(self, root, kinds, reader):
        from naavik.launcher.ports.repository import GitRepository

        self._root = os.path.realpath(GitRepository(root).root)
        self._graph = read_config_file_graph(self._root, kinds, reader=reader)

    def affected_by(self, path: str, kinds: tuple[str, ...]) -> list[str]:
        """The files of `kinds` a change of `path` changes (full paths)."""
        named = os.path.relpath(os.path.realpath(path), self._root)
        return [os.path.join(self._root, item.path) for item in self._graph.affected_by(named)
                if item.kind in kinds]


class _Refused(Exception):
    def __init__(self, problem: Problem):
        self.problem = problem


def _place(edit: SessionEdit, index: int, change: SessionChange, resolved, graph) -> PlacedChange:
    where = Location(path=("changes", Item(index)))

    def refused(message: str) -> _Refused:
        return _Refused(Problem(f"changes[{index}]: {message}", ProblemKind.INVALID_VALUE, where))

    if change.scope not in SCOPES:
        raise refused(f"scope must be one of {', '.join(SCOPES)}; got {change.scope!r}")
    removing = change.override.get("remove") is True
    if removing and "path" not in change.override and isinstance(change.override.get("component"), str):
        # A whole component (`edits`' `{component, remove: true}`).
        described = change.override["component"]
        concrete = framework.find_entry_path(resolved.session, described)
    else:
        target, found = addresses.parse_address(change.override, f"changes[{index}]")
        if target is None:
            raise _Refused(Problem("; ".join(found), ProblemKind.INVALID_VALUE, where))
        described = target.describe()
        concrete = addresses.concrete_path(resolved.session, target)
    files = sorted({origin.file for path, origin in resolved.origins.items()
                    if concrete is not None and path[:len(concrete)] == tuple(concrete)})
    included = [file for file in files if file != edit.session_file]
    if change.scope == THIS_SESSION:
        if removing and included:
            raise refused(
                f"{described} is set by {', '.join(included)}, which this session "
                "includes; a session's own file cannot remove what it includes. Remove it "
                f"for every session including it (scope {SHARED!r}) instead")
        return PlacedChange(index, change, edit.session_file, ())
    if len(files) > 1:
        raise refused(f"{described} is set by several files ({', '.join(files)}); "
                      "change each part where it is set")
    file = files[0] if files else edit.session_file      # a new value: the session's own file
    shared_with = tuple(path for path in graph.affected_by(file, (SESSION, MISSION))
                        if path != edit.session_file)
    return PlacedChange(index, change, file, shared_with)


def _sources_of(file: str, edit: SessionEdit, reader) -> tuple[ConfigSource, ...]:
    """The files `file` is built from, as the edit started (a fragment: its
    own includes)."""
    if file == edit.session_file:
        return edit.sources
    return tuple(load_session(file, reader=reader).sources)


def _makes_the_edited_session(edit: SessionEdit, would_write: Mapping[str, bytes], reader) -> list[Problem]:
    """With the plan applied, the session loads as the edit makes it."""
    expected = resolve(ConfigEdit(edit.session_file, edit.sources,
                                  tuple(change.override for change in edit.changes)),
                       reader=reader, owned=())
    if expected.problems:
        return list(expected.problems)
    try:
        written = load_session(edit.session_file, reader=PendingFiles(reader, would_write)).session
    except ConfigFileError as error:
        return [Problem(f"the session would not load: {error}")]
    if written != expected.session:
        return [Problem("the files to write would not make the edited session (a value this "
                        "session sets itself hides a shared change); nothing was written")]
    return []


def _affected_sessions(edit: SessionEdit, would_write: Mapping[str, bytes], graph) -> list[str]:
    """The edited session, then every other session a written file reaches."""
    others = {path for file in would_write for path in graph.affected_by(file, (SESSION,))
              if path != edit.session_file}
    return [edit.session_file, *sorted(others)]


def _checks(sessions: Sequence[str], would_write: Mapping[str, bytes], reader,
            check_sessions: SessionsCheck) -> dict[str, tuple[str, ...]]:
    """Each session's problems with the plan applied: why it would not load,
    or what its check says."""
    pending = PendingFiles(reader, would_write)
    checks: dict[str, tuple[str, ...]] = {}
    loaded: dict[str, Any] = {}
    for session in sessions:
        try:
            loaded[session] = load_session(session, reader=pending).session
        except ConfigFileError as error:
            checks[session] = (str(error),)
    found = check_sessions(loaded) if loaded else {}
    for session in sessions:
        if session not in checks:
            checks[session] = tuple(found[session])
    return {session: checks[session] for session in sessions}
