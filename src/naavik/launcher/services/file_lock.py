"""An exclusive lock on a file of this machine (`flock`), saying who holds
it: the mission lock (refused at once while held) and the annotations
store (waited for: its writes are short) both take one, so a store they
guard has one writer at a time across the CLI and the bridge."""

from __future__ import annotations

import fcntl
import json
import os
import socket
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import IO, Literal


@dataclass(frozen=True)
class LockView:
    """What looking at a lock found, without taking it (`look`)."""

    #: "unknown": it is not seen held, but that it is free cannot be shown here.
    state: Literal["held", "free", "unknown"]
    #: What its holder wrote; also what one that died holding it did. Empty
    #: once it was released.
    holder: dict = field(default_factory=dict)


def _pid_namespace() -> str | None:
    """This process's pid namespace (a container has its own); None where
    there is no Linux `/proc`."""
    try:
        return os.readlink("/proc/self/ns/pid")
    except OSError:
        return None


def _listed(path: Path) -> bool:
    """Whether the kernel's list of locks, as this process sees it, has a
    `flock` on `path`."""
    try:
        status = path.stat()
        lines = Path("/proc/locks").read_text().splitlines()
    except OSError:
        return False
    # `1: FLOCK  ADVISORY  WRITE <pid> <major>:<minor>:<inode> 0 EOF`, the
    # device in hexadecimal; a waiting one's line has `->` after its number.
    for fields in map(str.split, lines):
        if len(fields) < 6 or fields[1] != "FLOCK":
            continue
        major, minor, inode = fields[5].split(":")
        if (int(major, 16), int(minor, 16), int(inode)) == (
                os.major(status.st_dev), os.minor(status.st_dev), status.st_ino):
            return True
    return False


def look(path: str | os.PathLike) -> LockView:
    """Whether the lock at `path` is held, read from the kernel's list of
    locks: never by taking it, so that looking refuses no one.

    A lock not in the list is free only where its holder would be listed: on
    the holder's host, in the pid namespace in which the holder saw its own
    lock there (it writes that, as `listed_in`). Anywhere else (another
    container or machine, no `/proc/locks`, a lock by an earlier naavik) it
    is unknown."""
    path = Path(path)
    # Listed first, then read: one released in between wrote nothing.
    held = _listed(path)
    try:
        text = path.read_text().strip()
    except FileNotFoundError:
        return LockView("free")
    try:
        holder = json.loads(text) if text else {}
    except ValueError:
        holder = {}
    if held:
        return LockView("held", holder)
    if not text:      # released (or not written yet: taken this moment)
        return LockView("free")
    seen = (holder.get("listed_in") is not None and holder["listed_in"] == _pid_namespace()
            and holder.get("host") == socket.gethostname())
    return LockView("free" if seen else "unknown", holder)


class FileLock:
    """`acquire` it, then `release` it; one holder at a time."""

    def __init__(self, path: str | os.PathLike):
        self.path = Path(path)
        self._handle: IO[str] | None = None

    @property
    def held(self) -> bool:
        return self._handle is not None

    def acquire(self, holder: dict, *, wait: bool) -> str | None:
        """Take it, writing `holder` (with this process, host and time) into
        the file, and return None; or, without `wait` and while another
        holds it, return what that one wrote (its holder, as JSON text)."""
        self.path.parent.mkdir(parents=True, exist_ok=True)
        handle = open(self.path, "a+")
        try:
            fcntl.flock(handle, fcntl.LOCK_EX if wait else fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            handle.seek(0)
            held_by = handle.read().strip()
            handle.close()
            return held_by
        handle.seek(0)
        handle.truncate()
        handle.write(json.dumps({**holder, "pid": os.getpid(), "host": socket.gethostname(),
                                 "listed_in": _pid_namespace() if _listed(self.path) else None,
                                 "since": datetime.now(timezone.utc).isoformat()}))
        handle.flush()
        self._handle = handle
        return None

    def release(self) -> None:
        handle, self._handle = self._handle, None
        if handle is None:
            return
        handle.seek(0)
        handle.truncate()
        fcntl.flock(handle, fcntl.LOCK_UN)
        handle.close()


__all__ = ["FileLock", "LockView", "look"]
