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

import json
import os
from pathlib import Path
from typing import Literal

from naavik import events
from naavik.launcher.errors import HpcError
from naavik.launcher.services.file_lock import FileLock, look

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


#: How a launch that has not recorded its end stands: `unknown` when that
#: cannot be told from here (launched from another machine or container).
LaunchState = Literal["running", "interrupted", "unknown"]


def launch_state(receipt_path: str | os.PathLike) -> LaunchState:
    """Whether the launch of a mission whose receipt says `submitting` still
    runs: it holds the mission lock until it ends, so a receipt read after
    this and still `submitting` is the launch's as told here."""
    seen = look(mission_files_dir(receipt_path) / LOCK_FILE)
    if seen.state == "held":
        return "running" if seen.holder.get("operation") == "launch" else "interrupted"
    return "interrupted" if seen.state == "free" else "unknown"


def last_launch_line(receipt_path: str | os.PathLike) -> str | None:
    """The last thing the mission's launch said it was doing, when its
    events are here."""
    found = events.EventReader(mission_event_store(receipt_path)).snapshot().get("mission.launch_progress")
    return found.data["text"] if found is not None else None


class MissionLock:
    """Held for a `with` block; refused at once, naming the holder, when
    another operation holds it.

    `operation` says what is holding it (launch, resume, cancel, fetch) and
    `holder` who (cli, bridge)."""

    def __init__(self, receipt_path: str | os.PathLike, *, operation: str, holder: str = "cli"):
        self.receipt_path = Path(receipt_path)
        self.operation = operation
        self.holder = holder
        self._lock = FileLock(self.path)
        self._writer: events.EventWriter | None = None

    @property
    def path(self) -> Path:
        return mission_files_dir(self.receipt_path) / LOCK_FILE

    def __enter__(self) -> "MissionLock":
        held_by = self._lock.acquire({"operation": self.operation, "holder": self.holder}, wait=False)
        if held_by is not None:
            raise MissionLocked(
                f"mission {self.receipt_path.stem} is being changed by "
                f"{_describe(held_by)}; try again once it has finished")
        return self

    def emit(self, data) -> None:
        """Record a mission event (its writer opens on the first)."""
        if not self._lock.held:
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
            self._lock.release()


def _describe(held_by: str) -> str:
    try:
        holder = json.loads(held_by)
        return (f"{holder['operation']} ({holder['holder']}, pid {holder['pid']} on "
                f"{holder['host']}, since {holder['since']})")
    except (ValueError, KeyError, TypeError):
        return "another operation"


__all__ = ["LOCK_FILE", "MISSION_EVENTS_FILE", "LaunchState", "MissionLock", "MissionLocked", "last_launch_line", "launch_state",
           "mission_event_store", "mission_files_dir"]
