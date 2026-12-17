"""`VersionTree`: the rules of a version history, written once on the
operations of a store (`store.VersionStore`), whichever keeps the versions."""

from __future__ import annotations

import os
import re
from contextlib import AbstractContextManager
from datetime import datetime
from typing import Mapping, Sequence

from naavik.version_tree.git_store import GitVersionStore
from naavik.version_tree.store import VersionStore
from naavik.version_tree.values import (
    FIRST_RECORDED,
    OUTSIDE_CHANGE,
    FileChange,
    Move,
    Step,
    Steps,
    UnknownVersion,
    Version,
    VersionFacts,
    VersionTreeError,
    checked_path,
    text_difference,
)

_KIND = re.compile(r"[a-z0-9][a-z0-9-]*")
#: The name callers from before the store seam used for the newest version.
_NEWEST = "HEAD"


class VersionTree:
    """The recorded versions of one kind and subject."""

    def __init__(self, store: VersionStore):
        #: Where the versions are kept.
        self.store = store
        self.kind = store.kind
        self.subject = store.subject

    @classmethod
    def of(cls, kind: str, subject: str | os.PathLike, *,
           store_type: type[VersionStore] = GitVersionStore) -> "VersionTree":
        """The tree of `kind` (lowercase letters, digits and dashes) for
        `subject`, kept by a store of `store_type` (naavik's own Git store
        unless another is given); the store is made when it first records."""
        if not _KIND.fullmatch(kind):
            raise VersionTreeError(f"{kind!r} is not a version tree kind (lowercase letters, digits, dashes)")
        return cls(store_type.of(kind, str(subject)))

    # -- writing -----------------------------------------------------------

    def writing(self) -> AbstractContextManager[None]:
        """Hold the store for one writer: across processes and threads, and
        nested within this one (a caller recording, writing elsewhere and
        recording again keeps it throughout)."""
        return self.store.writing()

    def record(self, contents: Mapping[str, bytes | None], *, origin: str, summary: str,
               about: Sequence[str] | None = None, undoes: str | None = None, redoes: str | None = None,
               restores: str | None = None, moved: Sequence[Move] = ()) -> Version | None:
        """Record `contents` (None: the path is removed) as a new version,
        about `about` (None: the paths it writes; each a line of text), that
        `moved` these paths (in order; e.g. a rename writing the new path and
        removing the old); None when the contents are what the latest
        version already has and nothing moved."""
        named = {checked_path(path): data for path, data in contents.items()}
        moves = tuple(Move(checked_path(move.from_path), checked_path(move.to_path)) for move in moved)
        if any(move.from_path == move.to_path for move in moves):
            raise VersionTreeError("a move takes a path to another one")
        if not origin.strip() or "\n" in origin:
            raise VersionTreeError("a version's origin is one line of text")
        about = tuple(named) if about is None else tuple(about)
        if any(not name.strip() or any(ord(c) < 32 for c in name) for name in about):
            raise VersionTreeError("what a version is about is named by lines of text")
        with self.writing():
            if not named and not moves:
                return None
            latest = self.latest()
            before = self.store.contents(latest.id, list(named)) if latest is not None and named else {}
            changes = {path: data for path, data in named.items() if before.get(path) != data}
            if not changes and not moves:
                return None
            facts = VersionFacts(
                origin=origin.strip(), summary=" ".join(summary.split()) or origin.strip(),
                about=tuple(dict.fromkeys(name.strip() for name in about)),
                undoes=self._named(undoes), redoes=self._named(redoes), restores=self._named(restores),
                moved=moves)
            return self.store.add(changes, facts)

    def _named(self, version_id: str | None) -> str | None:
        """The ID of a version a new one names (undoes, redoes, restores),
        as the store gave it; `UnknownVersion` when there is none."""
        return None if version_id is None else self.version(version_id).id

    def record_found(self, contents: Mapping[str, bytes | None],
                     summary: str = "changed outside naavik") -> Version | None:
        """Record `contents` as found: paths never recorded before as
        `FIRST_RECORDED` (about nothing), the others that differ as an
        `OUTSIDE_CHANGE`. Returns the outside change; None when there is none."""
        with self.writing():
            latest = self.latest()
            known = {path: data for path, data in contents.items()
                     if latest is not None and self._recorded(latest.id, path)}
            first = {path: data for path, data in contents.items() if path not in known and data is not None}
            if first:
                self.record(first, origin=FIRST_RECORDED, summary="recorded as found", about=())
            return self.record(known, origin=OUTSIDE_CHANGE, summary=summary) if known else None

    def _recorded(self, version_id: str, path: str) -> bool:
        """Whether `path` was ever recorded up to `version_id` (it may be removed since)."""
        return bool(self.store.log(limit=1, start=version_id, paths=[checked_path(path)]))

    def tidy(self) -> None:
        """Keep the store small; every version is kept."""
        self.store.tidy()

    # -- reading -----------------------------------------------------------

    def latest(self) -> Version | None:
        """The newest version, if any."""
        found = self.store.log(limit=1)
        return found[0] if found else None

    def _id(self, version_id: str) -> str:
        if version_id == _NEWEST:
            latest = self.latest()
            if latest is None:
                raise UnknownVersion(f"no version {version_id!r} in this history (nothing recorded yet)")
            return latest.id
        return version_id

    def version(self, version_id: str) -> Version:
        """The version of `version_id` (also "HEAD": the newest)."""
        return self.store.version(self._id(version_id))

    def versions(self, *, paths: Sequence[str] | None = None, limit: int = 100,
                 before: str | None = None) -> list[Version]:
        """Versions, newest first: at most `limit`, older than `before` when
        given, and only those writing one of `paths` when given."""
        if limit < 1:
            raise VersionTreeError("a page of versions holds at least one")
        selection = [checked_path(path) for path in paths] if paths else None
        if before is None:
            return self.store.log(limit=limit, paths=selection)
        older = self.version(before).parent
        return [] if older is None else self.store.log(limit=limit, start=older, paths=selection)

    def content(self, version_id: str, path: str) -> bytes | None:
        """`path` as `version_id` has it; None when it is not there."""
        return self.contents(version_id, [path])[path]

    def contents(self, version_id: str, paths: Sequence[str]) -> dict[str, bytes | None]:
        """Each of `paths` as `version_id` has it (None: not there)."""
        named = {path: checked_path(path) for path in paths}
        found = self.store.contents(self._id(version_id), list(dict.fromkeys(named.values())))
        return {path: found[stored] for path, stored in named.items()}

    def difference(self, before: str, after: str, paths: Sequence[str] | None = None) -> list[FileChange]:
        """How `after` differs from `before`, path by path (only `paths`
        when given)."""
        old, new = self.version(before).id, self.version(after).id
        changed = self.store.changed_paths(old, new, [checked_path(path) for path in paths] if paths else None)
        then, now = self.store.contents(old, changed), self.store.contents(new, changed)
        return [text_difference(path, then[path], now[path], old[:8], new[:8]) for path in changed]

    def difference_to(self, version_id: str, contents: Mapping[str, bytes | None]) -> list[FileChange]:
        """How `contents` (e.g. files as they are now) differ from
        `version_id`, for each path whose content differs."""
        version = self.version(version_id).id
        then = self.contents(version, list(contents))
        return [text_difference(path, then[path], now, version[:8], "now")
                for path, now in contents.items() if then[path] != now]

    def moves(self, *, since: datetime | None = None) -> list[tuple[Version, Move]]:
        """Every path moved, with the version that moved it, oldest first:
        only those recorded at or after `since` when given (to the second:
        a store may keep times no finer)."""
        start = None if since is None else since.replace(microsecond=0)
        return [(version, move) for version in reversed(self.store.log(with_moves=True))
                if start is None or version.time >= start for move in version.moved]

    def about(self, names: Sequence[str]) -> list[Version]:
        """The versions about any of `names`, newest first."""
        return self.store.log(about=list(dict.fromkeys(names)))

    def steps(self, about: Sequence[str]) -> Steps:
        """What undo and redo would do for what is `about` these names, read
        from the versions about them, oldest first: a version is done; one
        that `undoes` the newest done moves it to undone, one that `redoes`
        the newest undone moves it back, and anything new clears what was
        undone. An outside change ends both: undo stops at it."""
        done: list[Version] = []
        undone: list[Version] = []
        barrier: Version | None = None
        for version in reversed(self.about(about)):
            if version.undoes is not None:
                if done and done[-1].id == version.undoes:
                    undone.append(done.pop())
            elif version.redoes is not None:
                if undone and undone[-1].id == version.redoes:
                    done.append(undone.pop())
            elif version.origin == OUTSIDE_CHANGE:
                done, undone, barrier = [], [], version
            else:
                done.append(version)
                undone.clear()
                barrier = None
        undo = redo = None
        if done:
            version = done[-1]
            undo = Step(version=version, contents=self._before(version), expected=self.contents(version.id, version.files))
            barrier = None
        if undone:
            version = undone[-1]
            redo = Step(version=version, contents=self.contents(version.id, version.files),
                        expected=self._before(version))
        return Steps(undo=undo, redo=redo, barrier=barrier)

    def _before(self, version: Version) -> dict[str, bytes | None]:
        """What `version`'s files held in the version before it."""
        if version.parent is None:
            return {path: None for path in version.files}
        return self.contents(version.parent, version.files)


__all__ = ["VersionTree"]
