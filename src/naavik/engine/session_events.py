"""Each session's events, written by the engine (the launching process).

The engine writes `{session_dir}/events.jsonl` (`naavik.events`) for every
session it runs: the run starting, the session's progress (from rank 0's
beacon, coalesced), why it is stopping, and how it finished. These events
never depend on a component, so setup failures are recorded too. A writer that
cannot be written is one warning, and the run goes on (telemetry never
harms its producer).

A worker's own events reach the engine over its pipe (`WorkerPipeStore`,
under the worker's `EventWriter`), and the engine appends them, so it stays
the one writer of the session's events (and of the launch's events).
"""

from __future__ import annotations

import json
import os
import sys
import time
from dataclasses import dataclass
from typing import Any, Callable

from naavik import events
from naavik.session import session_events as _session_events
from naavik.session.session_events import SESSION_EVENTS_FILE
from naavik.session.stages import SessionPlan, session_plan, stage_of


def session_event_store(session_dir) -> events.EventStore:
    """Where a session's events live (`naavik.session.session_events`), with the
    engine's warnings."""
    return _session_events.session_event_store(session_dir, on_warning=_warn)
#: How long the iterations-per-second rate is measured over (seconds).
_RATE_WINDOW = 5.0


@events.event_type("run.started")
@dataclass(frozen=True)
class RunStarted:
    #: The run registry's id of this launch (None: not recorded).
    run_id: str | None = None
    #: The mission task's attempt (None: not a mission task).
    attempt: int | None = None


@events.event_type("session.progress", delivery="latest", min_interval=1.0)
@dataclass(frozen=True)
class SessionProgress:
    iteration: int
    #: Iterations per second over the last few seconds (None: not known yet).
    per_second: float | None = None
    #: What rank 0 says it is doing, as its beacon is marked.
    stage: str = ""
    #: `stage` as data (`naavik.session.stages`), when it is a stage of the
    #: session's own: its phase, and the component whose work it is (None:
    #: it is not one, a worker starting or synchronizing).
    phase: str | None = None
    component: str | None = None


@events.event_type("run.stopping")
@dataclass(frozen=True)
class RunStopping:
    #: interrupted | worker_failed | no_progress | requested
    reason: str


@events.event_type("run.finished")
@dataclass(frozen=True)
class RunFinished:
    #: The run registry's status: ok | failed | interrupted.
    status: str
    error: str | None = None


def _warn(message: str) -> None:
    print(f"warning: session events: {message}", file=sys.stderr, flush=True)


def record_plan(writer, rank: int, session) -> None:
    """In rank 0's worker, before its session is entered: the stages the
    session goes through (`SessionPlan`), as an event on the worker's writer,
    so a reader of its progress can place the stage it is at. Fenced: a plan
    that cannot be said is one warning, and the run goes on."""
    if writer is None or rank != 0:
        return
    try:
        writer.emit(SessionPlan(**{name: tuple(value) if isinstance(value, list) else value
                                   for name, value in session_plan(session).items()}))
    except Exception as error:
        _warn(f"could not record the session's plan ({type(error).__name__}: {error}); the run goes on")


# A worker's events, over its pipe --------------------------------------------------

#: The `type` of a worker's pipe message that carries its events (the other
#: message is its failure report, `naavik.session.failure_report`).
WORKER_EVENTS_TYPE = "events"
#: The worker writer's own events: about its pipe, not the session, so
#: never sent (its `writer.closed` would also follow the failure report, after
#: which the engine has closed the pipe).
_WORKER_WRITER_TYPES = frozenset({"writer.opened", "writer.closed", "store.repaired",
                                  "writer.abandoned", "writer.conflicting"})


class WorkerPipeStore(events.EventStore):
    """A worker's events, sent to the engine over the worker's pipe. It
    keeps nothing, so it has nothing to read: readers read the session's
    store, which the engine writes.

    The pipe is shared with the worker's failure report, and a pipe is not
    safe to send on from two threads: every message takes the store's lock
    (`send`). Before another message, the events emitted so far are sent
    (`before_send`, the writer's flush), so the engine reads them in order."""

    def __init__(self, connection, rank: int):
        super().__init__()
        self._connection = connection
        self.rank = rank
        #: Called before `send` (the worker sets its writer's flush).
        self.before_send: Callable[[], None] | None = None

    def send(self, message) -> None:
        """Send a message that is not events (the failure report)."""
        if self.before_send is not None:
            try:
                self.before_send()
            except Exception:
                pass                    # the report matters more than the events
        with self._lock:
            self._connection.send(message)

    @property
    def guarantees(self) -> events.Guarantees:
        return events.Guarantees(events.Durability.PROCESS, 0)

    def _identity(self) -> str:
        return f"pipe:rank-{self.rank}"

    def _read(self, since, limit):
        return events.ReadResult([], since or events.Cursor(self._identity()))

    def _earliest(self) -> int:
        return 1

    def _closed(self) -> str | None:
        return None

    def _resume_point(self) -> events.ResumePoint:
        return events.ResumePoint(0, 0)

    def _append(self, batch) -> None:
        sent = [event.as_json() for event in batch if event.type not in _WORKER_WRITER_TYPES]
        if sent:
            self._connection.send({"type": WORKER_EVENTS_TYPE, "rank": self.rank,
                                   "events": sent})


def is_worker_events(message) -> bool:
    return isinstance(message, dict) and message.get("type") == WORKER_EVENTS_TYPE


_unknown_types: set[str] = set()


def worker_event_data(message) -> list[Any]:
    """The events of a worker's message as their types' data; a type the
    engine does not know is one warning."""
    found = []
    for raw in message.get("events") or ():
        try:
            event = events.Event.from_json(raw)
        except (ValueError, TypeError) as error:
            _warn(f"rank {message.get('rank')} sent an event that is not one ({error})")
            continue
        data = events.decode(event)
        if data is None:
            if event.type not in _unknown_types:
                _unknown_types.add(event.type)
                _warn(f"rank {message.get('rank')} sent {event.type!r}, a type the engine "
                      "does not know; not recorded")
            continue
        found.append(data)
    return found


def mission_attempt() -> int | None:
    """The attempt a mission task is (from the run context its entry point
    sets); None outside a mission."""
    from naavik.runs.recorder import ENV_CONTEXT

    try:
        attempt = json.loads(os.environ.get(ENV_CONTEXT, "{}")).get("attempt")
    except (ValueError, AttributeError):
        return None
    return attempt if isinstance(attempt, int) and not isinstance(attempt, bool) else None


class _Rate:
    """Iterations per second, measured over a few seconds."""

    def __init__(self):
        self._since: tuple[int, float] | None = None
        self.per_second: float | None = None

    def update(self, iteration: int, now: float) -> None:
        if self._since is None:
            self._since = (iteration, now)
            return
        start_iteration, start = self._since
        if now - start >= _RATE_WINDOW:
            self.per_second = round((iteration - start_iteration) / (now - start), 3)
            self._since = (iteration, now)


class SessionEventWriters:
    """The engine's writers of the sessions' events, one per session."""

    def __init__(self):
        self._writers: list[events.EventWriter] = []
        #: rank 0's wrapper -> (its session's writer, its rate).
        self._by_wrapper: dict[int, tuple[events.EventWriter, _Rate]] = {}
        #: every wrapper -> its session's writer.
        self._writer_of: dict[int, events.EventWriter] = {}
        self._stopping = False

    def _fenced(self, what: str, action) -> None:
        try:
            action()
        except Exception as error:
            _warn(f"{what} failed ({type(error).__name__}: {error}); the run goes on")

    def open(self, sessions: list[tuple], *, run_id: str | None,
             attempt: int | None) -> None:
        """Open the writer of each (session, its wrappers) and record the start."""
        for session, wrappers in sessions:
            try:
                store = session_event_store(session.session_config.session_dir)
                writer = events.EventWriter(store, on_error=_warn)
            except Exception as error:
                _warn(f"cannot open a session's events ({type(error).__name__}: {error}); "
                      "its events are not recorded")
                continue
            self._writers.append(writer)
            if wrappers:              # built in rank order: the first is rank 0
                self._by_wrapper[id(wrappers[0])] = (writer, _Rate())
            for wrapper in wrappers:
                self._writer_of[id(wrapper)] = writer
            self._fenced("recording the start", lambda: writer.emit(
                RunStarted(run_id=run_id, attempt=attempt)))

    def progress(self, wrapper) -> None:
        """A wrapper's beacon changed (only rank 0's is the session's)."""
        entry = self._by_wrapper.get(id(wrapper))
        if entry is None:
            return
        writer, rate = entry

        def record():
            rate.update(wrapper.last_iteration, time.monotonic())
            stage = stage_of(wrapper.last_stage)
            writer.emit(SessionProgress(iteration=wrapper.last_iteration,
                                     per_second=rate.per_second, stage=wrapper.last_stage,
                                     phase=stage.phase if stage else None,
                                     component=stage.component if stage else None))
        self._fenced("recording progress", record)

    def forward(self, wrapper, data) -> None:
        """An event a worker emitted, into its session's events."""
        writer = self._writer_of.get(id(wrapper))
        if writer is not None:
            self._fenced("recording a worker's event", lambda: writer.emit(data))

    def stopping(self, reason: str) -> None:
        """Why the sessions are being stopped (the first reason only)."""
        if self._stopping:
            return
        self._stopping = True
        for writer in self._writers:
            self._fenced("recording the stop", lambda writer=writer: writer.emit(RunStopping(reason)))

    def finished(self, status: str, error: str | None = None, workers=()) -> None:
        """Record the end and close every writer with `status` as its outcome."""
        for wrapper in workers:
            if id(wrapper) in self._by_wrapper:
                self.progress(wrapper)            # the last iteration reached
        for writer in self._writers:
            self._fenced("recording the end", lambda writer=writer: writer.emit(
                RunFinished(status=status, error=error)))
            self._fenced("closing the writer", lambda writer=writer: writer.close(status))
        self._writers = []
        self._by_wrapper = {}
        self._writer_of = {}


__all__ = ["RunFinished", "RunStarted", "RunStopping", "SESSION_EVENTS_FILE", "SessionEventWriters",
           "SessionProgress", "WORKER_EVENTS_TYPE", "WorkerPipeStore", "is_worker_events",
           "mission_attempt", "session_event_store", "worker_event_data"]
