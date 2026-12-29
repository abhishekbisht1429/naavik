"""Config files deleted, kept in the version history.

What the files hold is recorded first (as found, when it was never
recorded), then they are removed and the folders they leave empty are
cleared, and their removal is recorded: one version per history touched,
each about the files, `deletion:<id>` and `deletions` (so every deletion
can be listed, and one restored as a whole). Nothing is erased: a restore
writes the files back as the version before the deletion has them.

Which files may be deleted, and what goes with them, is the caller's
(`naavik.launcher.actions.deletion`): this module removes the files it is
given, every one or none."""

from __future__ import annotations

import contextlib
import hashlib
import os
import secrets
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timezone

from naavik.config_files import versions, writing
from naavik.launcher.errors import Location, PlanError, Problem, ProblemKind
from naavik.version_tree import Version

#: The origin of the versions a deletion records.
DELETE = "delete"
#: The name every deletion's versions are about (`deletions_recorded`).
DELETIONS = "deletions"
DELETION_PREFIX = "deletion:"


def new_deletion_id(now: datetime | None = None) -> str:
    """A new deletion's id: when (UTC, to the second) and six random hex digits."""
    when = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    return f"{when:%Y%m%dT%H%M%SZ}-{secrets.token_hex(3)}"


def deletion_name(deletion: str) -> str:
    """What the versions of the deletion `deletion` are about besides the files."""
    return f"{DELETION_PREFIX}{deletion}"


def deletion_of(version: Version) -> str | None:
    """The deletion a version is about (one recording or restoring it); None for another."""
    return next((name[len(DELETION_PREFIX):] for name in version.about if name.startswith(DELETION_PREFIX)), None)


@dataclass
class FilesDeleted:
    """What `delete_files` recorded: a version per history (by kind), and why
    a removal could not be recorded after the files were removed (what they
    held was recorded before)."""

    versions: dict[str, Version]
    problems: list[str]


def delete_files(root: str | os.PathLike, files: Mapping[str, Sequence[str]], *, deletion: str, summary: str,
                 may_write: Callable[[str], None] | None = None) -> FilesDeleted:
    """Remove `files` (by the kind of history that keeps them, paths from the
    root of the repository at `root`), every one or none, as the deletion
    `deletion`, after recording what they hold. Refused (`PlanError`) for a
    file that is not there, and (`HistoryUnavailable`) before anything is
    removed when a history cannot record. `may_write(path)` raises for a
    file the caller may not change."""
    base = os.path.realpath(root)
    missing = [path for paths in files.values() for path in paths if not os.path.isfile(os.path.join(base, path))]
    if missing:
        raise PlanError([Problem(f"{path} is not there to delete", ProblemKind.MISSING_REFERENCE, Location(file=path))
                         for path in missing])
    if may_write is not None:
        for paths in files.values():
            for path in paths:
                may_write(os.path.join(base, path))
    recorded = {kind: versions.History(origin=DELETE, summary=summary) for kind in files}
    with contextlib.ExitStack() as held:
        for kind, paths in files.items():
            held.enter_context(versions.recording(base, kind, paths, recorded[kind],
                                                  also_about=[deletion_name(deletion), DELETIONS]))
        # Every one removed, or none (each checked again just before: unchanged since it was read).
        writing.replace_files({target: (None, hashlib.sha256(_read(target)).hexdigest())
                               for target in (os.path.join(base, path) for paths in files.values() for path in paths)})
        _remove_empty_folders(base, [path for paths in files.values() for path in paths])
    return FilesDeleted({kind: history.version for kind, history in recorded.items() if history.version is not None},
                        [history.problem for history in recorded.values() if history.problem])


def restore_files(root: str | os.PathLike, kind: str, version: Version, paths: Sequence[str], *,
                  deletion: str, summary: str, may_write: Callable[[str], None] | None = None
                  ) -> Version | None:
    """Write `paths` back as they were before `version` (the `kind`
    history's version of the deletion `deletion` that removed them); refused
    (`PlanError`) for a path a file is at now."""
    base = os.path.realpath(root)
    taken = [path for path in paths if os.path.lexists(os.path.join(base, path))]
    if taken:
        raise PlanError([Problem(f"{path} is a file again: rename or delete that one first", ProblemKind.CONFLICT,
                                 Location(file=path)) for path in taken])
    if version.parent is None:
        raise PlanError([Problem(f"the version history has nothing before deletion {deletion}",
                                 ProblemKind.INVALID_VALUE)])
    return versions.restore(base, kind, version.parent, files=list(paths), may_write=may_write, summary=summary,
                            also_about=[deletion_name(deletion), DELETIONS])


def _read(path: str) -> bytes:
    with open(path, "rb") as handle:
        return handle.read()


def _remove_empty_folders(base: str, removed: Sequence[str]) -> None:
    """Each folder a removed file was in, and its parents up to the
    repository's root, while it is empty."""
    folders: set[str] = set()
    for path in removed:
        folder = os.path.dirname(os.path.join(base, path))
        while folder != base and folder.startswith(base + os.sep):
            folders.add(folder)
            folder = os.path.dirname(folder)
    for folder in sorted(folders, key=len, reverse=True):
        if os.path.isdir(folder) and not os.listdir(folder):
            os.rmdir(folder)


__all__ = ["DELETE", "DELETIONS", "DELETION_PREFIX", "FilesDeleted", "delete_files", "deletion_name", "deletion_of",
           "new_deletion_id", "restore_files"]
