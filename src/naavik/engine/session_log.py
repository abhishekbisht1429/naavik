"""Each session's event log, owned by the engine (the launching process).

The engine writes `{session_dir}/events.jsonl` (`naavik.events`) for every
session it runs: the run starting, the session's progress (from rank 0's
beacon, coalesced), why it is stopping, and how it finished. These events
never depend on a component, so setup failures are recorded too. A log that
cannot be written is one warning, and the run goes on (telemetry never
harms its producer).
"""

from __future__ import annotations

import json
import os
import sys
import time
from dataclasses import dataclass
from pathlib import Path

from naavik import events

#: A session's event log, in its session directory.
SESSION_EVENTS_FILE = "events.jsonl"


def session_event_store(session_dir) -> events.EventStore:
    """Where a session's events live: the one place that says so, for the
    engine that writes them and for every reader."""
    return events.FileStore(Path(session_dir) / SESSION_EVENTS_FILE, on_warning=_warn)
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
    stage: str = ""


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


class SessionLogs:
    """The engine's logs of the sessions it runs, one per session."""

    def __init__(self):
        self._logs: list[events.EventLog] = []
        #: rank 0's wrapper -> (its session's log, its rate).
        self._by_wrapper: dict[int, tuple[events.EventLog, _Rate]] = {}
        self._stopping = False

    def _fenced(self, what: str, action) -> None:
        try:
            action()
        except Exception as error:
            _warn(f"{what} failed ({type(error).__name__}: {error}); the run goes on")

    def open(self, sessions: list[tuple], *, run_id: str | None,
             attempt: int | None) -> None:
        """Open the log of each (session, its wrappers) and record the start."""
        for session, wrappers in sessions:
            try:
                store = session_event_store(session.session_config.session_dir)
                log = events.EventLog(store, on_error=_warn)
            except Exception as error:
                _warn(f"cannot open a session's event log ({type(error).__name__}: {error}); "
                      "its events are not recorded")
                continue
            self._logs.append(log)
            if wrappers:              # built in rank order: the first is rank 0
                self._by_wrapper[id(wrappers[0])] = (log, _Rate())
            self._fenced("recording the start", lambda: log.emit(
                RunStarted(run_id=run_id, attempt=attempt)))

    def progress(self, wrapper) -> None:
        """A wrapper's beacon changed (only rank 0's is the session's)."""
        entry = self._by_wrapper.get(id(wrapper))
        if entry is None:
            return
        log, rate = entry

        def record():
            rate.update(wrapper.last_iteration, time.monotonic())
            log.emit(SessionProgress(iteration=wrapper.last_iteration,
                                     per_second=rate.per_second, stage=wrapper.last_stage))
        self._fenced("recording progress", record)

    def stopping(self, reason: str) -> None:
        """Why the sessions are being stopped (the first reason only)."""
        if self._stopping:
            return
        self._stopping = True
        for log in self._logs:
            self._fenced("recording the stop", lambda log=log: log.emit(RunStopping(reason)))

    def finished(self, status: str, error: str | None = None, workers=()) -> None:
        """Record the end and close every log with `status` as its outcome."""
        for wrapper in workers:
            if id(wrapper) in self._by_wrapper:
                self.progress(wrapper)            # the last iteration reached
        for log in self._logs:
            self._fenced("recording the end", lambda log=log: log.emit(
                RunFinished(status=status, error=error)))
            self._fenced("closing the log", lambda log=log: log.close(status))
        self._logs = []
        self._by_wrapper = {}


__all__ = ["RunFinished", "RunStarted", "RunStopping", "SESSION_EVENTS_FILE",
           "SessionLogs", "SessionProgress", "mission_attempt", "session_event_store"]
