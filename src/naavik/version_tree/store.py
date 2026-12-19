"""What a store of versions must do: the one seam between the version
tree's rules (`tree.VersionTree`) and how versions are kept.

A store keeps the versions of one kind and subject, each a snapshot of
contents under relative paths with the facts it says about itself
(`VersionFacts`), and gives them back. It decides nothing: what counts as a
change, undo and redo, what was found changed outside -- every rule is the
tree's, written once on these operations. Each store implements all of
them (a class missing one cannot be made), and every store passes the same
conformance suite (`src/tests/version_tree/test_conformance.py`), so one can
replace another without a caller changing. The git store
(`git_store.GitVersionStore`) is the one naavik uses.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Mapping, Sequence
from contextlib import AbstractContextManager

from naavik.version_tree.values import Version, VersionFacts


class VersionStore(ABC):
    """The versions of one kind and subject, as a store keeps them."""

    #: What the versions are of (e.g. "session-configs"), and for what (e.g. a checkout folder).
    kind: str
    subject: str

    @classmethod
    @abstractmethod
    def of(cls, kind: str, subject: str) -> "VersionStore":
        """The store of `kind` and `subject` (already checked by the tree):
        the same versions each time it is asked for, in any process that
        shares the store."""

    @abstractmethod
    def writing(self) -> AbstractContextManager[None]:
        """Hold the store for one writer (across the processes and threads
        that share it), nesting within one: a caller recording, writing
        elsewhere and recording again keeps it throughout."""

    @abstractmethod
    def add(self, changes: Mapping[str, bytes | None], facts: VersionFacts) -> Version:
        """Record a new version after the newest: the newest's contents with
        `changes` made (bytes: the path holds them; None: it is removed),
        keeping `facts`. Always records what it is given, even no change (the
        tree decides whether there is anything to record, and gives only
        paths whose contents differ from the newest); `Version.files` is the
        paths of `changes`, sorted. Called while the caller holds `writing`."""

    @abstractmethod
    def version(self, version_id: str) -> Version:
        """The version with `version_id` (an ID this store gave);
        `UnknownVersion` when there is none."""

    @abstractmethod
    def log(self, *, limit: int | None = None, start: str | None = None,
            paths: Sequence[str] | None = None, about: Sequence[str] | None = None,
            with_moves: bool = False) -> list[Version]:
        """Versions, newest first, from `start` (that version and those
        before it; None: the newest) back to the first: at most `limit`
        (None: all), only those writing one of `paths` (or a path under one)
        when given, only those about one of `about` when given (none for an
        empty `about`), and only those that moved a path (`Version.moved`)
        with `with_moves`. A version's moves are never forgotten: a store
        keeps them as long as the version, and one replacing another takes
        them over."""

    @abstractmethod
    def contents(self, version_id: str, paths: Sequence[str]) -> dict[str, bytes | None]:
        """Each of `paths` as version `version_id` has it (None: not there,
        or a folder of recorded paths); `UnknownVersion` for an ID this
        store never gave."""

    @abstractmethod
    def changed_paths(self, before: str, after: str, paths: Sequence[str] | None = None) -> list[str]:
        """The paths whose contents differ between versions `before` and
        `after` (only among `paths` when given), sorted."""

    @abstractmethod
    def tidy(self) -> None:
        """Keep the store small without forgetting any version (a store
        with nothing to tidy does nothing)."""


__all__ = ["VersionStore"]
