"""The bridge's operations: an action (resume, cancel, fetch, sync, launch)
a client prepared, saw, confirmed, and now follows while it runs.

- `prepare` keeps what a client was shown (an action's prepared plan, and
  how to run it) under an id for `PREPARED_FOR` seconds, in memory: a
  restart forgets it, and the client prepares again.
- `start` runs it on a thread of its own: what it reports is the
  operation's event log (`operations/<id>/events.jsonl`, a file store),
  ended by `operation.finished` with its state; its record
  (`operations/<id>/operation.json`) says where it stands.
- `cancel` asks the action to stop at its next step
  (`launcher.actions.cancellation`).
- An operation still `running` when the bridge starts again was cut short:
  it is `interrupted`. Records older than `KEPT_FOR` are removed then.

What the action does to a mission is the action's: it prepares itself
again when it runs and refuses when the mission changed meanwhile
(`launcher.errors.PlanChanged`).
"""

from __future__ import annotations

import json
import os
import secrets
import shutil
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta, timezone
from enum import Enum
from pathlib import Path
from typing import Any

from naavik import events
from naavik.launcher.actions.cancellation import Cancellation, OperationCancelled
from naavik.launcher.actions.reporting import OperationReporter, Reporter
from naavik.launcher.errors import HpcError, NotFound

#: Seconds a prepared operation waits for its confirmation.
PREPARED_FOR = 600
#: How long a finished operation's record and log are kept.
KEPT_FOR = timedelta(days=14)
RECORD_FILE = "operation.json"
EVENTS_FILE = "events.jsonl"


class OperationState(str, Enum):
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    #: Stopped between two steps, as asked (`cancel`).
    CANCELLED = "cancelled"
    #: The bridge stopped while it ran.
    INTERRUPTED = "interrupted"


@events.event_type("operation.finished")
@dataclass(frozen=True)
class OperationFinished:
    """The last event of an operation's log: how it ended, what it gave
    (`result`, as the operation's record holds it) or why it failed
    (`error`: {code, message, problems})."""

    state: str
    result: Any = None
    error: Any = None


class PreparedGone(NotFound):
    """No prepared operation by that id: it was confirmed, it expired, or
    the bridge restarted since."""


class OperationEnded(HpcError):
    """An operation that has ended cannot be cancelled."""


#: `run(report, cancellation)`: the confirmed action, reporting to `report`.
Run = Callable[[Reporter, Cancellation], Any]


@dataclass(frozen=True)
class Prepared:
    """A prepared operation waiting for its confirmation."""

    prepared: str
    kind: str
    #: The mission it acts on (None: none, as sync).
    mission: str | None
    #: What the client was shown (JSON), kept in the record once confirmed.
    summary: Any
    expires: datetime
    run: Run = field(repr=False)
    #: `outcome(result)`: the action's result as the record holds it (JSON).
    outcome: Callable[[Any], Any] = field(repr=False)
    #: `failure(error)`: an exception as {code, message, problems}.
    failure: Callable[[BaseException], dict] = field(repr=False)


@dataclass(frozen=True)
class Operation:
    """An operation's record."""

    operation: str
    kind: str
    mission: str | None
    state: OperationState
    summary: Any
    created: datetime
    finished: datetime | None = None
    cancel_requested: bool = False
    result: Any = None
    error: Any = None

    def as_json(self) -> dict:
        return {"operation": self.operation, "kind": self.kind, "mission": self.mission,
                "state": self.state.value, "summary": self.summary,
                "created": self.created.isoformat(),
                "finished": self.finished.isoformat() if self.finished else None,
                "cancel_requested": self.cancel_requested, "result": self.result,
                "error": self.error}

    @classmethod
    def from_json(cls, data: dict) -> "Operation":
        return cls(data["operation"], data["kind"], data["mission"], OperationState(data["state"]),
                   data["summary"], datetime.fromisoformat(data["created"]),
                   datetime.fromisoformat(data["finished"]) if data["finished"] else None,
                   data["cancel_requested"], data["result"], data["error"])


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _new_id() -> str:
    """Sortable by when it was made, unguessable."""
    return f"{_now().strftime('%Y%m%dT%H%M%S%fZ')}-{secrets.token_hex(6)}"


class Operations:
    """The operations of one bridge, kept in `root`."""

    def __init__(self, root: Path, *, prepared_for: float = PREPARED_FOR,
                 kept_for: timedelta = KEPT_FOR, clock: Callable[[], float] = time.monotonic):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self._prepared_for, self._clock = prepared_for, clock
        self._lock = threading.Lock()
        self._prepared: dict[str, tuple[float, Prepared]] = {}
        self._running: dict[str, Cancellation] = {}
        self._threads: dict[str, threading.Thread] = {}
        self._start_again(kept_for)

    # -- prepared ---------------------------------------------------------------------

    def prepare(self, kind: str, *, mission: str | None, summary: Any, run: Run,
                outcome: Callable[[Any], Any], failure: Callable[[BaseException], dict]) -> Prepared:
        prepared = Prepared(_new_id(), kind, mission, summary,
                            _now() + timedelta(seconds=self._prepared_for), run, outcome, failure)
        with self._lock:
            self._forget_expired()
            self._prepared[prepared.prepared] = (self._clock() + self._prepared_for, prepared)
        return prepared

    def _forget_expired(self) -> None:
        now = self._clock()
        for key in [key for key, (until, _) in self._prepared.items() if until <= now]:
            del self._prepared[key]

    def _take(self, prepared: str, kind: str) -> Prepared:
        with self._lock:
            self._forget_expired()
            kept = self._prepared.get(prepared)
            if kept is None or kept[1].kind != kind:
                raise PreparedGone(f"no prepared {kind} {prepared!r}: it was confirmed already, "
                                   f"or expired ({self._prepared_for:.0f} s), or the bridge "
                                   "restarted since; prepare it again")
            del self._prepared[prepared]
            return kept[1]

    # -- running ----------------------------------------------------------------------

    def start(self, prepared: str, kind: str) -> Operation:
        """Run the prepared `kind` operation `prepared`; its record as it
        starts. PreparedGone when there is none."""
        chosen = self._take(prepared, kind)
        operation = Operation(_new_id(), kind, chosen.mission, OperationState.RUNNING,
                              chosen.summary, _now())
        folder = self.root / operation.operation
        folder.mkdir()
        self._write(operation)
        cancellation = Cancellation()
        writer = events.EventWriter(events.FileStore(folder / EVENTS_FILE))
        thread = threading.Thread(target=self._run, args=(operation, chosen, writer, cancellation),
                                  name=f"operation {operation.operation}", daemon=True)
        with self._lock:
            self._running[operation.operation] = cancellation
            self._threads[operation.operation] = thread
        thread.start()
        return operation

    def _run(self, operation: Operation, chosen: Prepared, writer: events.EventWriter,
             cancellation: Cancellation) -> None:
        result = error = None
        try:
            result = chosen.outcome(chosen.run(OperationReporter(writer), cancellation))
            state = OperationState.SUCCEEDED
        except OperationCancelled as stopped:
            state, error = OperationState.CANCELLED, chosen.failure(stopped)
        except Exception as failed:  # an operation's failure is its record's, not the bridge's
            state, error = OperationState.FAILED, chosen.failure(failed)
        with self._lock:
            asked = self._running.pop(operation.operation).cancelled
            self._threads.pop(operation.operation, None)
            ended = replace(operation, state=state, finished=_now(), cancel_requested=asked,
                            result=result, error=error)
            self._write(ended)
        writer.emit(OperationFinished(state.value, result, error))
        writer.close("succeeded" if state is OperationState.SUCCEEDED else state.value)

    def cancel(self, operation: str) -> Operation:
        """Ask a running operation to stop at its next step; its record.
        NotFound when there is none; OperationEnded when it has ended."""
        with self._lock:
            found = self.get(operation)
            cancellation = self._running.get(operation)
            if cancellation is None:
                raise OperationEnded(f"operation {operation} has ended ({found.state.value})")
            cancellation.cancel()
            asked = replace(found, cancel_requested=True)
            self._write(asked)
            return asked

    def wait(self, operation: str, timeout: float | None = None) -> Operation:
        """The record once the operation ended (or `timeout` passed)."""
        with self._lock:
            thread = self._threads.get(operation)
        if thread is not None:
            thread.join(timeout)
        return self.get(operation)

    # -- records ----------------------------------------------------------------------

    def get(self, operation: str) -> Operation:
        path = self._folder(operation) / RECORD_FILE
        try:
            return Operation.from_json(json.loads(path.read_text()))
        except FileNotFoundError:
            raise NotFound(f"no operation {operation!r}") from None

    def listing(self, *, mission: str | None = None) -> list[Operation]:
        """Every operation kept, newest first (of `mission`, when given)."""
        found = []
        for folder in sorted(self.root.iterdir(), reverse=True):
            record = folder / RECORD_FILE
            if folder.is_dir() and record.is_file():
                operation = Operation.from_json(json.loads(record.read_text()))
                if mission is None or operation.mission == mission:
                    found.append(operation)
        return found

    def events(self, operation: str) -> events.FileStore:
        """The operation's event log. NotFound when there is none."""
        self.get(operation)
        return events.FileStore(self._folder(operation) / EVENTS_FILE)

    def _folder(self, operation: str) -> Path:
        # An id is the bridge's own: a name of one path segment.
        if not operation or "/" in operation or operation in (".", "..") or os.sep in operation:
            raise NotFound(f"no operation {operation!r}")
        return self.root / operation

    def _write(self, operation: Operation) -> None:
        path = self.root / operation.operation / RECORD_FILE
        temporary = path.with_suffix(".tmp")
        temporary.write_text(json.dumps(operation.as_json(), indent=1))
        os.replace(temporary, path)

    def _start_again(self, kept_for: timedelta) -> None:
        """After a restart: what was running is interrupted (its log says
        so), and what ended before `kept_for` ago is removed."""
        oldest = _now() - kept_for
        for operation in self.listing():
            if operation.state is OperationState.RUNNING:
                ended = replace(operation, state=OperationState.INTERRUPTED, finished=_now())
                self._write(ended)
                writer = events.EventWriter(events.FileStore(self.root / operation.operation / EVENTS_FILE))
                writer.emit(OperationFinished(OperationState.INTERRUPTED.value))
                writer.close(OperationState.INTERRUPTED.value)
            elif operation.finished is not None and operation.finished < oldest:
                shutil.rmtree(self.root / operation.operation, ignore_errors=True)
