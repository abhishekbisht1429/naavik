"""How an action says what it is doing while it runs.

An action never prints: it tells its `Reporter`. The command line prints
each event as it comes (`ConsoleReporter`), in the order it always did; the
bridge streams them to its clients; `RecordingReporter` keeps them.
"""

from __future__ import annotations

import sys
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Literal, Protocol

EventKind = Literal["progress", "info", "note", "warning"]


class Reporter(Protocol):
    #: Whether a tool may draw its own live line (rsync's progress) on this
    #: process's standard error when that is a terminal; when False its
    #: progress comes as `progress` events instead.
    live_terminal: bool

    def progress(self, text: str) -> None:
        """A step of a slow operation (staging, checking, transferring)."""

    def info(self, text: str) -> None:
        """A line of what the action did or found."""

    def note(self, text: str, *, diagnostic: bool = False) -> None:
        """Something worth knowing about the result; `diagnostic`: about how
        the command was set up instead (which hosts file was read)."""

    def warning(self, text: str) -> None:
        """Something that may be wrong but did not stop the action."""


class ConsoleReporter:
    """The command line's reporter: each event printed as it comes."""

    live_terminal = True

    def progress(self, text: str) -> None:
        stamp = datetime.now(timezone.utc).strftime("%H:%M:%S")
        print(f"[{stamp}] {text}", flush=True)

    def info(self, text: str) -> None:
        print(text)

    def note(self, text: str, *, diagnostic: bool = False) -> None:
        print(f"note: {text}", file=sys.stderr if diagnostic else sys.stdout)

    def warning(self, text: str) -> None:
        print(f"warning: {text}", file=sys.stderr)


@dataclass(frozen=True)
class Event:
    kind: EventKind
    text: str
    diagnostic: bool = False


@dataclass
class RecordingReporter:
    """Keeps every event, in order (a client that reports them later, tests)."""

    events: list[Event] = field(default_factory=list)
    live_terminal: bool = False

    def progress(self, text: str) -> None:
        self.events.append(Event("progress", text))

    def info(self, text: str) -> None:
        self.events.append(Event("info", text))

    def note(self, text: str, *, diagnostic: bool = False) -> None:
        self.events.append(Event("note", text, diagnostic))

    def warning(self, text: str) -> None:
        self.events.append(Event("warning", text))

    def texts(self, kind: EventKind) -> list[str]:
        return [event.text for event in self.events if event.kind == kind]
