"""The bridge's operations: an action (resume, cancel, fetch, sync, launch)
a client prepared, saw, confirmed, and now follows while it runs.

- `prepare` keeps what a client was shown (an action's prepared plan, and
  how to run it) under an id for `PREPARED_FOR` seconds, in memory: a
  restart forgets it, and the client prepares again.
- `start` runs it on a thread of its own. The operation's event log
  (`operations/<id>/events.jsonl`, a file store) is all there is of it:
  `operation.started` (what it is), what it reports, perhaps
  `operation.cancel_requested`, and at its end `operation.finished` (how it
  ended) then `writer.closed`. Its record (`Operation`) is read from that log
  (`get`, `listing`), so the two can never disagree.
- `cancel` asks the action to stop at its next step
  (`launcher.actions.cancellation`).
- An action may ask its client a question while it runs (`Reporter.ask`):
  it waits, the question in its log (`operation.question_asked`) and in its
  record (`Operation.question`), until `answer` gives one of its choices,
  `answer_within` seconds pass (its default is taken), or it is cancelled
  (`operation.question_answered` says which).
- Whose logs these are: the operations directory belongs to the bridge that
  holds the bridge lock (one bridge per user, `bridge.__main__`). A log this
  bridge is not writing and that never closed was cut short by a bridge that
  stopped: that operation is `interrupted` (the event reader's
  `writer.abandoned`); nothing is written into it. Operations that ended
  more than `KEPT_FOR` ago are removed when the bridge starts.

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
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from enum import Enum
from pathlib import Path
from typing import Any

from naavik import events
from naavik.launcher.actions.cancellation import Cancellation, OperationCancelled
from naavik.launcher.actions.reporting import (
    OperationQuestionAnswered,
    OperationQuestionAsked,
    OperationReporter,
    Question,
    Reporter,
)
from naavik.launcher.errors import HpcError, NotFound

#: Seconds a prepared operation waits for its confirmation.
PREPARED_FOR = 600
#: Seconds an operation waits for the answer to a question it asks.
ANSWER_WITHIN = PREPARED_FOR
#: Seconds between two looks at whether a waiting operation was cancelled.
_WAKE_EVERY = 0.2
#: How long a finished operation's log is kept.
KEPT_FOR = timedelta(days=14)
EVENTS_FILE = "events.jsonl"
#: Written beside the log before operations were read from their logs
#: (2026-11-28); read only for what such a log does not say (its kind,
#: mission and summary). They age out after `KEPT_FOR`.
EARLIER_RECORD_FILE = "operation.json"


class OperationState(str, Enum):
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    #: Stopped between two steps, as asked (`cancel`).
    CANCELLED = "cancelled"
    #: The bridge stopped while it ran.
    INTERRUPTED = "interrupted"


@events.event_type("operation.started")
@dataclass(frozen=True)
class OperationStarted:
    """The first event of an operation's log: what it is. Its time is when
    the operation was created."""

    kind: str
    #: The mission it acts on (None: none, as sync, or not made yet, as a
    #: launch: `operation.mission` then says it).
    mission: str | None
    #: What the client was shown and confirmed (JSON).
    summary: Any = None


@events.event_type("operation.mission")
@dataclass(frozen=True)
class OperationMission:
    """The mission it acts on, made while it ran (a launch)."""

    mission: str


@events.event_type("operation.cancel_requested")
@dataclass(frozen=True)
class OperationCancelRequested:
    """A client asked it to stop at its next step."""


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
    """An operation that has ended cannot be cancelled or answered."""


class NoSuchQuestion(NotFound):
    """The operation waits for no answer to that question (answered,
    timed out, or never asked)."""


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
    #: The question it waits for an answer to (`operation.question_asked`'s
    #: fields and `answer_by`, when its default is taken); None: none.
    question: Any = None

    def as_json(self) -> dict:
        return {"operation": self.operation, "kind": self.kind, "mission": self.mission,
                "state": self.state.value, "summary": self.summary,
                "created": self.created.isoformat(),
                "finished": self.finished.isoformat() if self.finished else None,
                "cancel_requested": self.cancel_requested, "result": self.result,
                "error": self.error, "question": self.question}

    @classmethod
    def from_json(cls, data: dict) -> "Operation":
        return cls(data["operation"], data["kind"], data["mission"], OperationState(data["state"]),
                   data["summary"], datetime.fromisoformat(data["created"]),
                   datetime.fromisoformat(data["finished"]) if data["finished"] else None,
                   data["cancel_requested"], data["result"], data["error"], data.get("question"))


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _new_id() -> str:
    """Sortable by when it was made, unguessable."""
    return f"{_now().strftime('%Y%m%dT%H%M%S%fZ')}-{secrets.token_hex(6)}"


class Operations:
    """The operations of one bridge, kept in `root`."""

    def __init__(self, root: Path, *, prepared_for: float = PREPARED_FOR,
                 kept_for: timedelta = KEPT_FOR, clock: Callable[[], float] = time.monotonic,
                 answer_within: float = ANSWER_WITHIN):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self._prepared_for, self._clock = prepared_for, clock
        self._answer_within = answer_within
        self._lock = threading.Lock()
        self._prepared: dict[str, tuple[float, Prepared]] = {}
        self._running: dict[str, _Running] = {}
        self._threads: dict[str, threading.Thread] = {}
        self._forget_ended(kept_for)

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
        operation = _new_id()
        folder = self.root / operation
        folder.mkdir()
        writer = events.EventWriter(events.FileStore(folder / EVENTS_FILE))
        writer.emit(OperationStarted(chosen.kind, chosen.mission, chosen.summary))
        # On disk before anyone is told of it: a listing never meets an
        # operation whose log does not say what it is yet.
        writer.flush()
        running = _Running(Cancellation(), writer)
        thread = threading.Thread(target=self._run, args=(operation, chosen, running),
                                  name=f"operation {operation}", daemon=True)
        with self._lock:
            self._running[operation] = running
            self._threads[operation] = thread
        # Its record as it starts: read while it is this bridge's and has not
        # begun (a quick one may have ended by the time `start` returns).
        record = self.get(operation)
        thread.start()
        return record

    def _run(self, operation: str, chosen: Prepared, running: _Running) -> None:
        result = error = None
        try:
            report = OperationReporter(running.writer, client="bridge",
                                       on_mission=lambda made: running.writer.emit(OperationMission(made)),
                                       asker=lambda question: self._ask(running, question))
            result = chosen.outcome(chosen.run(report, running.cancellation))
            state = OperationState.SUCCEEDED
        except OperationCancelled as stopped:
            state, error = OperationState.CANCELLED, chosen.failure(stopped)
        except Exception as failed:  # an operation's failure is its record's, not the bridge's
            state, error = OperationState.FAILED, chosen.failure(failed)
        # Its end is written and closed before it is forgotten, under the
        # lock `cancel` takes: nothing is written into a closed log, and an
        # operation this bridge no longer runs always has its whole log.
        with self._lock:
            running.writer.emit(OperationFinished(state.value, result, error))
            running.writer.close(state.value)
            del self._running[operation]
            self._threads.pop(operation, None)

    def cancel(self, operation: str) -> Operation:
        """Ask a running operation to stop at its next step; its record.
        NotFound when there is none; OperationEnded when it has ended."""
        with self._lock:
            running = self._running.get(operation)
            if running is None:
                found = self.get(operation)
                raise OperationEnded(f"operation {operation} has ended ({found.state.value})")
            if not running.cancellation.cancelled:
                running.writer.emit(OperationCancelRequested())
                running.writer.flush()
                running.cancellation.cancel()
        return self.get(operation)

    def answer(self, operation: str, question_id: str, answer: str) -> Operation:
        """Answer the question `question_id` the running `operation` waits
        on with `answer`, one of its choices; its record. NotFound when
        there is no such operation; OperationEnded when it has ended;
        NoSuchQuestion when it waits for no answer to that question."""
        with self._lock:
            running = self._running.get(operation)
            if running is None:
                found = self.get(operation)
                raise OperationEnded(f"operation {operation} has ended ({found.state.value})")
            waiting = running.questions.get(question_id)
            if waiting is None:
                raise NoSuchQuestion(f"operation {operation} waits for no answer to question {question_id!r}")
            if answer not in waiting.question.choices:
                raise HpcError(f"the answer {answer!r} is not one of {list(waiting.question.choices)}")
            self._answered(running, question_id, answer, "client")
        return self.get(operation)

    def _ask(self, running: "_Running", question: Question) -> str:
        """The action's question, in its log until answered (`answer`), timed
        out (its default) or cancelled (OperationCancelled)."""
        question_id = secrets.token_hex(6)
        waiting = _Waiting(question)
        with self._lock:
            running.questions[question_id] = waiting
            running.writer.emit(OperationQuestionAsked(
                question_id, question.kind.value, question.text, list(question.choices),
                question.default, self._answer_within, question.details))
            running.writer.flush()
        until = self._clock() + self._answer_within
        while not waiting.answered.wait(_WAKE_EVERY):
            with self._lock:
                if waiting.answered.is_set():
                    break
                if running.cancellation.cancelled:
                    self._answered(running, question_id, question.default, "cancelled")
                    raise OperationCancelled(f"cancelled while waiting for an answer: {question.text}")
                if self._clock() >= until:
                    self._answered(running, question_id, question.default, "timed_out")
                    break
        return waiting.answer

    def _answered(self, running: "_Running", question_id: str, answer: str, by: str) -> None:
        """Under the lock: the question is answered, in the log too."""
        waiting = running.questions.pop(question_id)
        waiting.answer = answer
        running.writer.emit(OperationQuestionAnswered(question_id, answer, by))
        running.writer.flush()
        waiting.answered.set()

    def wait(self, operation: str, timeout: float | None = None) -> Operation:
        """The record once the operation ended (or `timeout` passed)."""
        with self._lock:
            thread = self._threads.get(operation)
        if thread is not None:
            thread.join(timeout)
        return self.get(operation)

    # -- records: read from the logs --------------------------------------------------

    def get(self, operation: str) -> Operation:
        found = self._read(self._folder(operation))
        if found is None:
            raise NotFound(f"no operation {operation!r}")
        return found

    def listing(self, *, mission: str | None = None) -> list[Operation]:
        """Every operation kept, newest first (of `mission`, when given)."""
        found = []
        for folder in sorted(self.root.iterdir(), reverse=True):
            operation = self._read(folder) if folder.is_dir() else None
            if operation is not None and (mission is None or operation.mission == mission):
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

    def _read(self, folder: Path) -> Operation | None:
        """The operation whose log is in `folder`, as its log says; None
        when there is none (no log, or one that does not say what it is)."""
        log = folder / EVENTS_FILE
        if not log.is_file():
            return None
        operation = folder.name
        # Asked before reading, not after: an operation that ends while its
        # log is read is then still this bridge's (running, or ended if the
        # read saw its end), never taken for one a stopped bridge left.
        gone = operation not in self._running
        snapshot = events.EventReader(events.FileStore(log)).snapshot(producer_gone=lambda: gone)
        header = _header(snapshot, folder)
        if header is None:
            return None
        kind, mission, summary, created = header
        if mission is None and (made := snapshot.get("operation.mission")) is not None:
            mission = made.data["mission"]
        finished = snapshot.get("operation.finished")
        if snapshot.closed is not None and finished is not None:
            state = OperationState(finished.data["state"])
            ended = _time(snapshot.get("writer.closed") or finished)
            result, error = finished.data.get("result"), finished.data.get("error")
        elif snapshot.closed is not None or snapshot.abandoned:
            # Cut short: a bridge that stopped (its writer gone), or a log
            # closed without saying how it ended.
            state, result, error = OperationState.INTERRUPTED, None, None
            ended = max(_time(event) for event in snapshot.latest.values())
        else:
            state, ended, result, error = OperationState.RUNNING, None, None, None
        return Operation(operation, kind, mission, state, summary, created, ended,
                         snapshot.get("operation.cancel_requested") is not None, result, error,
                         _waiting_question(snapshot) if state is OperationState.RUNNING else None)

    def _forget_ended(self, kept_for: timedelta) -> None:
        """When the bridge starts: operations that ended more than `kept_for`
        ago are removed."""
        oldest = _now() - kept_for
        for operation in self.listing():
            if operation.finished is not None and operation.finished < oldest:
                shutil.rmtree(self.root / operation.operation, ignore_errors=True)


@dataclass
class _Waiting:
    """A question an operation waits on, and its answer once given."""

    question: Question
    answered: threading.Event = field(default_factory=threading.Event)
    answer: str | None = None


@dataclass(frozen=True)
class _Running:
    """What this bridge holds of an operation it runs."""

    cancellation: Cancellation
    writer: events.EventWriter
    #: The question it waits on, by id (at most one at a time).
    questions: dict[str, _Waiting] = field(default_factory=dict)


def _waiting_question(snapshot) -> dict | None:
    """The question a running operation's log says it waits on: the last
    one asked, unless answered."""
    asked = snapshot.get("operation.question_asked")
    if asked is None:
        return None
    answered = snapshot.get("operation.question_answered")
    if answered is not None and answered.data["question_id"] == asked.data["question_id"]:
        return None
    answer_by = _time(asked) + timedelta(seconds=asked.data["timeout_seconds"])
    return {**asked.data, "answer_by": answer_by.isoformat()}


def _time(event: events.Event) -> datetime:
    return datetime.fromisoformat(event.time)


def _header(snapshot, folder: Path) -> tuple[str, str | None, Any, datetime] | None:
    """What an operation is: (kind, mission, summary, created), from its
    `operation.started`, or for one written before that event existed, from
    its earlier record."""
    started = snapshot.get("operation.started")
    if started is not None:
        return (started.data["kind"], started.data.get("mission"), started.data.get("summary"),
                _time(started))
    try:
        earlier = Operation.from_json(json.loads((folder / EARLIER_RECORD_FILE).read_text()))
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return earlier.kind, earlier.mission, earlier.summary, earlier.created
