"""`ByteSource`: where a file-backed store (`FileStore`, `TextOutputStore`)
reads its bytes. A file on this machine by default (`LocalByteSource`);
another implementation reads a file on another machine (the launcher's
`SshByteSource`), so the same stores, and the same parsing, read events
wherever they were written.

Reading only: a store writes only a file on this machine.
"""

from __future__ import annotations

import os
import posixpath
from abc import ABC, abstractmethod
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from pathlib import Path


class ByteSource(ABC):
    """A file's bytes, read by offset. Each method is one round trip to
    wherever the file is, so a store asks for what it needs at once."""

    #: How often a reader waiting for more polls the file (seconds): a
    #: round trip to another machine costs more than a local `stat`.
    poll_interval: float = 0.05

    @property
    @abstractmethod
    def name(self) -> str:
        """The file's name (its last path component)."""

    @abstractmethod
    def stat(self) -> tuple[str, int] | None:
        """(identity, size) now, or None when the file does not exist. The
        identity changes when the file is replaced (not when it grows), and
        is the same wherever the file is read from (`file:<device>:<inode>`):
        a summary its writer recorded is valid for every reader."""

    @abstractmethod
    def read(self, start: int, length: int | None = None) -> bytes:
        """Up to `length` bytes from `start` (to the end when None); fewer
        at the end of the file. FileNotFoundError when it does not exist."""

    def stat_and_read(self, start: int, length: int | None = None) -> tuple[str, int, bytes] | None:
        """`stat()` and `read(start, length)` at once: (identity, size,
        bytes), or None when the file does not exist. A reader that knows
        where it is reads what is new in one round trip (a source on
        another machine reads both in one command). The bytes may run past
        `size` when the file grew in between."""
        stat = self.stat()
        if stat is None:
            return None
        try:
            data = self.read(start, length)
        except FileNotFoundError:
            return None
        return stat[0], stat[1], data

    @abstractmethod
    def sibling(self, name: str) -> "ByteSource":
        """The file `name` in the same directory, on the same machine."""

    @property
    def local_path(self) -> Path | None:
        """The path when the file is on this machine (a store may write
        it), else None (the store is read-only)."""
        return None


class LocalByteSource(ByteSource):
    """A file on this machine."""

    def __init__(self, path: str | os.PathLike):
        self.path = Path(path)

    @property
    def name(self) -> str:
        return self.path.name

    @property
    def local_path(self) -> Path:
        return self.path

    def stat(self) -> tuple[str, int] | None:
        try:
            status = self.path.stat()
        except FileNotFoundError:
            return None
        return f"file:{status.st_dev}:{status.st_ino}", status.st_size

    def read(self, start: int, length: int | None = None) -> bytes:
        with open(self.path, "rb") as handle:
            handle.seek(start)
            return handle.read(-1 if length is None else length)

    def sibling(self, name: str) -> "LocalByteSource":
        return LocalByteSource(self.path.with_name(name))

    def __str__(self) -> str:
        return str(self.path)


@dataclass(frozen=True)
class FileRead:
    """A read a batch is asked for: up to `length` bytes of `path` from
    `start` (to the end when None)."""

    path: str
    start: int = 0
    length: int | None = None


@dataclass(frozen=True)
class FetchedFile:
    """What a batch found for one `FileRead`: the file's identity and size
    and the bytes read, as `ByteSource.stat_and_read` gives them; `identity`
    None when the file does not exist."""

    read: FileRead
    identity: str | None
    size: int = 0
    data: bytes = b""

    def answers(self, start: int, length: int | None) -> bool:
        """Whether a read of `length` bytes from `start` (to the end when
        None) is answered by what was fetched, as the file was then: a
        missing file answers any; else one within the bytes read, or running
        past them when they reached the file's end."""
        if self.identity is None:
            return True
        if start < self.read.start:
            return False
        reached_end = self.read.length is None or len(self.data) < self.read.length
        return reached_end or (length is not None and start + length <= self.read.start + len(self.data))

    def bytes_for(self, start: int, length: int | None) -> bytes:
        """The bytes of a read it `answers`."""
        offset = start - self.read.start
        return self.data[offset:] if length is None else self.data[offset:offset + length]


class ByteSourceBatch(ABC):
    """Files on one machine read together: `fetch` reads several files at
    once (one round trip where they are on another machine), and each file's
    `source(path)` answers the stores reading it from what was fetched,
    making a round trip of its own only for what was not. Answers are as of
    the last `fetch`: a reader following the files fetches before it reads."""

    @abstractmethod
    def source(self, path: str) -> ByteSource:
        """`path`'s bytes, answered from this batch's fetches."""

    @abstractmethod
    def fetch(self, reads: Iterable[FileRead]) -> None:
        """Read every one of `reads` now, together."""


class LocalByteSourceBatch(ByteSourceBatch):
    """Files on this machine: a read costs no round trip, so none is
    fetched ahead; each source reads its file when asked."""

    def source(self, path: str) -> ByteSource:
        return LocalByteSource(path)

    def fetch(self, reads: Iterable[FileRead]) -> None:
        return None


class RemoteByteSourceBatch(ByteSourceBatch):
    """Files on another machine: `fetch` reads them with `read_together`
    (one round trip, its implementation's), and a file's source answers
    from that, asking the file's own source (`each`) for anything else."""

    def __init__(self, each: Callable[[str], ByteSource]):
        self._each = each
        self._fetched: dict[str, FetchedFile] = {}

    @abstractmethod
    def read_together(self, reads: list[FileRead]) -> list[FetchedFile]:
        """Each of `reads`, in its order, in one round trip."""

    def fetch(self, reads: Iterable[FileRead]) -> None:
        wanted = list(reads)
        self._fetched = {found.read.path: found for found in self.read_together(wanted)} if wanted else {}

    def fetched(self, path: str) -> FetchedFile | None:
        """What the last `fetch` found of `path` (None: not asked for)."""
        return self._fetched.get(path)

    def source(self, path: str) -> ByteSource:
        return _FetchedByteSource(self, path, self._each(path))


class _FetchedByteSource(ByteSource):
    """A file of a `RemoteByteSourceBatch`: what the batch fetched, else its
    own source's round trip."""

    def __init__(self, batch: RemoteByteSourceBatch, path: str, own: ByteSource):
        self._batch = batch
        self._path = path
        self._own = own
        self.poll_interval = own.poll_interval

    @property
    def name(self) -> str:
        return self._own.name

    @property
    def local_path(self) -> Path | None:
        return self._own.local_path

    def stat(self) -> tuple[str, int] | None:
        found = self._batch.fetched(self._path)
        if found is None:
            return self._own.stat()
        return None if found.identity is None else (found.identity, found.size)

    def read(self, start: int, length: int | None = None) -> bytes:
        found = self._batch.fetched(self._path)
        if found is None or not found.answers(start, length):
            return self._own.read(start, length)
        if found.identity is None:
            raise FileNotFoundError(str(self))
        return found.bytes_for(start, length)

    def stat_and_read(self, start: int, length: int | None = None) -> tuple[str, int, bytes] | None:
        found = self._batch.fetched(self._path)
        if found is None or not found.answers(start, length):
            return self._own.stat_and_read(start, length)
        if found.identity is None:
            return None
        return found.identity, found.size, found.bytes_for(start, length)

    def sibling(self, name: str) -> ByteSource:
        return self._batch.source(posixpath.join(posixpath.dirname(self._path), name))

    def __str__(self) -> str:
        return str(self._own)


__all__ = ["ByteSource", "ByteSourceBatch", "FetchedFile", "FileRead", "LocalByteSource", "LocalByteSourceBatch",
           "RemoteByteSourceBatch"]
