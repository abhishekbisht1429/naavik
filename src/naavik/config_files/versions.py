"""Config versions: the saves of config files made through naavik, kept as
versions in the checkout's version history (`naavik.version_tree`), with
undo, redo and restore.

Two kinds of history per checkout: `SESSION_CONFIGS` (session files and the
shared component files they include -- one canvas save may write both, and
is one version) and `MISSION_FILES`. A save is recorded by the function
that writes it, given a `History` by its caller (the bridge, a CLI
command): `recording` records what the files hold first (an outside change,
when something else changed them since), then lets the save write, then
records what it wrote. Undoing, redoing and restoring write files back the
same all-or-nothing way (`writing.replace_files`) and are versions too.

A save that renames or moves files records each move on its version
(`recording(moved=)`); undoing it records the moves reversed, redoing it
the same moves. `file_now` follows a launch's file through them: the one
place a launched file's path becomes the file it is now.
"""

from __future__ import annotations

import contextlib
import hashlib
import logging
import os
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Callable, Iterable, Iterator, Sequence

from naavik.launcher.errors import HpcError, Location, NotFound, PlanError, Problem, ProblemKind
from naavik.version_tree import (
    FileChange,
    Move,
    UnknownVersion,
    Version,
    VersionTree,
    VersionTreeError,
)

#: Session files and the shared component files they include.
SESSION_CONFIGS = "session-configs"
#: Mission files (and a campaign file a new mission's campaign needs).
MISSION_FILES = "mission-files"
KINDS = (SESSION_CONFIGS, MISSION_FILES)

#: The origins of versions this module records itself.
UNDO, REDO, RESTORE = "undo", "redo", "restore"

_log = logging.getLogger(__name__)


class HistoryUnavailable(HpcError):
    """The version history cannot record a save, so nothing was written (a
    save without history is the caller's explicit choice, `History.record`)."""


class NothingToUndoOrRedo(HpcError):
    """The history of a file has nothing to undo (or redo) now."""


class ChangedSince(PlanError):
    """A file an undo, redo or restore would write has changed since the
    version it is about; nothing was written."""


@dataclass
class History:
    """How one save is recorded, and (after it) what was recorded.

    `origin` says who saved (e.g. "canvas", "editor"); `summary` what (empty:
    the save says it). `record` False saves without history. After the save,
    `version` is what was recorded (None: nothing recorded, or nothing
    changed) and `problem` why recording after the write failed (the files
    are written; the next save records them)."""

    origin: str
    summary: str = ""
    record: bool = True
    version: Version | None = None
    problem: str | None = None


@dataclass(frozen=True)
class UndoState:
    """What undo and redo of a file would do now: the version each is about
    (None: nothing), the outside change undo stops at, if any, and whether
    the file was changed outside naavik since its newest version (then undo
    will stop there once that change is recorded)."""

    undo: Version | None
    redo: Version | None
    barrier: Version | None
    changed_outside: bool = False


def _kind(kind: str) -> str:
    if kind not in KINDS:
        raise PlanError([Problem(f"no config version history {kind!r}; the histories are {', '.join(KINDS)}",
                                 ProblemKind.INVALID_VALUE)])
    return kind


def tree_of(root: str | os.PathLike, kind: str) -> VersionTree:
    """The `kind` history of the checkout at `root`."""
    return VersionTree.of(_kind(kind), os.path.realpath(root))


def _relative(root: str | os.PathLike, file: str | os.PathLike) -> str:
    base = os.path.realpath(root)
    path = os.path.realpath(os.path.join(base, file))
    relative = os.path.relpath(path, base)
    if relative == os.curdir or relative.split(os.sep)[0] == os.pardir:
        raise PlanError([Problem(f"{file} is not a file of the repository at {base}", ProblemKind.INVALID_VALUE,
                                 Location(file=str(file)))])
    return relative.replace(os.sep, "/")


def _on_disk(root: str | os.PathLike, paths: Iterable[str]) -> dict[str, bytes | None]:
    found = {}
    for path in paths:
        target = os.path.join(os.path.realpath(root), path)
        found[path] = Path(target).read_bytes() if os.path.isfile(target) else None
    return found


@contextlib.contextmanager
def _history_of(tree: VersionTree, what: str) -> Iterator[None]:
    """The tree's own refusals said as this module's."""
    try:
        yield
    except UnknownVersion as error:
        raise NotFound(str(error)) from error
    except VersionTreeError as error:
        raise HistoryUnavailable(f"{what}: the version history cannot be used", [str(error)]) from error


@contextlib.contextmanager
def recording(root: str | os.PathLike, kind: str, files: Iterable[str | os.PathLike],
              history: History | None, *, summary: str = "",
              about: Iterable[str | os.PathLike] | None = None, moved: Sequence[Move] = (),
              also_about: Iterable[str] = ()) -> Iterator[None]:
    """Record a save of `files` (paths in the repository at `root`) that
    the body writes: what they hold first (an outside change, if they
    differ from the history), then -- once the body has written -- what they
    hold then, as `history` says (`summary` when it says none), about the
    files in `about` (None: the files written; undo of a file follows the
    versions about it -- a canvas's save is about its session), with the
    paths it `moved` (a rename or move: `Move`s of paths in the repository;
    launches made from a moved file follow it, `file_now`), and also about
    `also_about`: names that are no files (a deletion's). Nothing is
    recorded for `history` None or not recording. The history is held for
    one writer throughout. Refused (`HistoryUnavailable`) before anything is
    written when the first recording fails."""
    if history is None or not history.record:
        yield
        return
    tree = tree_of(root, kind)
    paths = [_relative(root, file) for file in files]
    named = None if about is None else [_relative(root, file) for file in about]
    if also_about := list(also_about):
        named = [*(paths if named is None else named), *also_about]
    moves = [Move(_relative(root, move.from_path), _relative(root, move.to_path)) for move in moved]
    with contextlib.ExitStack() as held:
        with _history_of(tree, "Nothing was saved"):
            held.enter_context(tree.writing())
            tree.record_found(_on_disk(root, paths))
        yield
        try:
            history.version = tree.record(_on_disk(root, paths), origin=history.origin,
                                          summary=history.summary or summary or history.origin, about=named,
                                          moved=moves)
        except VersionTreeError as error:
            history.problem = f"Saved, but the version history did not record it: {error}"


def history(root: str | os.PathLike, kind: str, *, file: str | None = None, limit: int = 100,
            before: str | None = None) -> list[Version]:
    """The versions of the `kind` history, newest first: those writing
    `file` when given, at most `limit`, older than `before` when given."""
    tree = tree_of(root, kind)
    with _history_of(tree, "The history cannot be read"):
        return tree.versions(paths=None if file is None else [_relative(root, file)], limit=limit, before=before)


def difference(root: str | os.PathLike, kind: str, version: str, *, to: str | None = None,
               file: str | None = None) -> list[FileChange]:
    """How `to` (a version; None: the files as they are now) differs from
    `version`, for `file` when given, else the files `version` or `to` wrote
    (a version's own change: `version` its parent, `to` itself)."""
    tree = tree_of(root, kind)
    with _history_of(tree, "The difference cannot be read"):
        if file is not None:
            paths = [_relative(root, file)]
        else:
            written = tree.version(version).files + (tree.version(to).files if to is not None else ())
            paths = list(dict.fromkeys(written))
        if to is not None:
            return tree.difference(version, to, paths)
        return tree.difference_to(version, _on_disk(root, paths))


def content(root: str | os.PathLike, kind: str, version: str, file: str) -> bytes | None:
    """`file` as `version` has it; None when it did not exist then."""
    tree = tree_of(root, kind)
    with _history_of(tree, "The history cannot be read"):
        return tree.content(version, _relative(root, file))


def undo_state(root: str | os.PathLike, kind: str, file: str) -> UndoState:
    """What undo and redo of `file` would do now."""
    tree = tree_of(root, kind)
    path = _relative(root, file)
    with _history_of(tree, "The history cannot be read"):
        steps = tree.steps([path])
        newest = tree.versions(paths=[path], limit=1)
        changed = bool(newest) and tree.content(newest[0].id, path) != _on_disk(root, [path])[path]
    return UndoState(undo=steps.undo and steps.undo.version, redo=steps.redo and steps.redo.version,
                     barrier=steps.barrier, changed_outside=changed)


def _sha256(data: bytes | None) -> str | None:
    return None if data is None else hashlib.sha256(data).hexdigest()


def _changed_since(tree: VersionTree, root, version: Version, expected: dict[str, bytes | None]) -> None:
    now = _on_disk(root, expected)
    changed = [path for path, data in expected.items() if now[path] != data]
    if not changed:
        return
    problems = []
    for path in changed:
        newest = tree.versions(paths=[path], limit=1)
        by = (f"by {newest[0].origin}: {newest[0].summary}" if newest and newest[0].id != version.id
              and tree.content(newest[0].id, path) == now[path] else "outside naavik")
        problems.append(Problem(f"{path} has changed since “{version.summary}” ({by}); open its history to "
                                "restore a version", ProblemKind.CONFLICT, Location(file=path)))
    raise ChangedSince(problems)


def _written_back(root, contents: dict[str, bytes | None], may_write: Callable[[str], None] | None) -> None:
    from naavik.config_files import writing

    base = os.path.realpath(root)
    targets = {os.path.join(base, path): data for path, data in contents.items()}
    if may_write is not None:
        for target in targets:
            may_write(target)
    now = _on_disk(root, contents)
    made: list[str] = []
    try:
        for target, data in targets.items():
            if data is not None and not os.path.exists(target):
                made[:0] = writing.make_folders(os.path.dirname(target))
        writing.replace_files({target: (data, _sha256(now[path]))
                               for (target, data), path in zip(targets.items(), contents)})
    except BaseException:
        writing.remove_empty_folders(made)
        raise


def _stepped(root, kind: str, file: str, which: str, may_write) -> Version:
    tree = tree_of(root, kind)
    path = _relative(root, file)
    with _history_of(tree, "Nothing was undone" if which == UNDO else "Nothing was redone"):
        with tree.writing():
            # An edit made elsewhere since is recorded first: undo stops at it.
            tree.record_found(_on_disk(root, [path]))
            steps = tree.steps([path])
            step = steps.undo if which == UNDO else steps.redo
            if step is None:
                reason = ""
                if which == UNDO and steps.barrier is not None:
                    reason = (f": it was changed outside naavik ({_when(steps.barrier.time)}); restore an "
                              "earlier version from its history")
                raise NothingToUndoOrRedo(f"Nothing to {which} for {path}{reason}")
            _changed_since(tree, root, step.version, step.expected)
            _written_back(root, step.contents, may_write)
            # Undone, a rename takes its file back; redone, it moves it again.
            moved = ([Move(move.to_path, move.from_path) for move in reversed(step.version.moved)]
                     if which == UNDO else list(step.version.moved))
            recorded = tree.record(step.contents, origin=which, summary=f"{which}: {step.version.summary}",
                                   about=step.version.about, moved=moved,
                                   **{"undoes" if which == UNDO else "redoes": step.version.id})
    if recorded is None:        # it brought back what was there: nothing to record
        raise NothingToUndoOrRedo(f"Nothing to {which} for {path}: the files already hold what it would write")
    return recorded


def _when(time: datetime) -> str:
    return time.astimezone().strftime("%Y-%m-%d %H:%M")


def undo(root: str | os.PathLike, kind: str, file: str, *,
         may_write: Callable[[str], None] | None = None) -> Version:
    """Undo the newest change of `file` its history can undo: every file
    that change wrote goes back to what it was before (refused,
    `ChangedSince`, when one has changed since; `NothingToUndoOrRedo` when
    there is nothing). `may_write(path)` raises for a file the caller may
    not write. Returns the version recording it."""
    return _stepped(root, kind, file, UNDO, may_write)


def redo(root: str | os.PathLike, kind: str, file: str, *,
         may_write: Callable[[str], None] | None = None) -> Version:
    """Redo the newest undone change of `file`, as `undo` says."""
    return _stepped(root, kind, file, REDO, may_write)


def restore(root: str | os.PathLike, kind: str, version: str, *, files: Sequence[str] | None = None,
            may_write: Callable[[str], None] | None = None, summary: str | None = None,
            also_about: Iterable[str] = ()) -> Version | None:
    """Write `files` (default: those `version` wrote) back as `version`
    has them, after recording what they hold now; returns the version
    recording it (None: they already were), with `summary` (None: "restore:
    <the version's summary>"), about the files written and `also_about`
    (names that are no files: a deletion's)."""
    tree = tree_of(root, kind)
    with _history_of(tree, "Nothing was restored"):
        with tree.writing():
            restored = tree.version(version)
            paths = [_relative(root, file) for file in files] if files is not None else list(restored.files)
            tree.record_found(_on_disk(root, paths))
            contents = tree.contents(restored.id, paths)
            _written_back(root, contents, may_write)
            return tree.record(contents, origin=RESTORE, summary=summary or f"restore: {restored.summary}",
                               about=[*contents, *extra] if (extra := list(also_about)) else None,
                               restores=restored.id)


def moves(root: str | os.PathLike) -> list[tuple[datetime, Move]]:
    """Every rename and move recorded in the histories of the checkout at
    `root` (every kind), with when, oldest first."""
    found = []
    for kind in KINDS:
        tree = tree_of(root, kind)
        with _history_of(tree, "The moves of files cannot be read"):
            found.extend((version.time, move) for version, move in tree.moves())
    return sorted(found, key=lambda item: item[0])


def file_now(root: str | os.PathLike, path: str, *, since: datetime | None,
             moves: Sequence[tuple[datetime, Move]] | None = None) -> str | None:
    """Where the file at `path` (from the root of the checkout at `root`)
    when something was made from it at `since` (None: not known) is now:
    the moves recorded since (`moves`, as `moves(root)` gives them; None:
    read here) are followed from `path` in order, through renames, undos and
    redos. The end of that chain when it is a file; else `path` when it is
    one (a branch where it was never moved); else None (gone)."""
    found = _all_moves(root) if moves is None else moves
    start = None if since is None else since.replace(microsecond=0)
    current = path
    for time, move in found:
        if (start is None or time >= start) and move.from_path == current:
            current = move.to_path
    base = os.path.realpath(root)
    for candidate in dict.fromkeys((current, path)):
        if os.path.isfile(os.path.join(base, candidate)):
            return candidate
    return None


_all_moves = moves


class FilesNow:
    """Where launched files are now (`file_now`), reading each checkout's
    moves once: one for each listing of launches."""

    def __init__(self) -> None:
        self._moves: dict[str, list[tuple[datetime, Move]]] = {}

    def file_now(self, root: str | os.PathLike, path: str, *, since: datetime | None) -> str | None:
        """`file_now` of `path` in the checkout at `root`. When the moves
        cannot be read (no history there), none are followed, and that is
        logged as a warning: launches stay under the files they were made from."""
        key = os.path.realpath(root)
        if key not in self._moves:
            try:
                self._moves[key] = moves(key)
            except (HistoryUnavailable, NotFound) as error:
                _log.warning("%s: launches are listed under the files they were made from, as the renames "
                             "and moves of files cannot be read: %s", key, error)
                self._moves[key] = []
        return file_now(key, path, since=since, moves=self._moves[key])


def tidy(root: str | os.PathLike) -> None:
    """Tidy every history of the checkout at `root` (Git's packing, which
    never runs on its own while saving); run away from any save's path."""
    for kind in KINDS:
        tree = tree_of(root, kind)
        with _history_of(tree, "The history cannot be tidied"):
            tree.tidy()


__all__ = ["ChangedSince", "FilesNow", "History", "HistoryUnavailable", "KINDS", "MISSION_FILES", "Move",
           "NothingToUndoOrRedo", "REDO", "RESTORE", "SESSION_CONFIGS", "UNDO", "UndoState", "content", "difference",
           "file_now", "history", "moves", "recording", "redo", "restore", "tidy", "tree_of", "undo", "undo_state"]
