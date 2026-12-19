"""How an action says what it is doing while it runs.

An action never prints: it tells its `Reporter`. Each report is an
operation event (`operation.progress`, `.info`, `.note`, `.warning`, and
`.amount_done` for how far a long step is; `naavik.events`). An
`OperationReporter` delivers it, in order and in the action's own thread,
to its listeners, and appends it to an operation's
`EventWriter` when given one (the bridge follows that log). The command line's
`ConsoleReporter` is an `OperationReporter` whose listener prints each event
as it comes (`print_operation_event`), in the order it always did;
`RecordingReporter` keeps them.
"""

from __future__ import annotations

import sys
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from enum import Enum
from typing import Callable, Literal, Protocol, Sequence

from naavik import events
from naavik.launcher.errors import HpcError
from naavik.launcher.ports import TransferProgress

EventKind = Literal["progress", "info", "note", "warning"]


class Reporter(Protocol):
    #: Whether a tool may draw its own live line (rsync's progress) on this
    #: process's standard error when that is a terminal; when False its
    #: progress comes as `progress` events instead.
    live_terminal: bool
    #: Who asked for the action ("cli", "bridge"): what it holds says so.
    client: str

    def progress(self, text: str) -> None:
        """A step of a slow operation (staging, checking, transferring)."""

    def info(self, text: str) -> None:
        """A line of what the action did or found."""

    def note(self, text: str, *, diagnostic: bool = False) -> None:
        """Something worth knowing about the result; `diagnostic`: about how
        the command was set up instead (which hosts file was read)."""

    def warning(self, text: str) -> None:
        """Something that may be wrong but did not stop the action."""

    def amount_done(self, data: "OperationAmountDone") -> None:
        """How far a long step is (`AmountProgress` makes these, throttled)."""

    def ask(self, question: "Question") -> str:
        """Wait for the client's answer to `question`: one of its `choices`
        (its `default` when nobody answers in time). OperationCancelled when
        the action is cancelled meanwhile; QuestionsNotAnswered when the
        client cannot answer questions."""

    def mission(self, mission: str) -> None:
        """The mission the action acts on, once it has one (a launch makes it)."""


# The operation events an action reports.

@events.event_type("operation.progress")
@dataclass(frozen=True)
class OperationProgress:
    text: str


@events.event_type("operation.info")
@dataclass(frozen=True)
class OperationInfo:
    text: str


@events.event_type("operation.note")
@dataclass(frozen=True)
class OperationNote:
    text: str
    #: About how the command was set up, not about its result.
    diagnostic: bool = False


@events.event_type("operation.warning")
@dataclass(frozen=True)
class OperationWarning:
    text: str


class AmountActivity(str, Enum):
    """What a long step that tells how far it is does (`OperationAmountDone.activity`)."""

    #: Reading an upload source's files for its content key (`compile.content`).
    CHECK_UPLOAD_SOURCE = "check_upload_source"
    #: Copying an upload source to the host (`ports.FileTransfer.sync`): bytes in place.
    UPLOAD = "upload"
    #: Copying files from a host to this machine (`ports.FileTransfer.fetch`):
    #: bytes in place here.
    DOWNLOAD = "download"


@events.event_type("operation.amount_done")
@dataclass(frozen=True)
class OperationAmountDone:
    """How far a long step is: `done` of `total` `unit`s of `activity` on
    `target`. Every one is kept (delivery "all"): its producers
    (`AmountProgress`, `upload_amounts`) already tell at most a few a second,
    so a step's last one (`finished`) is never coalesced away."""

    #: An `AmountActivity` value.
    activity: str
    #: What the step works on (`check_upload_source`: the local path; `upload`: the host path).
    target: str
    done: int
    #: None: not known.
    total: int | None
    unit: str
    #: Bytes behind `done`, when the step counts them.
    bytes_done: int | None = None
    #: Seconds since the step started.
    elapsed_seconds: float = 0.0
    #: The step's last report.
    finished: bool = False
    #: What the activity tells besides (`check_upload_source`: `newly_hashed`,
    #: the files read and hashed, not found unchanged in the hash cache).
    details: dict = field(default_factory=dict)


class QuestionKind(str, Enum):
    """What an action asks its client (`Question.kind`)."""

    #: Whether to upload the pending data and launch (`Question.details`: the
    #: uploads, their sizes and the host's confirmation threshold).
    CONFIRM_UPLOADS = "confirm_uploads"


@dataclass(frozen=True)
class Question:
    """What an action asks its client (`Reporter.ask`), and how it may be
    answered: one of `choices`; `default` (one of them) when nobody
    answers in time."""

    kind: QuestionKind
    text: str
    choices: tuple[str, ...]
    default: str
    details: dict = field(default_factory=dict)

    def __post_init__(self):
        if self.default not in self.choices:
            raise ValueError(f"question {self.kind.value}: default {self.default!r} is not one of "
                             f"its choices {list(self.choices)}")


@events.event_type("operation.question_asked")
@dataclass(frozen=True)
class OperationQuestionAsked:
    """The action waits for its client's answer to a `Question`, until
    `timeout_seconds` after this event, when `default` is taken."""

    question_id: str
    #: A `QuestionKind` value.
    question: str
    text: str
    choices: list[str]
    default: str
    timeout_seconds: float
    details: dict = field(default_factory=dict)


#: `OperationQuestionAnswered.by`: who answered.
ANSWERED_BY = ("client", "timed_out", "cancelled")


@events.event_type("operation.question_answered")
@dataclass(frozen=True)
class OperationQuestionAnswered:
    """How an asked question was answered: `by` the client, or its
    default taken when it `timed_out` or the operation was `cancelled`."""

    question_id: str
    answer: str
    by: str


class QuestionsNotAnswered(HpcError):
    """The action asked a question its client cannot answer."""


#: Every report an action makes, as its event type.
OperationReport = (OperationProgress | OperationInfo | OperationNote | OperationWarning
                   | OperationAmountDone)

_KINDS: dict[type, EventKind] = {OperationProgress: "progress", OperationInfo: "info",
                                 OperationNote: "note", OperationWarning: "warning"}


class OperationReporter:
    """A `Reporter` whose reports are operation events: each goes to every
    listener (called with the event's data, in this thread, in order), then
    to `log` when given."""

    def __init__(self, log: events.EventWriter | None = None, *,
                 listeners: Sequence[Callable[[OperationReport], None]] = (),
                 live_terminal: bool = False, client: str = "cli",
                 on_mission: Callable[[str], None] = lambda mission: None,
                 asker: Callable[[Question], str] | None = None):
        self.on_mission = on_mission
        self.client = client
        self.log = log
        self.listeners = list(listeners)
        self.live_terminal = live_terminal
        #: How a question reaches the client and its answer comes back (the
        #: bridge's operation); None: this client answers none.
        self.asker = asker

    def _report(self, data: OperationReport) -> None:
        for listener in self.listeners:
            listener(data)
        if self.log is not None:
            self.log.emit(data)

    def progress(self, text: str) -> None:
        self._report(OperationProgress(text))

    def info(self, text: str) -> None:
        self._report(OperationInfo(text))

    def note(self, text: str, *, diagnostic: bool = False) -> None:
        self._report(OperationNote(text, diagnostic))

    def warning(self, text: str) -> None:
        self._report(OperationWarning(text))

    def amount_done(self, data: OperationAmountDone) -> None:
        self._report(data)

    def ask(self, question: Question) -> str:
        if self.asker is None:
            raise QuestionsNotAnswered(f"{question.text} (this {self.client} client answers no questions)")
        answer = self.asker(question)
        if answer not in question.choices:
            raise HpcError(f"question {question.kind.value}: the answer {answer!r} is not one of "
                           f"{list(question.choices)}")
        return answer

    def mission(self, mission: str) -> None:
        self.on_mission(mission)


def format_size(value: int) -> str:
    """A byte count as people read it (`1.5 GiB`)."""
    size = float(value)
    for unit in ("B", "KiB", "MiB", "GiB"):
        if size < 1024:
            return f"{int(size)} B" if unit == "B" else f"{size:.1f} {unit}"
        size /= 1024
    return f"{size:.1f} TiB"


def describe_amount(data: OperationAmountDone) -> str:
    """One line saying how far `data`'s step is."""
    if data.activity == AmountActivity.CHECK_UPLOAD_SOURCE.value:
        hashed = data.details.get("newly_hashed")
        # A run over cached files only compares timestamps; say so, or it
        # looks like the whole dataset is hashed again.
        verb = "hashing" if hashed is None else "checking"
        line = (f"[hpc] {verb} {data.target} (upload source): {data.done:,}/{data.total or 0:,} files, "
                f"{format_size(data.bytes_done or 0)}")
        if hashed is not None:
            line += f" ({hashed:,} hashed, {data.done - hashed:,} unchanged since the last run)"
    elif data.activity == AmountActivity.UPLOAD.value and data.details.get("checking"):
        of = "" if data.total is None else f" ({format_size(data.total)})"
        line = f"uploading to {data.target}: checking which files are there already{of}"
    elif data.activity == AmountActivity.UPLOAD.value:
        of = "" if data.total is None else f" of {format_size(data.total)}"
        line = f"uploading to {data.target}: {format_size(data.done)}{of} in place"
        rate, left = data.details.get("bytes_per_second"), data.details.get("seconds_left")
        if rate and not data.finished:
            line += f", {format_size(rate)}/s"
        if left is not None and not data.finished:
            line += f", about {_duration(left)} left"
    else:
        total = "" if data.total is None else f"/{data.total:,}"
        line = f"{data.activity} {data.target}: {data.done:,}{total} {data.unit}"
    if data.finished:
        line += f", done in {data.elapsed_seconds:.0f}s"
    return line


def _duration(seconds: float) -> str:
    minutes, seconds = divmod(int(seconds), 60)
    hours, minutes = divmod(minutes, 60)
    return f"{hours}:{minutes:02d}:{seconds:02d}"


def upload_amounts(report: Reporter) -> Callable[[TransferProgress], None]:
    """How far each copy to the host is (a transfer's `TransferProgress`),
    told to `report` as `OperationAmountDone` (activity `upload`, in bytes;
    `download` for a copy from the host to this machine): the time left is
    the rest of the source's size at the current rate."""
    def tell(progress: TransferProgress) -> None:
        details: dict = {"checking": True} if progress.checking else {}
        if progress.bytes_per_second:
            details["bytes_per_second"] = progress.bytes_per_second
            if progress.size is not None:
                details["seconds_left"] = max(progress.size - progress.bytes_in_place, 0) / progress.bytes_per_second
        activity = AmountActivity.DOWNLOAD if progress.download else AmountActivity.UPLOAD
        report.amount_done(OperationAmountDone(
            activity.value, progress.destination, progress.bytes_in_place, progress.size, "bytes",
            bytes_done=progress.bytes_in_place, elapsed_seconds=progress.elapsed_seconds,
            finished=progress.finished, details=details))

    return tell


class AmountProgress:
    """Turns a long step's per-item calls into `OperationAmountDone` reports
    given to `tell`: none until the step has taken `delay` seconds (a quick
    one stays quiet), then at most one per `interval` seconds, and its last
    one once any was told. Called as `(target, done, total, size, newly_hashed)`,
    the signature `compile.content.content_summary` reports with."""

    def __init__(self, tell: Callable[[OperationAmountDone], None], activity: AmountActivity, *,
                 unit: str = "files", delay: float = 1.0, interval: float = 0.5,
                 clock: Callable[[], float] | None = None):
        self.tell, self.activity, self.unit = tell, activity, unit
        #: None: `time.monotonic`, read at each call.
        self.delay, self.interval, self.clock = delay, interval, clock
        self._target = None

    def __call__(self, target: str, done: int, total: int | None, size: int | None = None,
                 newly_hashed: int | None = None) -> None:
        now = (self.clock or time.monotonic)()
        if target != self._target:
            self._target, self._started, self._last, self._shown = target, now, None, False
        finished = total is not None and done == total
        if now - self._started < self.delay and not (finished and self._shown):
            return
        if not finished and self._last is not None and now - self._last < self.interval:
            return
        self._last, self._shown = now, True
        self.tell(OperationAmountDone(
            self.activity.value, target, done, total, self.unit, bytes_done=size,
            elapsed_seconds=now - self._started, finished=finished,
            details={} if newly_hashed is None else {"newly_hashed": newly_hashed}))


class AmountLine:
    """The command line's rendering of `operation.amount_done` on `stream`
    (standard error by default, looked up when written): on a terminal one
    line rewritten in place; otherwise a line when a step is first told,
    then at most one per `log_interval` seconds, and its last one."""

    def __init__(self, stream=None, *, log_interval: float = 15.0,
                 clock: Callable[[], float] = time.monotonic):
        self._stream, self.log_interval, self.clock = stream, log_interval, clock
        self._printed: dict[tuple[str, str], float] = {}

    def __call__(self, data: OperationAmountDone) -> None:
        stream = self._stream or sys.stderr
        line = describe_amount(data)
        if stream.isatty():
            stream.write("\r\033[K" + line + ("\n" if data.finished else ""))
        else:
            now, step = self.clock(), (data.activity, data.target)
            last = self._printed.get(step)
            if not data.finished and last is not None and now - last < self.log_interval:
                return
            self._printed[step] = now
            stream.write(line + "\n")
        stream.flush()


_AMOUNT_LINE = AmountLine()


def print_operation_event(data: OperationReport) -> None:
    """The command line's rendering of one operation event (a progress step
    stamped with the time it is printed)."""
    if isinstance(data, OperationProgress):
        stamp = datetime.now(timezone.utc).strftime("%H:%M:%S")
        print(f"[{stamp}] {data.text}", flush=True)
    elif isinstance(data, OperationInfo):
        print(data.text)
    elif isinstance(data, OperationNote):
        print(f"note: {data.text}", file=sys.stderr if data.diagnostic else sys.stdout)
    elif isinstance(data, OperationWarning):
        print(f"warning: {data.text}", file=sys.stderr)
    elif isinstance(data, OperationAmountDone):
        _AMOUNT_LINE(data)
    else:
        raise TypeError(f"not an operation event: {data!r}")


class ConsoleReporter(OperationReporter):
    """The command line's reporter: each event printed as it comes (and
    appended to `log` too, when given)."""

    def __init__(self, log: events.EventWriter | None = None):
        super().__init__(log, listeners=[print_operation_event], live_terminal=True)


@dataclass(frozen=True)
class Event:
    """A report as `RecordingReporter` keeps it."""

    kind: EventKind
    text: str
    diagnostic: bool = False

    @classmethod
    def of(cls, data: OperationReport) -> "Event":
        return cls(_KINDS[type(data)], data.text, getattr(data, "diagnostic", False))


@dataclass
class RecordingReporter(OperationReporter):
    """Keeps every event, in order (a client that reports them later, tests):
    the reports with a text in `events`, how far long steps were in `amounts`."""

    events: list[Event] = field(default_factory=list)
    live_terminal: bool = False
    log: events.EventWriter | None = None
    amounts: list[OperationAmountDone] = field(default_factory=list)

    def __post_init__(self):
        OperationReporter.__init__(self, self.log, listeners=[self._keep],
                                   live_terminal=self.live_terminal)

    def _keep(self, data: OperationReport) -> None:
        if isinstance(data, OperationAmountDone):
            self.amounts.append(data)
        else:
            self.events.append(Event.of(data))

    def texts(self, kind: EventKind) -> list[str]:
        return [event.text for event in self.events if event.kind == kind]
