"""Editing a session without its files: the session edit.

A session is built from its own file and the fragments it includes. A
`SessionEdit` changes the session's values -- each change an override
(`edits` addresses: `{component, path, value}`, or `remove: true`) and a
scope -- and the framework places each change in a file:

- `this_session` (the default): the session's own file.
- `shared`: the shared file the component comes from, so every session
  including that file gets the change too (a component of the session's own
  has none: its own file).

A component a shared file gives is changed there, or copied into the
session: never in the session's own file on top of it. So a change of one
in scope `this_session` is refused unless the edit copies the component
too, with `StopTakingComponent`: it writes the component into the
session's own file, the session taking the shared file's other components
only. (A session file that already has such changes loads and launches as
ever; `DropSessionChanges` takes them out of it.) Taking the whole
component out of the session is no change of it.

`ShareComponent` moves an entry the other way, from the session's own file
into a new fragment in its campaign's or the repository's
`shared-components/` (which the session then includes).
`IncludeShared` has the session include such a shared file already there
(all of it, or only some of its components).
`MoveSessionSettingsIntoSessions` moves the session settings a shared file
has (`session_config`, `role_bindings`, ...: a shared file holds only
components) into the own file of every session that gets them from there.

`plan_session_edit` says what saving would write (`would_write`, by file),
whom each change reaches (`shared_with`) and what every affected session's
check says with the plan applied; `save_session_edit` writes all the files
of the plan or none.
"""

from __future__ import annotations

import hashlib
import os
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from naavik.config_files import address as addresses
from naavik.config_files import versions
from naavik.config_files.edits import (
    ConfigEdit,
    PendingFiles,
    changed_components,
    differences,
    edited_file_text,
    resolve,
)
from naavik.config_files.graph import FRAGMENT, OTHER, MISSION, SESSION, read_config_file_graph
from naavik.config_files.loading import ConfigFileError, ConfigSource, LocalFiles, load_session
from naavik.launcher import framework
from naavik.launcher.errors import Item, Location, PlanError, Problem, ProblemKind

THIS_SESSION = "this_session"
SHARED = "shared"
SCOPES = (THIS_SESSION, SHARED)

#: Where `ShareComponent` puts an entry: the session's campaign's
#: `shared-components/`, or the repository's.
SHARED_IN_CAMPAIGN = "campaign"
SHARED_IN_REPOSITORY = "repository"
SHARING_LEVELS = (SHARED_IN_CAMPAIGN, SHARED_IN_REPOSITORY)


@dataclass(frozen=True)
class SessionChange:
    """One change of a session edit: an override of the session (an `edits`
    override entry) and where it applies (`THIS_SESSION` or `SHARED`)."""

    override: Mapping
    scope: str = THIS_SESSION


def _from_mapping(cls, kind: str, data: Any, required: tuple[str, ...], optional: tuple[str, ...] = ()):
    if not isinstance(data, Mapping) or data.get("kind") != kind:
        raise ValueError(f"a {kind} change is a mapping with kind: {kind}; got {data!r}")
    unknown = sorted(set(data) - {"kind", *required, *optional})
    missing = [key for key in required if key not in data]
    if unknown or missing:
        raise ValueError(f"a {kind} change has {', '.join(required + optional)}; "
                         f"unknown: {unknown or 'none'}, missing: {missing or 'none'}")
    values = {key: data[key] for key in (*required, *optional) if key in data}
    for key, value in values.items():
        if not isinstance(value, str) or not value:
            raise ValueError(f"a {kind} change's {key} is a non-empty string; got {value!r}")
    return cls(**values)


@dataclass(frozen=True)
class ShareComponent:
    """Move the component `entry` (its instance name) out of the session's
    own file into a new fragment: `fragment` (a file name, with '/' between
    folders; default `<entry>.yaml`) in the `shared-components/` of the
    session's campaign (`level` `SHARED_IN_CAMPAIGN`) or of the repository
    (`SHARED_IN_REPOSITORY`). The session includes it; no value changes.
    Only an entry the session's own file sets whole can move."""

    KIND = "share_component"

    entry: str
    level: str
    fragment: str | None = None

    def to_mapping(self) -> dict:
        return {"kind": self.KIND, "entry": self.entry, "level": self.level} | (
            {} if self.fragment is None else {"fragment": self.fragment})

    @classmethod
    def from_mapping(cls, data: Mapping) -> ShareComponent:
        return _from_mapping(cls, cls.KIND, data, ("entry", "level"), ("fragment",))


@dataclass(frozen=True)
class IncludeShared:
    """Have the session include the shared component file `file` (its path
    from the repository's root): one in the `shared-components/` of the
    session's campaign or of the repository. `components`: only those of
    its components (an `includes` item `{file, components}`); None: the
    whole file. Refused for a file it includes whole already, a name the
    file does not list as a component, or a component the session sets
    already."""

    KIND = "include_shared"

    file: str
    components: tuple[str, ...] | None = None

    def to_mapping(self) -> dict:
        return {"kind": self.KIND, "file": self.file} | (
            {} if self.components is None else {"components": list(self.components)})

    @classmethod
    def from_mapping(cls, data: Mapping) -> IncludeShared:
        if not isinstance(data, Mapping) or "components" not in data:
            return _from_mapping(cls, cls.KIND, data, ("file",))
        components = data["components"]
        if (not isinstance(components, (list, tuple)) or not components
                or not all(isinstance(name, str) and name for name in components)
                or len(set(components)) != len(components)):
            raise ValueError(f"an {cls.KIND} change's components are one or more distinct component "
                             f"names; got {components!r}")
        found = _from_mapping(cls, cls.KIND, {key: value for key, value in data.items() if key != "components"},
                              ("file",))
        return cls(found.file, tuple(components))


@dataclass(frozen=True)
class StopTakingComponent:
    """Stop taking the component `entry` from the files the session's own
    `includes` name: its entry, as the session gets it now, is written into
    the session's own file, and each item giving it takes that file's other
    components only (`{file, components}`; an item left with none is
    dropped). It is the session's own from then on: the edit's other changes
    of it go to the session's own file, and it can be shared on its own
    (`ShareComponent`). Refused when an item giving it is a whole file that
    gives more than components (`session_config`, ...), which an item
    taking some components cannot keep."""

    KIND = "stop_taking_component"

    entry: str

    def to_mapping(self) -> dict:
        return {"kind": self.KIND, "entry": self.entry}

    @classmethod
    def from_mapping(cls, data: Mapping) -> StopTakingComponent:
        return _from_mapping(cls, cls.KIND, data, ("entry",))


@dataclass(frozen=True)
class DropSessionChanges:
    """Take what the session's own file sets of the component `entry` out
    of it: the component is as the shared files the session includes give
    it. Refused when none gives it, or the session's own file sets nothing
    of it."""

    KIND = "drop_session_changes"

    entry: str

    def to_mapping(self) -> dict:
        return {"kind": self.KIND, "entry": self.entry}

    @classmethod
    def from_mapping(cls, data: Mapping) -> DropSessionChanges:
        return _from_mapping(cls, cls.KIND, data, ("entry",))


@dataclass(frozen=True)
class MoveSessionSettingsIntoSessions:
    """Move the session settings the shared file `file` (its path from the
    repository's root) has -- every top-level key that is not a component's:
    `session_config`, `role_bindings`, `import_components`, ... -- into the
    own file of every session that gets them from there, each as it gets
    them now; `file` keeps its components. No session's value changes. Refused unless the edited session gets
    its settings from `file`, and alongside other changes (save it on its
    own)."""

    KIND = "move_session_settings_into_sessions"

    file: str

    def to_mapping(self) -> dict:
        return {"kind": self.KIND, "file": self.file}

    @classmethod
    def from_mapping(cls, data: Mapping) -> MoveSessionSettingsIntoSessions:
        return _from_mapping(cls, cls.KIND, data, ("file",))


#: A change of a session edit.
AnySessionChange = (SessionChange | ShareComponent | IncludeShared | StopTakingComponent
                    | DropSessionChanges | MoveSessionSettingsIntoSessions)

#: Changes saying which components the session has and whose each is: made
#: before the edit's others, in this order.
_FIRST = ((IncludeShared,), (StopTakingComponent, DropSessionChanges))


@dataclass(frozen=True)
class SessionEdit:
    """A session file, the files it was built from when the edit started
    (with their content hashes), and the changes."""

    session_file: str
    sources: tuple[ConfigSource, ...]
    changes: tuple[AnySessionChange, ...] = ()

    def with_changes(self, changes: Sequence[AnySessionChange]) -> SessionEdit:
        return SessionEdit(self.session_file, self.sources, tuple(changes))


def start_session_edit(session_file: str | os.PathLike, *, reader=None,
                       changes: Sequence[AnySessionChange] = ()) -> SessionEdit:
    """An edit of the session at `session_file`, recording the files it is
    built from now."""
    reader = reader or LocalFiles()
    loaded = load_session(session_file, reader=reader, allow_path_placeholders=True)
    return SessionEdit(loaded.sources[0].path, tuple(loaded.sources), tuple(changes))


@dataclass(frozen=True)
class PlacedChange:
    """Where change number `index` of the edit is written (`file`), and the
    other sessions and missions that file reaches (`shared_with`; empty for
    a change of this session only)."""

    index: int
    change: AnySessionChange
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
    #: Each file it rewrites that the edit did not start from (another
    #: session's), by the content hash it was planned against.
    planned_sha256: dict[str, str] = field(default_factory=dict)

    @property
    def saveable(self) -> bool:
        """Whether saving would write it: no problems, and every affected
        session checks."""
        return self.writable and not any(self.checks.values())

    @property
    def writable(self) -> bool:
        """Whether its files can be written, whatever the checks say: every
        change placed and applied, no file changed since the edit started
        (what `save_session_edit(allow_invalid_sessions=True)` writes)."""
        return not self.problems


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

    if any(isinstance(change, MoveSessionSettingsIntoSessions) for change in edit.changes):
        try:
            placed_settings, would_write, planned = _session_settings_moved(edit, graph, reader)
        except _Refused as refused:
            return SessionEditPlan(edit, (), {}, (refused.problem,))
        affected = _affected_sessions(edit, would_write, graph)
        checks = _checks(affected, would_write, reader, check_sessions) if check else {}
        return SessionEditPlan(edit, (placed_settings,), would_write, (), checks, planned)

    placed: list[PlacedChange] = []
    asked = edit
    # A file included, a component copied into the session or back to what its shared file
    # gives, is so for the edit's other changes: they are planned on the file with that done.
    done: dict[str, bytes] = {}
    for kinds_first in _FIRST:
        made, written, problems = _made_first(edit, kinds_first, resolved, graph, reader)
        if problems:
            return SessionEditPlan(asked, (), {}, tuple(problems))
        if not made:
            continue
        placed.extend(made)
        done.update(written)
        reader = PendingFiles(reader, written)
        edit = SessionEdit(edit.session_file, tuple(load_session(
            edit.session_file, reader=reader, allow_path_placeholders=True).sources), edit.changes)
        resolved = resolve(ConfigEdit(edit.session_file, edit.sources), reader=reader, owned=())

    moves: list[_Move] = []
    for index, change in enumerate(edit.changes):
        if isinstance(change, tuple(kind for first in _FIRST for kind in first)):
            continue
        try:
            if isinstance(change, SessionChange):
                placed.append(_place(edit, index, change, resolved, graph))
            else:
                move = _place_move(edit, index, change, resolved, graph, reader)
                placed.append(move.placed)
                moves.append(move)
        except _Refused as refused:
            problems.append(refused.problem)
    placed.sort(key=lambda item: item.index)
    problems.extend(_moves_overlapping(edit, moves, resolved))
    if problems:
        return SessionEditPlan(asked, tuple(placed), {}, tuple(problems))

    would_write: dict[str, bytes] = done
    for file in dict.fromkeys(item.file for item in placed if isinstance(item.change, SessionChange)):
        overrides = tuple(item.change.override for item in placed
                          if item.file == file and isinstance(item.change, SessionChange))
        try:
            would_write[file] = edited_file_text(
                ConfigEdit(file, _sources_of(file, edit, reader), overrides), file, reader=reader)
        except PlanError as error:
            problems.extend(error.located)
    if problems:
        return SessionEditPlan(asked, tuple(placed), {}, tuple(problems))
    if moves:
        would_write.update(_moved(edit, moves, would_write, reader))
    problems.extend(_makes_the_edited_session(edit, would_write, reader))
    affected = _affected_sessions(edit, would_write, graph)
    checks = _checks(affected, would_write, reader, check_sessions) if check else {}
    return SessionEditPlan(asked, tuple(placed), would_write, tuple(problems), checks)


def _made_first(edit: SessionEdit, kinds: tuple[type, ...], resolved, graph,
                reader) -> tuple[list[PlacedChange], dict[str, bytes], list[Problem]]:
    """The edit's changes of `kinds` (one of `_FIRST`) made in the session's
    own file: each placed, the file's new text, and why one cannot be made.
    No value changes but what an `IncludeShared` adds and what a
    `DropSessionChanges` drops."""
    problems: list[Problem] = []
    moves: list[_Move] = []
    for index, change in enumerate(edit.changes):
        if isinstance(change, kinds):
            try:
                moves.append(_place_move(edit, index, change, resolved, graph, reader))
            except _Refused as refused:
                problems.append(refused.problem)
    problems.extend(_moves_overlapping(edit.with_changes(()), moves, resolved))
    if problems or not moves:
        return [], {}, problems
    included = tuple(_include_item(os.path.join(graph.root, *change.file.split("/")), change.components)
                     for change in edit.changes if isinstance(change, IncludeShared) and isinstance(change, kinds))
    wanted = resolve(ConfigEdit(edit.session_file, edit.sources, (), included), reader=reader, owned=())
    if wanted.problems:
        return [], {}, list(wanted.problems)
    would_write = _moved(edit, moves, {}, reader)
    try:
        made = load_session(edit.session_file, reader=PendingFiles(reader, would_write),
                            allow_path_placeholders=True).session
    except ConfigFileError as error:
        return [], {}, [Problem(f"the session would not load: {error}")]
    before = wanted.session
    for move in moves:
        if isinstance(move.placed.change, DropSessionChanges):
            before, made = _without_entry(before, move.entry_path), _without_entry(made, move.entry_path)
    if made != before:
        return [], {}, [Problem("the files to write would not make the edited session "
                                f"({differences(before, made)}); nothing was written")]
    return [move.placed for move in moves], would_write, []


def save_session_edit(edit: SessionEdit, *, root: str | os.PathLike, reader=None, kinds=None,
                      check_sessions: SessionsCheck = check_in_this_process,
                      may_write: Callable[[str], None] | None = None,
                      allow_invalid_sessions: bool = False,
                      history: versions.History | None = None) -> tuple[ConfigSource, ...]:
    """Write every file `plan_session_edit` would, or none. Refused
    (`PlanError`, every problem) unless the plan is saveable: every change
    placed and applied, no file changed since the edit started, every
    affected session checking -- with `allow_invalid_sessions`, whatever the
    checks say (work in progress, saved to be finished later). `may_write(file)` raises for a file the
    caller may not write (asked of each first, before any other refusal).
    `history`: how the save is recorded in the checkout's version history
    (`versions.recording`; None: not recorded). Returns the files written,
    with their new contents' hashes."""
    from naavik.config_files import writing

    plan = plan_session_edit(edit, root=root, reader=reader, kinds=kinds, check_sessions=check_sessions)
    for file in plan.would_write:       # what may not be written is refused first
        if may_write is not None:
            may_write(file)
    if not (plan.writable if allow_invalid_sessions else plan.saveable):
        raise PlanError(list(plan.problems) + [
            Problem(f"{session}: {message}", ProblemKind.INVALID_VALUE, Location(file=session))
            for session, messages in plan.checks.items() for message in messages])
    hashes = {**plan.planned_sha256, **{source.path: source.sha256 for source in edit.sources}}
    # A file the edit did not start from is new (a shared fragment): it must
    # not exist, and the folders it needs are made, then removed on failure.
    made: list[str] = []
    with versions.recording(root, versions.SESSION_CONFIGS, plan.would_write, history,
                            summary=edit_summary(edit, plan), about=[edit.session_file]):
        try:
            for file in plan.would_write:
                if file not in hashes:
                    made[:0] = writing.make_folders(os.path.dirname(file))
            written = writing.replace_files({file: (data, hashes.get(file))
                                             for file, data in plan.would_write.items()})
        except BaseException:
            writing.remove_empty_folders(made)
            raise
    return tuple(ConfigSource(file, sha256, None) for file, sha256 in written.items())


#: How many changes a summary names before it counts the rest.
_SUMMARY_NAMES = 6


def _change_words(change: AnySessionChange) -> str:
    if isinstance(change, SessionChange):
        override = change.override
        if override.get("remove") is True:
            words = f"removed {override.get('path') or override.get('component')}"
        else:
            words = f"set {override.get('path')}"
        return words + (" (shared)" if change.scope == SHARED else "")
    if isinstance(change, ShareComponent):
        return f"shared {change.entry}"
    if isinstance(change, IncludeShared):
        return f"included {change.file}" + (f" ({', '.join(change.components)})" if change.components else "")
    if isinstance(change, StopTakingComponent):
        return f"copied {change.entry} to this session"
    if isinstance(change, DropSessionChanges):
        return f"dropped this session's changes of {change.entry}"
    return f"moved session settings out of {change.file}"


def edit_summary(edit: SessionEdit, plan: SessionEditPlan | None = None) -> str:
    """One line saying what `edit` changes (its version's summary), and how
    many other sessions it reaches when `plan` checked them."""
    words = [_change_words(change) for change in edit.changes]
    named = "; ".join(words[:_SUMMARY_NAMES]) + (f"; and {len(words) - _SUMMARY_NAMES} more"
                                                   if len(words) > _SUMMARY_NAMES else "")
    others = len(plan.checks) - 1 if plan is not None and plan.checks else 0
    return (named or "no change") + (f" (also changes {others} other session{'s' * (others != 1)})"
                                     if others > 0 else "")


@dataclass(frozen=True)
class SharedComponentEditPlan:
    """The new text and checks for one declaration in its own fragment."""

    text: bytes
    sha256: str
    problems: tuple[Problem, ...]
    checks: dict[str, tuple[str, ...]]

    @property
    def saveable(self) -> bool:
        """Whether saving would write it: the component checks, and so does
        every session using it."""
        return self.writable and not any(self.checks.values())

    @property
    def writable(self) -> bool:
        """Whether its file can be written, whatever the sessions' checks
        say: the component itself checks (what
        `save_shared_component_edit(allow_invalid_sessions=True)` writes; a
        session using it may fail for a reason of its own, to be finished
        later, as `SessionEditPlan.writable` has it)."""
        return not self.problems


#: (registered name, its values, session_type=, components_package=) -> the component's problems
#: (`naavik.components.isolated_project.check_component`, of a repository).
ComponentCheck = Callable[..., Sequence[str]]


def _made_as(sessions: Mapping[str, Mapping]) -> list[tuple[str, str | None]]:
    """How each of `sessions` (file -> its config) makes its components: its
    (session type, components package), each once, in their order."""
    from naavik.session.config import TRAINING_SESSION_TYPE, normalize_session_type

    made: dict[tuple[str, str | None], None] = {}
    for config in sessions.values():
        settings = config.get("session_config")
        package = settings.get("components_package") if isinstance(settings, Mapping) else None
        try:
            kind = normalize_session_type(config.get("session_type") or TRAINING_SESSION_TYPE)
        except (TypeError, ValueError):
            continue            # its own check says so
        made[kind, package if isinstance(package, str) and package.strip() else None] = None
    return list(made)


def plan_shared_component_edit(
        edit: ConfigEdit, instance: str, *, root: str | os.PathLike,
        check_component: ComponentCheck,
        session_type: str, components_package: str | None = None,
        reader=None, check_sessions: SessionsCheck = check_in_this_process,
) -> SharedComponentEditPlan:
    """Plan an edit to a component defined by a fragment, checking its users.
    The component is checked as the sessions using it make it: with each
    one's session type and components package (it checks when it does for
    one of them; a session that cannot use it says so in its own check), and
    with `session_type` and `components_package` only when none uses it.
    A value asked at launch (`ask_at_launch`) is no problem of the
    component's, as a session's check has it (`component_config_problems`)."""
    from naavik.components.config import parse_session_config
    from naavik.config_files.edits import resolve_or_refuse
    from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS

    reader = reader or LocalFiles()
    graph = _Repository(root, REPOSITORY_KINDS, reader)
    path = os.path.realpath(edit.base_file)
    if not graph.is_shared_fragment(path) or edit.includes:
        raise PlanError([Problem("Select a shared component in its defining file.")])
    expected = next((source.sha256 for source in edit.sources if source.path == path), None)
    if expected is None:
        raise PlanError([Problem("The edit must include the shared file's original hash.")])

    base = resolve_or_refuse(ConfigEdit(path, edit.sources), reader=reader, owned=())
    resolved = resolve_or_refuse(edit, reader=reader, owned=())
    own = _own_part(path, reader)
    entry = framework.find_entry_path(own, instance)
    if (entry is None or not framework.is_listed_component(own, instance)
            or framework.find_entry_path(base.session, instance) != entry
            or framework.find_entry_path(resolved.session, instance) != entry
            or _without_entry(base.session, entry) != _without_entry(resolved.session, entry)):
        raise PlanError([Problem(f"Edit only the component '{instance}' defined in this file.")])
    data = edited_file_text(edit, path, reader=reader)
    users = graph.affected_by(path, (SESSION,), component=instance)
    loaded = _loaded(users, {path: data}, reader)

    def said(kind: str, package: str | None) -> Sequence[str]:
        try:
            selected = parse_session_config(
                framework.with_entry({}, instance, framework.component_entry_of(resolved.session, instance)),
                session_type=kind,
            ).components[instance]
            return check_component(framework.registered_name_of(instance), selected.config,
                                   session_type=kind, components_package=package)
        except (TypeError, ValueError) as error:
            return (str(error),)

    messages: dict[str, None] = {}
    for kind, package in _made_as(loaded[0]) or [(session_type, components_package)]:
        found = said(kind, package)
        if not found:
            messages = {}
            break
        messages.update(dict.fromkeys(found))
    problems = tuple(Problem(message, ProblemKind.INVALID_VALUE, Location(file=path, path=entry))
                     for message in messages)
    return SharedComponentEditPlan(data, expected, problems,
                                   _checks(users, {path: data}, reader, check_sessions, loaded))


def save_shared_component_edit(
        edit: ConfigEdit, instance: str, *, root: str | os.PathLike,
        check_component: ComponentCheck,
        session_type: str, components_package: str | None = None,
        reader=None, check_sessions: SessionsCheck = check_in_this_process,
        history: versions.History | None = None, allow_invalid_sessions: bool = False,
) -> ConfigSource:
    """Write the edit `plan_shared_component_edit` plans, if its file has
    not changed since and every session using the component checks; refused
    (`PlanError`, every problem) otherwise. `allow_invalid_sessions` writes
    it whatever the sessions' checks say, the component itself checking
    (a session using it is finished later, as `save_session_edit` has it).
    `history` as `save_session_edit` says. Returns the file written."""
    from naavik.config_files import writing

    plan = plan_shared_component_edit(edit, instance, root=root, check_component=check_component,
                                      session_type=session_type, components_package=components_package,
                                      reader=reader, check_sessions=check_sessions)
    if not (plan.writable if allow_invalid_sessions else plan.saveable):
        raise PlanError([*plan.problems, *(Problem(f"{file}: {message}", ProblemKind.INVALID_VALUE,
                                                   Location(file=file))
                                           for file, messages in plan.checks.items() for message in messages)])
    path = os.path.realpath(edit.base_file)
    users = len(plan.checks)
    with versions.recording(root, versions.SESSION_CONFIGS, [path], history,
                            summary=f"changed {instance}" + (f" (used by {users} session{'s' * (users != 1)})"
                                                             if users else "")):
        sha256 = writing.replace_file(path, plan.text, plan.sha256)
    return ConfigSource(path, sha256, None)


class _Repository:
    """The config file graph of the repository at `root`, asked and
    answering by full path (the graph names files relative to its root)."""

    def __init__(self, root, kinds, reader):
        from naavik.launcher.ports.repository import GitRepository

        self.root = os.path.realpath(GitRepository(root).root)
        self._graph = read_config_file_graph(self.root, kinds, reader=reader)

    def affected_by(self, path: str, kinds: tuple[str, ...], *, component: str | None = None) -> list[str]:
        """The files of `kinds` a change of `path` changes (full paths);
        `component`: a change of that component's entry only (`ConfigFileGraph.affected_by`)."""
        named = os.path.relpath(os.path.realpath(path), self.root)
        return [os.path.join(self.root, item.path)
                for item in self._graph.affected_by(named, component=component) if item.kind in kinds]


    def is_shared_fragment(self, path: str) -> bool:
        from pathlib import PurePosixPath

        from naavik.config_files.campaigns import campaign_folder, campaign_of, in_shared_components
        from naavik.config_files.new_files import project_layout

        named = os.path.relpath(path, self.root)
        file = self._graph.file(named)
        if file is None or file.problem:
            return False
        if file.kind == FRAGMENT:
            return True
        if file.kind != OTHER:
            return False
        layout = project_layout(self.root)
        if in_shared_components(named, layout):
            return True
        campaign = campaign_of(named, layout)
        return campaign is not None and PurePosixPath(named).is_relative_to(
            PurePosixPath(campaign_folder(layout, campaign)) / layout.shared_components,
        )


class _Refused(Exception):
    def __init__(self, problem: Problem):
        self.problem = problem


def _place(edit: SessionEdit, index: int, change: SessionChange, resolved, graph) -> PlacedChange:
    """The file `change` is written to."""
    where = Location(path=("changes", Item(index)))

    def refused(message: str) -> _Refused:
        return _Refused(Problem(f"changes[{index}]: {message}", ProblemKind.INVALID_VALUE, where))

    if change.scope not in SCOPES:
        raise refused(f"scope must be one of {', '.join(SCOPES)}; got {change.scope!r}")
    removing = change.override.get("remove") is True
    whole_component = removing and "path" not in change.override and isinstance(change.override.get("component"), str)
    if whole_component:
        # A whole component (`edits`' `{component, remove: true}`).
        described = change.override["component"]
        concrete = framework.find_entry_path(resolved.session, described)
    else:
        target, found = addresses.parse_address(change.override, f"changes[{index}]")
        if target is None:
            raise _Refused(Problem("; ".join(found), ProblemKind.INVALID_VALUE, where))
        described = target.describe()
        concrete = addresses.concrete_path(resolved.session, target)
        component = _component_at(concrete)
        whole_component = (removing and component is not None
                           and framework.is_listed_component(resolved.session, component)
                           and concrete == framework.find_entry_path(resolved.session, component))
    files = sorted({origin.file for path, origin in resolved.origins.items()
                    if concrete is not None and path[:len(concrete)] == tuple(concrete)})
    if change.scope == THIS_SESSION:
        for name in changed_components(resolved.session, change.override, resolved.shared):
            raise refused(
                f"{described}: {name} comes from {', '.join(resolved.shared[name])}, which this session includes. Change it "
                f"there, for every session including it (scope {SHARED!r}), or copy it into this session "
                f"({StopTakingComponent.KIND})")
        included = [file for file in files if file != edit.session_file]
        if removing and included and not whole_component:
            raise refused(
                f"{described} is set by {', '.join(included)}, which this session "
                "includes; a session's own file cannot remove what it includes. Remove it "
                f"for every session including it (scope {SHARED!r}) instead")
        return PlacedChange(index, change, edit.session_file, ())
    givers = resolved.shared.get(_component_at(concrete) or "", ())
    if givers and files == [edit.session_file]:
        raise refused(
            f"{described} is set by this session's own file, on top of {', '.join(givers)}: drop this session's "
            f"changes of it ({DropSessionChanges.KIND}) to change the shared file, or copy it into this session "
            f"({StopTakingComponent.KIND})")
    if not files:       # a new value: where its component is
        files = list(givers) or [edit.session_file]
    if len(files) > 1:
        raise refused(f"{described} is set by several files ({', '.join(files)}); "
                      "change each part where it is set")
    file = files[0]
    shared_with = tuple(path for path in graph.affected_by(file, (SESSION, MISSION),
                                                           component=_component_at(concrete))
                        if path != edit.session_file)
    return PlacedChange(index, change, file, shared_with)


def _component_at(path) -> str | None:
    """The component whose entry holds the session path `path` (a top-level
    key, or a group's member); None for a group itself or no path, whose
    change may reach any component."""
    from naavik.components.config import COMPONENT_GROUPS

    if not path:
        return None
    if path[0] in COMPONENT_GROUPS:
        return str(path[1]) if len(path) > 1 else None
    return str(path[0])


def _sources_of(file: str, edit: SessionEdit, reader) -> tuple[ConfigSource, ...]:
    """The files `file` is built from, as the edit started (a fragment: its
    own includes)."""
    if file == edit.session_file:
        return edit.sources
    return tuple(load_session(file, reader=reader, allow_path_placeholders=True).sources)


def _makes_the_edited_session(edit: SessionEdit, would_write: Mapping[str, bytes], reader) -> list[Problem]:
    """With the plan applied, the session loads as the edit makes it."""
    expected = resolve(ConfigEdit(edit.session_file, edit.sources,
                                  tuple(change.override for change in edit.changes
                                        if isinstance(change, SessionChange))),
                       reader=reader, owned=())
    if expected.problems:
        return list(expected.problems)
    try:
        written = load_session(edit.session_file, reader=PendingFiles(reader, would_write),
                               allow_path_placeholders=True).session
    except ConfigFileError as error:
        return [Problem(f"the session would not load: {error}")]
    if written != expected.session:
        return [Problem("the files to write would not make the edited session (a value this "
                        "session sets itself hides a shared change: "
                        f"{differences(expected.session, written)}); nothing was written")]
    return []


def _session_settings_moved(edit: SessionEdit, graph, reader) -> tuple[PlacedChange, dict[str, bytes], dict[str, str]]:
    """What a `MoveSessionSettingsIntoSessions` (the edit's only change)
    writes: the shared file without its session settings, and each session
    getting its settings from there with them in its own file. Refused
    (`_Refused`) when it cannot, or would change a session's values."""
    from naavik.config_files import writing
    from naavik.config_files.edits import _leaves
    from naavik.config_files.loading import SESSION_CONFIG_KEY, SESSIONS_KEY, SharedSettings

    index = next(index for index, change in enumerate(edit.changes)
                 if isinstance(change, MoveSessionSettingsIntoSessions))
    change = edit.changes[index]
    where = Location(path=("changes", Item(index)))

    def refused(message: str) -> _Refused:
        return _Refused(Problem(f"changes[{index}]: {message}", ProblemKind.INVALID_VALUE, where))

    if len(edit.changes) > 1:
        raise refused("moving session settings into the sessions is saved on its own; "
                      "save the other changes before or after it")
    parts = change.file.split("/")
    if change.file.startswith("/") or any(part in ("", ".", "..") for part in parts):
        raise refused(f"a shared file is named by its path from the repository's root, with '/' between "
                      f"folders; got {change.file!r}")
    target = os.path.realpath(os.path.join(graph.root, *parts))

    def given_to(loaded) -> SharedSettings | None:
        return next((source for source in loaded.shared_settings if os.path.realpath(source.path) == target), None)

    edited = load_session(edit.session_file, reader=reader, allow_path_placeholders=True)
    shared = given_to(edited)
    if shared is None:
        raise refused(f"{change.file}: this session does not get its {SESSION_CONFIG_KEY} from it, "
                      "nor any other session setting")
    sessions = dict.fromkeys([edit.session_file, *graph.affected_by(target, (SESSION,))])
    would_write: dict[str, bytes] = {}
    before: dict[str, dict] = {}
    for session in sessions:
        loaded = edited if session == edit.session_file else load_session(
            session, reader=reader, allow_path_placeholders=True)
        if given_to(loaded) is None:
            continue
        writer, document = writing.round_trip((reader.read(session) or b"").decode("utf-8"))
        own = document[SESSIONS_KEY][0] if loaded.wrapped else document
        settings = {key: loaded.session[key] for key in shared.keys}
        for leaf in _leaves(settings):
            writing.set_in(own, leaf, settings)
        would_write[session] = writing.dumped(writer, document)
        before[session] = loaded.session
    writer, document = writing.round_trip((reader.read(shared.path) or b"").decode("utf-8"))
    for key in shared.keys:
        del document[key]
    would_write[shared.path] = writing.dumped(writer, document)

    pending = PendingFiles(reader, would_write)
    for session, values in before.items():
        try:
            after = load_session(session, reader=pending, allow_path_placeholders=True)
        except ConfigFileError as error:
            raise refused(f"{session} would not load: {error}") from None
        if after.session != values or given_to(after) is not None:
            raise refused(f"{session} would not get the same settings from its own file; nothing was written")
    shared_with = tuple(session for session in before if session != edit.session_file)
    started = {source.path for source in edit.sources}
    planned = {file: hashlib.sha256(reader.read(file) or b"").hexdigest()
               for file in would_write if file not in started}
    return PlacedChange(index, change, shared.path, shared_with), would_write, planned


def _include_item(file: str, components: Sequence[str] | None) -> Any:
    """An `includes` item naming `file`: its path, or `{file, components}`."""
    from naavik.config_files.loading import INCLUDE_COMPONENTS_KEY, INCLUDE_FILE_KEY

    return file if components is None else {INCLUDE_FILE_KEY: file, INCLUDE_COMPONENTS_KEY: list(components)}


def _affected_sessions(edit: SessionEdit, would_write: Mapping[str, bytes], graph) -> list[str]:
    """The edited session, then every other session a written file reaches."""
    others = {path for file in would_write for path in graph.affected_by(file, (SESSION,))
              if path != edit.session_file}
    return [edit.session_file, *sorted(others)]


def _loaded(sessions: Sequence[str], would_write: Mapping[str, bytes],
            reader) -> tuple[dict[str, Any], dict[str, tuple[str, ...]]]:
    """Each session's config with the plan applied, and why each other one
    would not load."""
    pending = PendingFiles(reader, would_write)
    loaded: dict[str, Any] = {}
    failed: dict[str, tuple[str, ...]] = {}
    for session in sessions:
        try:
            loaded[session] = load_session(session, reader=pending, allow_path_placeholders=True).session
        except ConfigFileError as error:
            failed[session] = (str(error),)
    return loaded, failed


def _checks(sessions: Sequence[str], would_write: Mapping[str, bytes], reader,
            check_sessions: SessionsCheck, read=None) -> dict[str, tuple[str, ...]]:
    """Each session's problems with the plan applied: why it would not load,
    or what its check says (`read`: what `_loaded` found of them)."""
    loaded, failed = read if read is not None else _loaded(sessions, would_write, reader)
    checks = dict(failed)
    found = check_sessions(loaded) if loaded else {}
    for session in sessions:
        if session not in checks:
            checks[session] = tuple(found[session])
    return {session: checks[session] for session in sessions}


@dataclass(frozen=True)
class _Move:
    """A change that is no `SessionChange`, placed:
    the entry's keys (an include's: `includes` and the file), and what it
    writes."""

    placed: PlacedChange
    entry_path: tuple[str, ...]
    #: ShareComponent: the new fragment's text, and its name as the session includes it;
    #: IncludeShared: that item alone (a path, or `{file, components}`).
    fragment_text: bytes | None = None
    include: Any = None
    #: StopTakingComponent: the entry as the session gets it, and each
    #: `includes` item (as written: a path, or a `{file, components}` mapping) replaced by
    #: another, or dropped (None).
    value: Any = None
    replaced_includes: tuple[tuple[Any, Any], ...] = ()
    #: DropSessionChanges: the entry leaves the session's own file, nothing in its place.
    dropped: bool = False


def _own_part(file: str, reader) -> Any:
    from naavik.config_files.edits import _session_part

    return _session_part(reader.read(file) or b"")


def _place_move(edit: SessionEdit, index: int, change, resolved, graph, reader) -> _Move:
    """Where a change that is no `SessionChange` writes, or why it cannot
    (`_Refused`)."""
    import posixpath

    from naavik.config_files.campaigns import campaign_folder, campaign_of
    from naavik.config_files import writing
    from naavik.config_files.edits import _at, _has, _leaves, _taken_parts, narrowed_includes
    from naavik.config_files.loading import (
        INCLUDE_COMPONENTS_KEY,
        INCLUDE_FILE_KEY,
        INCLUDES_KEY,
        SESSIONS_KEY,
        taken_entries,
    )
    from naavik.config_files.new_files import project_layout

    where = Location(path=("changes", Item(index)))

    def refused(message: str) -> _Refused:
        return _Refused(Problem(f"changes[{index}]: {message}", ProblemKind.INVALID_VALUE, where))

    if not isinstance(change, (ShareComponent, IncludeShared, StopTakingComponent, DropSessionChanges)):
        raise refused("a change is a SessionChange, ShareComponent, StopTakingComponent, "
                      "DropSessionChanges or IncludeShared; "
                      f"got {change!r}")
    if isinstance(change, IncludeShared):
        return _place_include(edit, index, change, resolved, graph, reader, refused)
    entry_path = framework.find_entry_path(resolved.session, change.entry)
    if entry_path is None:
        raise refused(f"the session lists no component {change.entry!r}")
    top = _file_top(reader.read(edit.session_file) or b"")
    if isinstance(top, Mapping) and isinstance(top.get(SESSIONS_KEY), list):
        raise refused(f"{edit.session_file} is written in the earlier form (`sessions: [entry]`); "
                      "save it once in the current form first")
    # Read again for what each included file gives (an item may take only some of a file).
    sources = load_session(edit.session_file, reader=reader, allow_path_placeholders=True).sources
    parts = _taken_parts(sources, {source.path: reader.read(source.path) or b"" for source in sources})
    included = [source.path for source in sources[1:] if _has(parts[source.path], entry_path)]
    own = _own_part(edit.session_file, reader)

    if isinstance(change, StopTakingComponent):
        if not included:
            raise refused(f"{change.entry} is set by this session's own file only already")
        written = top.get(INCLUDES_KEY) if isinstance(top, Mapping) else None
        try:
            replaced = narrowed_includes(written, edit.session_file, change.entry, tuple(entry_path), reader)
        except ValueError as error:
            raise refused(str(error)) from None
        return _Move(PlacedChange(index, change, edit.session_file, ()), tuple(entry_path),
                     value=_at(resolved.session, entry_path), replaced_includes=tuple(replaced))

    if isinstance(change, DropSessionChanges):
        if not included:
            raise refused(f"{change.entry} is set by this session's own file only: no shared file gives it")
        if not _has(own, entry_path):
            raise refused(f"this session's own file sets nothing of {change.entry}: it is as its shared file gives it")
        return _Move(PlacedChange(index, change, edit.session_file, ()), tuple(entry_path), dropped=True)

    if change.level not in SHARING_LEVELS:
        raise refused(f"level must be one of {', '.join(SHARING_LEVELS)}; got {change.level!r}")
    if included:
        raise refused(f"{change.entry} is set (in part) by {', '.join(included)}, which this session "
                      "includes; share it where it is set, or copy it into this session first")
    if not _has(own, entry_path):
        raise refused(f"{change.entry} is not set by this session's own file")
    name = change.fragment or f"{change.entry}.yaml"
    parts = name.split("/")
    if name.startswith("/") or any(part in ("", ".", "..") for part in parts):
        raise refused(f"a fragment's name is a file name inside shared-components/, with '/' between "
                      f"folders; got {name!r}")
    if not name.endswith((".yaml", ".yml")):
        name += ".yaml"
    layout = project_layout(graph.root)
    relative = os.path.relpath(os.path.realpath(edit.session_file), graph.root).replace(os.sep, "/")
    if change.level == SHARED_IN_CAMPAIGN:
        campaign = campaign_of(relative, layout)
        if campaign is None:
            raise refused(f"{relative} is in no campaign; share it in the repository instead")
        folder = posixpath.join(campaign_folder(layout, campaign), layout.shared_components)
    else:
        folder = layout.shared_components
    target = os.path.join(graph.root, folder, *name.split("/"))
    if os.path.exists(target):
        raise refused(f"{posixpath.join(folder, name)} exists already; a shared fragment is never "
                      "written over (name another with `fragment`)")

    value = _at(own, entry_path)
    nested: Any = value
    for key in reversed(entry_path):
        nested = {key: nested}
    include = os.path.relpath(target, os.path.dirname(os.path.realpath(edit.session_file))).replace(os.sep, "/")
    return _Move(PlacedChange(index, change, target, ()), tuple(entry_path),
                 fragment_text=writing.mapping_text(nested), include=include)


def _place_include(edit: SessionEdit, index: int, change: IncludeShared, resolved, graph, reader,
                   refused: Callable[[str], _Refused]) -> _Move:
    """Where an `IncludeShared` writes (the session's own file), or why it
    cannot (`_Refused`)."""
    import posixpath

    from naavik.config_files.campaigns import campaign_folder, campaign_of
    from naavik.config_files.edits import session_components
    from naavik.config_files.new_files import project_layout

    name = change.file
    parts = name.split("/")
    if name.startswith("/") or any(part in ("", ".", "..") for part in parts):
        raise refused(f"a shared file is named by its path from the repository's root, with '/' between "
                      f"folders; got {name!r}")
    layout = project_layout(graph.root)
    relative = os.path.relpath(os.path.realpath(edit.session_file), graph.root).replace(os.sep, "/")
    campaign = campaign_of(relative, layout)
    folders = [layout.shared_components] + (
        [posixpath.join(campaign_folder(layout, campaign), layout.shared_components)] if campaign else [])
    if not any(name.startswith(folder.rstrip("/") + "/") for folder in folders):
        raise refused(f"{name} is not a shared component file this session may include: one in "
                      f"{' or '.join(folder.rstrip('/') + '/' for folder in folders)}")
    target = os.path.join(graph.root, *parts)
    if not os.path.isfile(target):
        raise refused(f"{name} does not exist")
    # Read again: which files the session takes whole (an item may take only some of a file).
    sources = load_session(edit.session_file, reader=reader, allow_path_placeholders=True).sources
    whole = {os.path.realpath(source.path) for source in sources if source.components is None}
    if change.components is None and os.path.realpath(target) in {os.path.realpath(source.path)
                                                                   for source in sources}:
        raise refused(f"the session includes {name} already")
    if os.path.realpath(target) in whole:
        raise refused(f"the session includes {name} already, all of it")
    try:
        shared = load_session(target, reader=reader, allow_path_placeholders=True).session
    except ConfigFileError as error:
        raise refused(f"{name} does not load: {error}") from None
    listed = [component.instance for component in session_components(shared)]
    if change.components is not None:
        unknown = [component for component in change.components if component not in listed]
        if unknown:
            raise refused(f"{name} lists no component {', '.join(unknown)} (it lists: {', '.join(listed) or 'none'})")
    chosen = listed if change.components is None else list(change.components)
    clashes = [instance for instance in chosen if framework.find_entry_path(resolved.session, instance) is not None]
    if clashes:
        raise refused(f"{name} sets {', '.join(clashes)}, which the session sets already; remove "
                      f"{'it' if len(clashes) == 1 else 'them'} from the session first")
    include = os.path.relpath(target, os.path.dirname(os.path.realpath(edit.session_file))).replace(os.sep, "/")
    return _Move(PlacedChange(index, change, edit.session_file, ()), ("includes", include),
                 include=_include_item(include, change.components))


def _without_entry(values: Mapping, entry_path: Sequence[str]) -> dict:
    """`values` without the entry at `entry_path` (a group left empty goes too)."""
    import copy

    rest = copy.deepcopy(dict(values))
    holder = rest
    for key in entry_path[:-1]:
        holder = holder[key]
    del holder[entry_path[-1]]
    if len(entry_path) > 1 and not rest[entry_path[0]]:
        del rest[entry_path[0]]
    return rest


def _file_top(data: bytes) -> Any:
    from naavik.config_files.loading import read_yaml

    return read_yaml(data.decode("utf-8")) or {}


def _moves_overlapping(edit: SessionEdit, moves: Sequence[_Move], resolved) -> list[Problem]:
    """A moved entry is moved by no other change and changed by no override
    of the same edit (save one, then the other); no two moves write one
    fragment."""
    problems = []
    seen: dict[tuple, int] = {}
    targets: dict[str, int] = {}
    for move in moves:
        index = move.placed.index
        where = Location(path=("changes", Item(index)))
        if move.entry_path in seen:
            change = move.placed.change
            what = f"includes {change.file}" if isinstance(change, IncludeShared) else f"moves {change.entry}"
            problems.append(Problem(f"changes[{index}]: changes[{seen[move.entry_path]}] {what} already",
                                    ProblemKind.INVALID_VALUE, where))
        seen.setdefault(move.entry_path, index)
        if move.fragment_text is not None:
            if move.placed.file in targets:
                problems.append(Problem(f"changes[{index}]: changes[{targets[move.placed.file]}] writes "
                                        f"{move.placed.file} already", ProblemKind.INVALID_VALUE, where))
            targets.setdefault(move.placed.file, index)
    for index, change in enumerate(edit.changes):
        if not isinstance(change, SessionChange):
            continue
        if change.override.get("remove") is True and "path" not in change.override:
            concrete = framework.find_entry_path(resolved.session, change.override.get("component"))
        else:
            target, _ = addresses.parse_address(change.override, "")
            concrete = None if target is None else addresses.concrete_path(resolved.session, target)
        for path, moved in seen.items():
            if concrete is not None and (tuple(concrete[:len(path)]) == path or path[:len(concrete)] == tuple(concrete)):
                problems.append(Problem(
                    f"changes[{index}] changes {'.'.join(map(str, concrete))}, which changes[{moved}] moves; "
                    "save the move and the change one after the other", ProblemKind.INVALID_VALUE,
                    Location(path=("changes", Item(index)))))
    return problems


def _moved(edit: SessionEdit, moves: Sequence[_Move], would_write: Mapping[str, bytes], reader) -> dict[str, bytes]:
    """The session file with every move made (on top of what the plan
    writes there already), and each new fragment."""
    from naavik.config_files import writing
    from naavik.config_files.edits import replace_includes
    from naavik.config_files.loading import INCLUDES_KEY

    session = edit.session_file
    text = would_write[session] if session in would_write else (reader.read(session) or b"")
    writer, document = writing.round_trip(text.decode("utf-8"))
    files: dict[str, bytes] = {}
    def include(name: Any) -> None:
        includes = document.get(INCLUDES_KEY)
        if isinstance(includes, list):
            includes.append(name)
        else:
            document.insert(0, INCLUDES_KEY, [name])

    for move in moves:
        if move.fragment_text is not None or move.dropped:
            writing.remove_in(document, move.entry_path)
            if len(move.entry_path) > 1 and not document[move.entry_path[0]]:
                del document[move.entry_path[0]]           # a group left empty
            if move.dropped:
                continue
            files[move.placed.file] = move.fragment_text
            include(move.include)
        elif move.include is not None:      # a shared file included
            include(move.include)
        else:
            nested: Any = move.value
            for key in reversed(move.entry_path):
                nested = {key: nested}
            writing.set_in(document, move.entry_path, nested)
            replace_includes(document, move.replaced_includes)
    files[session] = writing.dumped(writer, document)
    return files

