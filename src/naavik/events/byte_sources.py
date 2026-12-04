"""`ByteSource`: where a file-backed store (`FileStore`, `TextOutputStore`)
reads its bytes. A file on this machine by default (`LocalByteSource`);
another implementation reads a file on another machine (the launcher's
`SshByteSource`), so the same stores, and the same parsing, read events
wherever they were written.

Reading only: a store writes only a file on this machine.
"""

from __future__ import annotations

import os
from abc import ABC, abstractmethod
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


__all__ = ["ByteSource", "LocalByteSource"]
