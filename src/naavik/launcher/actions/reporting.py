"""How an action says what it is doing while it runs.

An action never prints: it tells its `Reporter`. Each report is an
operation event (`operation.progress`, `.info`, `.note`, `.warning`;
`naavik.events`). An `OperationReporter` delivers it, in order and in the
action's own thread, to its listeners, and appends it to an operation's
`EventWriter` when given one (the bridge follows that log). The command line's
`ConsoleReporter` is an `OperationReporter` whose listener prints each event
as it comes (`print_operation_event`), in the order it always did;
`RecordingReporter` keeps them.
"""

from __future__ import annotations

import sys
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Callable, Literal, Protocol, Sequence

from naavik import events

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


#: Every report an action makes, as its event type.
OperationReport = OperationProgress | OperationInfo | OperationNote | OperationWarning

_KINDS: dict[type, EventKind] = {OperationProgress: "progress", OperationInfo: "info",
                                 OperationNote: "note", OperationWarning: "warning"}


class OperationReporter:
    """A `Reporter` whose reports are operation events: each goes to every
    listener (called with the event's data, in this thread, in order), then
    to `log` when given."""

    def __init__(self, log: events.EventWriter | None = None, *,
                 listeners: Sequence[Callable[[OperationReport], None]] = (),
                 live_terminal: bool = False, client: str = "cli",
                 on_mission: Callable[[str], None] = lambda mission: None):
        self.on_mission = on_mission
        self.client = client
        self.log = log
        self.listeners = list(listeners)
        self.live_terminal = live_terminal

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

    def mission(self, mission: str) -> None:
        self.on_mission(mission)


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
    """Keeps every event, in order (a client that reports them later, tests)."""

    events: list[Event] = field(default_factory=list)
    live_terminal: bool = False
    log: events.EventWriter | None = None

    def __post_init__(self):
        OperationReporter.__init__(self, self.log, listeners=[self._keep],
                                   live_terminal=self.live_terminal)

    def _keep(self, data: OperationReport) -> None:
        self.events.append(Event.of(data))

    def texts(self, kind: EventKind) -> list[str]:
        return [event.text for event in self.events if event.kind == kind]
