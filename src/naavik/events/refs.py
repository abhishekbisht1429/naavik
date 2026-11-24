"""References to logs, and the transports that reach their stores.

A reference is data: an identity (which operation, mission or session), not
a path or a live object. A `Transport` turns it into a store it can read:
in this process, on this machine's files, later over SSH.
"""

from __future__ import annotations

import os
import threading
from dataclasses import dataclass, fields
from pathlib import Path
from typing import Any, Callable, Protocol

#: What a log belongs to.
KINDS = ("operation", "mission", "session")
#: The store backends a reference may name.
STORE_KINDS = ("memory", "file", "tee", "text")


@dataclass(frozen=True)
class EventLogRef:
    kind: str
    store: str
    host: str | None = None
    mission: str | None = None
    experiment: str | None = None
    operation: str | None = None
    #: A session's run attempt (its text output is per attempt).
    attempt: int | None = None

    def __post_init__(self):
        if self.kind not in KINDS:
            raise ValueError(f"a log's kind is one of {KINDS}; got {self.kind!r}")
        if self.store not in STORE_KINDS:
            raise ValueError(f"a log's store is one of {STORE_KINDS}; got {self.store!r}")
        for name in ("host", "mission", "experiment", "operation"):
            value = getattr(self, name)
            if value is not None and (not isinstance(value, str) or not value):
                raise ValueError(f"EventLogRef.{name} must be a non-empty string; got {value!r}")
        if self.attempt is not None and (not isinstance(self.attempt, int)
                                         or isinstance(self.attempt, bool) or self.attempt < 0):
            raise ValueError(f"EventLogRef.attempt must be a non-negative integer; "
                             f"got {self.attempt!r}")

    def as_json(self) -> dict[str, Any]:
        return {field.name: getattr(self, field.name) for field in fields(self)
                if getattr(self, field.name) is not None}

    @classmethod
    def from_json(cls, raw: dict[str, Any]) -> "EventLogRef":
        if not isinstance(raw, dict):
            raise ValueError(f"not a log reference: {raw!r}")
        known = {field.name for field in fields(cls)}
        unknown = sorted(set(raw) - known)
        if unknown:
            raise ValueError(f"a log reference has no field(s) {unknown}")
        try:
            return cls(**raw)
        except TypeError as error:
            raise ValueError(f"not a log reference: {raw!r} ({error})") from None


class LogUnavailable(LookupError):
    """A log that cannot be opened from here."""


class LogNotStarted(LogUnavailable):
    """The log belongs to something that exists, but has no events yet."""


class LogMissing(LogUnavailable):
    """Nothing is known about the log."""


class Transport(Protocol):
    def open_store(self, ref: EventLogRef):
        """The store `ref` names; raises `LogNotStarted`, `LogMissing` or
        `LogUnavailable`."""


_IN_PROCESS: dict[EventLogRef, Any] = {}
_IN_PROCESS_LOCK = threading.Lock()


def register_in_process(ref: EventLogRef, store) -> None:
    """Make `store` reachable through `InProcess` (done by `EventLog`)."""
    with _IN_PROCESS_LOCK:
        _IN_PROCESS[ref] = store


def forget_in_process(ref: EventLogRef) -> None:
    with _IN_PROCESS_LOCK:
        _IN_PROCESS.pop(ref, None)


class InProcess:
    """Logs written in this process."""

    def open_store(self, ref: EventLogRef):
        with _IN_PROCESS_LOCK:
            store = _IN_PROCESS.get(ref)
        if store is None:
            raise LogUnavailable(f"no log {ref.as_json()} is written in this process "
                                 f"(pid {os.getpid()}); a log of another process is read "
                                 "through its files")
        return store


class LocalFiles:
    """Logs in files on this machine. `resolve` maps a reference to its
    file, or None when it names nothing known."""

    def __init__(self, resolve: Callable[[EventLogRef], str | os.PathLike | None]):
        self._resolve = resolve

    def open_store(self, ref: EventLogRef):
        from naavik.events.stores import FileStore, TextOutputStore

        if ref.store == "memory":
            raise LogUnavailable(f"log {ref.as_json()} lives in memory only; it has no file")
        path = self._resolve(ref)
        if path is None:
            raise LogMissing(f"no log is known for {ref.as_json()}")
        path = Path(path)
        if not path.exists():
            raise LogNotStarted(f"log {ref.as_json()} has no events yet ({path})")
        return TextOutputStore(path) if ref.store == "text" else FileStore(path)


__all__ = ["EventLogRef", "InProcess", "KINDS", "LocalFiles", "LogMissing", "LogNotStarted",
           "LogUnavailable", "STORE_KINDS", "Transport", "forget_in_process",
           "register_in_process"]
