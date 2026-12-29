"""What a version tree records and gives back, whichever store keeps it:
the values, the errors, and the rules for the paths it records."""

from __future__ import annotations

import difflib
from dataclasses import dataclass
from datetime import datetime
from pathlib import PurePosixPath

#: The origin of a version recorded from contents found as they are
#: (`record_found`): changed by something that did not record them.
OUTSIDE_CHANGE = "outside change"
#: The origin of a version recording paths for the first time, as found.
FIRST_RECORDED = "first recorded"


class VersionTreeError(Exception):
    """A version tree could not do what it was asked."""


class VersionTreeUnavailable(VersionTreeError):
    """The store cannot be used (for the git store: no `git` command, or it refused)."""


class UnknownVersion(VersionTreeError):
    """No version of this tree has the given ID."""


@dataclass(frozen=True)
class Move:
    """A path moved by a version: what was at `from_path` is at `to_path`
    from that version on (a rename, a move to another folder)."""

    from_path: str
    to_path: str


@dataclass(frozen=True)
class Version:
    """One recorded version."""

    #: Opaque: compare and pass it back, never read it.
    id: str
    #: The version before it; None for the first.
    parent: str | None
    time: datetime
    #: Who recorded it (the user's own words, e.g. "canvas"); `OUTSIDE_CHANGE`
    #: for one recorded from contents found as they are.
    origin: str
    summary: str
    #: The paths it wrote or removed.
    files: tuple[str, ...]
    #: What it is about (undo follows these): the paths it wrote, unless the
    #: recorder named others; nothing for a first recording.
    about: tuple[str, ...] = ()
    #: The version this one undoes, redoes or restores, if any.
    undoes: str | None = None
    redoes: str | None = None
    restores: str | None = None
    #: The paths it moved, in order (none for a version recorded before
    #: moves were, or one that moved nothing).
    moved: tuple[Move, ...] = ()


@dataclass(frozen=True)
class VersionFacts:
    """What a version says about itself, given to a store to keep with it
    (`VersionStore.add`) and given back on its `Version`: checked by the
    tree before a store sees them (one-line origin, summary on one line,
    about names as lines of text, the versions named are this tree's)."""

    origin: str
    summary: str
    about: tuple[str, ...] = ()
    undoes: str | None = None
    redoes: str | None = None
    restores: str | None = None
    moved: tuple[Move, ...] = ()


@dataclass(frozen=True)
class FileChange:
    """How one path differs between two versions (or a version and given
    contents)."""

    path: str
    #: Unified text difference; empty when either side is not text.
    difference: str
    #: Whether it is there on each side.
    before_exists: bool
    after_exists: bool


@dataclass(frozen=True)
class Step:
    """An undo or a redo: the version it is about, the contents to write
    back, and the contents its files must have now for it to apply."""

    #: The version undone or redone (the one first recorded, not an earlier redo).
    version: Version
    contents: dict[str, bytes | None]
    expected: dict[str, bytes | None]


@dataclass(frozen=True)
class Steps:
    """What undo and redo would do for some paths, read from the history."""

    undo: Step | None = None
    redo: Step | None = None
    #: The outside change undoing stops at (it is the newest thing undo
    #: would reach), if any.
    barrier: Version | None = None


def checked_path(path: str) -> str:
    """`path` as a version tree records it: relative, inside, never under
    `.git`; refused (`VersionTreeError`) otherwise."""
    parts = PurePosixPath(path).parts
    if (not path or path.startswith("/") or "\\" in path or any(part in ("", ".", "..") for part in parts)
            or parts[0] == ".git"):
        raise VersionTreeError(f"{path!r} is not a relative path a version tree can record")
    return str(PurePosixPath(*parts))


def text_difference(path: str, before: bytes | None, after: bytes | None,
                    before_label: str, after_label: str) -> FileChange:
    """How `after` differs from `before` at `path`, as unified text (empty
    when either side is not text)."""
    try:
        old = (before or b"").decode()
        new = (after or b"").decode()
    except UnicodeDecodeError:
        text = ""
    else:
        text = "".join(difflib.unified_diff(
            old.splitlines(keepends=True), new.splitlines(keepends=True),
            fromfile=f"{path} ({before_label})", tofile=f"{path} ({after_label})"))
    return FileChange(path=path, difference=text, before_exists=before is not None,
                      after_exists=after is not None)


__all__ = ["FIRST_RECORDED", "FileChange", "Move", "OUTSIDE_CHANGE", "Step", "Steps", "UnknownVersion", "Version",
           "VersionFacts", "VersionTreeError", "VersionTreeUnavailable", "checked_path", "text_difference"]
