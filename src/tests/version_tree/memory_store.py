"""A second version store, kept in memory, only for the tests: it runs the
same conformance suite as the Git store, so a rule of the version tree
that leaned on Git (its ID format, its path matching) would show there."""

from __future__ import annotations

import contextlib
import itertools
import threading
from datetime import datetime, timezone
from typing import ClassVar, Iterator, Mapping, Sequence

from naavik.version_tree import UnknownVersion, Version, VersionFacts, VersionStore


def _under(path: str, paths: Sequence[str]) -> bool:
    return any(path == given or path.startswith(given + "/") for given in paths)


class MemoryVersionStore(VersionStore):
    """The versions of one kind and subject, in this process's memory."""

    _stores: ClassVar[dict[tuple[str, str], "MemoryVersionStore"]] = {}
    _stores_guard: ClassVar[threading.Lock] = threading.Lock()

    def __init__(self, kind: str, subject: str):
        self.kind = kind
        self.subject = subject
        self._versions: list[Version] = []
        self._snapshots: dict[str, dict[str, bytes]] = {}
        self._lock = threading.RLock()
        self._numbers = itertools.count(1)

    @classmethod
    def of(cls, kind: str, subject: str) -> "MemoryVersionStore":
        with cls._stores_guard:
            return cls._stores.setdefault((kind, subject), cls(kind, subject))

    @classmethod
    def forget_every_store(cls) -> None:
        """Start the next test with no versions anywhere."""
        with cls._stores_guard:
            cls._stores.clear()

    @contextlib.contextmanager
    def writing(self) -> Iterator[None]:
        with self._lock:
            yield

    def add(self, changes: Mapping[str, bytes | None], facts: VersionFacts) -> Version:
        with self._lock:
            newest = self._versions[-1] if self._versions else None
            snapshot = dict(self._snapshots[newest.id]) if newest is not None else {}
            for path, data in changes.items():
                if data is None:
                    snapshot.pop(path, None)
                else:
                    snapshot[path] = bytes(data)
            # Not Git's: no hexadecimal, so a rule expecting Git IDs fails here.
            version = Version(id=f"memory-version-{next(self._numbers)}",
                              parent=None if newest is None else newest.id, time=datetime.now(timezone.utc),
                              origin=facts.origin, summary=facts.summary, files=tuple(sorted(changes)),
                              about=facts.about, undoes=facts.undoes, redoes=facts.redoes, restores=facts.restores,
                              moved=facts.moved)
            self._versions.append(version)
            self._snapshots[version.id] = snapshot
            return version

    def version(self, version_id: str) -> Version:
        for version in self._versions:
            if version.id == version_id:
                return version
        raise UnknownVersion(f"no version {version_id!r} in this history")

    def log(self, *, limit: int | None = None, start: str | None = None,
            paths: Sequence[str] | None = None, about: Sequence[str] | None = None,
            with_moves: bool = False) -> list[Version]:
        versions = list(reversed(self._versions))
        if start is not None:
            versions = versions[versions.index(self.version(start)):]
        if paths:
            versions = [version for version in versions if any(_under(path, paths) for path in version.files)]
        if about is not None:
            versions = [version for version in versions if set(about).intersection(version.about)]
        if with_moves:
            versions = [version for version in versions if version.moved]
        return versions[:limit]

    def contents(self, version_id: str, paths: Sequence[str]) -> dict[str, bytes | None]:
        self.version(version_id)
        snapshot = self._snapshots[version_id]
        return {path: snapshot.get(path) for path in paths}

    def changed_paths(self, before: str, after: str, paths: Sequence[str] | None = None) -> list[str]:
        self.version(before), self.version(after)
        old, new = self._snapshots[before], self._snapshots[after]
        changed = {path for path in old.keys() | new.keys() if old.get(path) != new.get(path)}
        return sorted(path for path in changed if not paths or _under(path, paths))

    def tidy(self) -> None:
        """Nothing to tidy: every version is kept as it is."""
