"""`EventFileFormat`: how a `FileStore` lays its events out in its file.

`FileStore` owns everything that does not depend on the layout -- the
lock, cursors, epochs, the summary beside the file, reading another
machine's file, repairing a partly written end -- and asks its format
only to frame, encode and decode records. A format is one class:
- `JsonLinesFormat`: one JSON object per line (every store so far);
- a binary format (MessagePack, protobuf) later: length-prefixed records
  with a checksum, after a magic `header` that `recognises` it.

A record is a format's unit: one event with its framing (a line and its
newline). Offsets a store keeps are of records' starts, so a cursor's
position stays a byte offset whatever the format.
"""

from __future__ import annotations

import json
from abc import ABC, abstractmethod
from typing import ClassVar

from naavik.events.event import Event


class EventFileFormat(ABC):
    """How events are laid out in a store's file."""

    #: Its name, as messages say it.
    name: ClassVar[str]
    #: What a file in this format starts with (written when the file is
    #: created); its records follow. Empty: none.
    header: ClassVar[bytes] = b""

    @abstractmethod
    def encode(self, events: list[Event]) -> bytes:
        """`events` as records, in order."""

    @abstractmethod
    def split(self, data: bytes) -> tuple[list[bytes], bytes]:
        """The complete records `data` starts with (each with its framing),
        and what follows them: a record written partly, or nothing."""

    @abstractmethod
    def decode(self, record: bytes) -> Event:
        """The event of one record; ValueError (or UnicodeDecodeError) when
        it is corrupt."""

    @abstractmethod
    def tail_records(self, data: bytes, at_start: bool) -> list[bytes]:
        """The complete records in `data`, read from somewhere in the file
        (`at_start`: from where its records start), found again past a
        record cut by where the read began."""

    @abstractmethod
    def recognises(self, head: bytes) -> bool:
        """Whether a file starting with `head` (its first bytes, not empty)
        is in this format."""


class JsonLinesFormat(EventFileFormat):
    """One compact JSON object per line (`Event.as_json`)."""

    name = "json-lines"

    def encode(self, events: list[Event]) -> bytes:
        return b"".join(json.dumps(event.as_json(), separators=(",", ":")).encode() + b"\n"
                        for event in events)

    def split(self, data: bytes) -> tuple[list[bytes], bytes]:
        *complete, pending = data.split(b"\n")
        return [line + b"\n" for line in complete], pending

    def decode(self, record: bytes) -> Event:
        return Event.from_json(json.loads(record))

    def tail_records(self, data: bytes, at_start: bool) -> list[bytes]:
        lines = data.split(b"\n")[:-1]           # the last piece is partial or empty
        if not at_start:
            lines = lines[1:]                     # the first may be cut
        return [line + b"\n" for line in lines]

    def recognises(self, head: bytes) -> bool:
        # Any text: a store whose first line is damaged is still read, its
        # damaged lines skipped. Tried last, after the formats with a header.
        return True


JSON_LINES = JsonLinesFormat()

#: The formats a store's file is recognised as, tried in order: those with
#: a header first, JSON lines (which takes any file) last.
EVENT_FILE_FORMATS: tuple[EventFileFormat, ...] = (JSON_LINES,)


def recognised_format(head: bytes) -> EventFileFormat:
    """The format of a file starting with `head` (not empty)."""
    return next(candidate for candidate in EVENT_FILE_FORMATS if candidate.recognises(head))


__all__ = ["EVENT_FILE_FORMATS", "EventFileFormat", "JSON_LINES", "JsonLinesFormat", "recognised_format"]
