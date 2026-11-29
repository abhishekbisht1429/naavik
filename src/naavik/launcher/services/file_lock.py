"""An exclusive lock on a file of this machine (`fcntl`), saying who holds
it: the mission lock (refused at once while held) and the annotations
store (waited for: its writes are short) both take one, so a store they
guard has one writer at a time across the CLI and the bridge."""

from __future__ import annotations

import fcntl
import json
import os
import socket
from datetime import datetime, timezone
from pathlib import Path
from typing import IO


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


__all__ = ["FileLock"]
