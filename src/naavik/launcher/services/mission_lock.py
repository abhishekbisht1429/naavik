"""The mission lock: launch, resume, cancel and fetch change a mission (its
receipt, its jobs, its files) only while holding it, from the CLI and the
bridge alike, so two of them never change one mission at once. It also
makes the mission's events single-writer: they are written only through
the lock held (`MissionLock.emit`).

All of them run on the workstation, where the mission's receipt is, so a
local `fcntl` lock suffices. The mission's own files (the lock, its events)
are in `missions/<mission-id>/` beside the receipts directory (by default
`naavik/missions/` beside `naavik/submissions/`): the receipts directory
holds only receipts.
"""

from __future__ import annotations

import fcntl
import json
import os
import socket
from datetime import datetime, timezone
from pathlib import Path

from naavik import events
from naavik.launcher.errors import HpcError

LOCK_FILE = "lock"
MISSION_EVENTS_FILE = "events.jsonl"


class MissionLocked(HpcError):
    """Another operation is changing the mission now."""


def mission_files_dir(receipt_path: str | os.PathLike) -> Path:
    """The directory of a mission's own files: `missions/<mission-id>/`
    beside the directory of its receipt."""
    receipt = Path(receipt_path).absolute()
    return receipt.parent.parent / "missions" / receipt.stem


def mission_event_store(receipt_path: str | os.PathLike) -> events.FileStore:
    """The mission's events (read them with `events.EventReader`)."""
    return events.FileStore(mission_files_dir(receipt_path) / MISSION_EVENTS_FILE)


class MissionLock:
    """Held for a `with` block; refused at once, naming the holder, when
    another operation holds it.

    `operation` says what is holding it (launch, resume, cancel, fetch) and
    `holder` who (cli, bridge)."""

    def __init__(self, receipt_path: str | os.PathLike, *, operation: str, holder: str = "cli"):
        self.receipt_path = Path(receipt_path)
        self.operation = operation
        self.holder = holder
        self._handle = None
        self._writer: events.EventWriter | None = None

    @property
    def path(self) -> Path:
        return mission_files_dir(self.receipt_path) / LOCK_FILE

    def __enter__(self) -> "MissionLock":
        self.path.parent.mkdir(parents=True, exist_ok=True)
        handle = open(self.path, "a+")
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            handle.seek(0)
            held_by = handle.read().strip()
            handle.close()
            raise MissionLocked(
                f"mission {self.receipt_path.stem} is being changed by "
                f"{_describe(held_by)}; try again once it has finished") from None
        handle.seek(0)
        handle.truncate()
        handle.write(json.dumps({
            "operation": self.operation, "holder": self.holder, "pid": os.getpid(),
            "host": socket.gethostname(), "since": datetime.now(timezone.utc).isoformat()}))
        handle.flush()
        self._handle = handle
        return self

    def emit(self, data) -> None:
        """Record a mission event (its writer opens on the first)."""
        if self._handle is None:
            raise RuntimeError("a mission's events are written only while holding its lock")
        if self._writer is None:
            self._writer = events.EventWriter(mission_event_store(self.receipt_path))
        self._writer.emit(data)

    def __exit__(self, kind, error, traceback) -> None:
        try:
            if self._writer is not None:
                self._writer.close("succeeded" if kind is None else "failed")
                self._writer = None
        finally:
            handle, self._handle = self._handle, None
            handle.seek(0)
            handle.truncate()
            fcntl.flock(handle, fcntl.LOCK_UN)
            handle.close()


def _describe(held_by: str) -> str:
    try:
        holder = json.loads(held_by)
        return (f"{holder['operation']} ({holder['holder']}, pid {holder['pid']} on "
                f"{holder['host']}, since {holder['since']})")
    except (ValueError, KeyError, TypeError):
        return "another operation"


__all__ = ["LOCK_FILE", "MISSION_EVENTS_FILE", "MissionLock", "MissionLocked",
           "mission_event_store", "mission_files_dir"]
