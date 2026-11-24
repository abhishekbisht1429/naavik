"""Where a log's events live: the `EventStore` contract and its backends.

The contract assumes no encoding and no event size: JSON lines and "small
events" are properties of the file backend only, so later backends (a
metrics store with its own format) fit the same contract. Readers may gain
methods additively; existing calls never change.

Backends here:
- `MemoryStore`: a ring buffer in this process; gone with it.
- `FileStore`: JSON lines; durable; readable by anyone, remotely too.
- `TeeStore`: memory + file, for the producer's own process.
- `TextOutputStore`: read-only, over captured program output; its events
  are chunks of text and its cursor position is a byte offset.
"""

from __future__ import annotations

import collections
import json
import os
import threading
import time
import uuid
from abc import ABC, abstractmethod
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Callable, Iterable

from naavik.events.event import (
    Cursor, Durability, Event, Guarantees, RECORDED, ReadResult,
)

#: How often a store without notifications looks for new events (seconds).
POLL_INTERVAL = 0.05


class ReadOnlyStore(TypeError):
    """Appending to a store nobody in this process writes."""


@dataclass(frozen=True)
class ResumePoint:
    """Where a writer opening a store continues."""

    #: The last epoch and seq in the store (0, 0 when empty).
    epoch: int
    seq: int
    #: Bytes after the last complete event, cut on opening.
    bytes_dropped: int = 0


class EventStore(ABC):
    """One log's events. Only its one writer appends; anyone reads."""

    @property
    @abstractmethod
    def guarantees(self) -> Guarantees: ...

    @abstractmethod
    def identity(self) -> str:
        """Changes when the store is replaced (a cursor from before then
        finds its place again by seq)."""

    @abstractmethod
    def read(self, since: Cursor | None = None, limit: int = 1000) -> ReadResult:
        """Up to `limit` events after `since` (from the earliest kept when
        None). Never returns a partly written event."""

    @abstractmethod
    def earliest(self) -> int:
        """The seq of the earliest event kept (retention); last seq + 1 when
        there is none."""

    @abstractmethod
    def wait(self, cursor: Cursor | None, timeout: float) -> bool:
        """Block until there may be events after `cursor`, or `timeout`
        passes; True when there may be."""

    @abstractmethod
    def closed(self) -> str | None:
        """The outcome when the last event closed the log, else None."""

    # The writer's side.

    def resume_point(self) -> ResumePoint:
        raise ReadOnlyStore(f"{type(self).__name__} is read-only")

    def append(self, events: list[Event]) -> None:
        raise ReadOnlyStore(f"{type(self).__name__} is read-only")

    def flush(self) -> None:
        """Make what was appended durable, as far as the store can."""

    def close(self) -> None:
        """The writer is done with the store."""


def _after(events: Iterable[Event], since: Cursor | None) -> list[Event]:
    floor = since.seq if since is not None else 0
    return [event for event in events if event.seq > floor]


class MemoryStore(EventStore):
    """The latest `capacity` events, in this process."""

    def __init__(self, capacity: int = 10_000):
        if capacity < 1:
            raise ValueError("capacity must be at least 1")
        self._events: collections.deque[Event] = collections.deque(maxlen=capacity)
        self._capacity = capacity
        self._identity = f"memory:{uuid.uuid4().hex}"
        self._changed = threading.Condition()
        self._last = (0, 0)

    @property
    def guarantees(self) -> Guarantees:
        return Guarantees(Durability.PROCESS, self._capacity)

    def identity(self) -> str:
        return self._identity

    def resume_point(self) -> ResumePoint:
        return ResumePoint(*self._last)

    def append(self, events: list[Event]) -> None:
        with self._changed:
            self._events.extend(events)
            if events:
                self._last = events[-1].key
            self._changed.notify_all()

    def earliest(self) -> int:
        with self._changed:
            return self._events[0].seq if self._events else self._last[1] + 1

    def read(self, since: Cursor | None = None, limit: int = 1000) -> ReadResult:
        with self._changed:
            kept = list(self._events)
            earliest = kept[0].seq if kept else self._last[1] + 1
        events = _after(kept, since)[:limit]
        reset = since is not None and since.seq + 1 < earliest
        return ReadResult(events, self._cursor_after(events, since), reset)

    def _cursor_after(self, events: list[Event], since: Cursor | None) -> Cursor:
        if events:
            last = events[-1]
            return Cursor(self._identity, last.epoch, last.seq, last.seq)
        if since is None:
            return Cursor(self._identity)
        return replace(since, identity=self._identity)

    def wait(self, cursor: Cursor | None, timeout: float) -> bool:
        floor = cursor.seq if cursor is not None else 0
        with self._changed:
            return self._changed.wait_for(lambda: self._last[1] > floor, timeout)

    def closed(self) -> str | None:
        with self._changed:
            last = self._events[-1] if self._events else None
        return last.data.get("outcome") if last is not None and last.type == "log.closed" else None


def _file_identity(path: Path) -> str | None:
    try:
        status = path.stat()
    except FileNotFoundError:
        return None
    return f"file:{status.st_dev}:{status.st_ino}"


def _wait_for_growth(path: Path, cursor: Cursor | None, timeout: float) -> bool:
    """Poll until `path` exists past `cursor` (or was replaced)."""
    deadline = time.monotonic() + timeout
    while True:
        identity = _file_identity(path)
        if identity is not None:
            if cursor is None or identity != cursor.identity:
                return True
            try:
                if path.stat().st_size > cursor.position:
                    return True
            except FileNotFoundError:
                pass
        if time.monotonic() >= deadline:
            return False
        time.sleep(POLL_INTERVAL)


def summary_path(path: Path) -> Path:
    """Where `FileStore(path)` keeps its summary (`events.jsonl` ->
    `events.summary.json`)."""
    return path.with_name(f"{path.stem}.summary.json")


class FileStore(EventStore):
    """JSON lines in one file; a summary beside it, so a new reader need not
    replay months of events (`summary()`)."""

    #: How much of the end of the file `closed()` looks at.
    _TAIL = 64 * 1024

    def __init__(self, path: str | os.PathLike, *, durability: Durability = Durability.DISK,
                 on_warning: Callable[[str], None] | None = None):
        self.path = Path(path)
        self._durability = Durability(durability)
        self._warn = on_warning or (lambda message: None)
        self._warned: set[int] = set()
        self._handle = None
        self._summary: dict | None = None
        self._position = 0

    @property
    def guarantees(self) -> Guarantees:
        return Guarantees(self._durability)

    def identity(self) -> str:
        return _file_identity(self.path) or f"missing:{self.path}"

    # Reading.

    def _lines(self, start: int):
        """(offset, end, line) for every complete line from `start`."""
        with open(self.path, "rb") as handle:
            handle.seek(start)
            offset = start
            for line in handle:
                if not line.endswith(b"\n"):
                    return          # written partly: it waits for the rest
                end = offset + len(line)
                yield offset, end, line
                offset = end

    def _parse(self, offset: int, line: bytes) -> Event | None:
        try:
            return Event.from_json(json.loads(line))
        except (ValueError, UnicodeDecodeError) as error:
            if offset not in self._warned:
                self._warned.add(offset)
                self._warn(f"{self.path}: skipping the corrupt event at byte {offset} ({error})")
            return None

    def read(self, since: Cursor | None = None, limit: int = 1000) -> ReadResult:
        identity = _file_identity(self.path)
        if identity is None:
            return ReadResult([], since or Cursor(self.identity()))
        start, floor = 0, (since.seq if since is not None else 0)
        if since is not None and since.identity == identity and 0 < since.position \
                <= self.path.stat().st_size:
            start, floor = since.position, None       # the hint is exact
        events: list[Event] = []
        position = start
        try:
            for offset, end, line in self._lines(start):
                position = end
                event = self._parse(offset, line)
                if event is None or (floor is not None and event.seq <= floor):
                    continue
                events.append(event)
                if len(events) >= limit:
                    break
        except FileNotFoundError:
            pass
        reset = bool(since is not None and floor is not None and events
                     and events[0].seq > since.seq + 1)
        if events:
            last = events[-1]
            cursor = Cursor(identity, last.epoch, last.seq, position)
        elif since is not None:
            cursor = Cursor(identity, since.epoch, since.seq, position)
        else:
            cursor = Cursor(identity, 0, 0, position)
        return ReadResult(events, cursor, reset)

    def earliest(self) -> int:
        if _file_identity(self.path) is None:
            return 1
        for offset, _, line in self._lines(0):
            event = self._parse(offset, line)
            if event is not None:
                return event.seq
        return self._last_key()[1] + 1

    def wait(self, cursor: Cursor | None, timeout: float) -> bool:
        return _wait_for_growth(self.path, cursor, timeout)

    def _tail_events(self) -> list[Event]:
        try:
            size = self.path.stat().st_size
            with open(self.path, "rb") as handle:
                start = max(0, size - self._TAIL)
                handle.seek(start)
                data = handle.read()
        except FileNotFoundError:
            return []
        lines = data.split(b"\n")[:-1]           # the last piece is partial or empty
        if start > 0:
            lines = lines[1:]                     # the first may be cut
        events = []
        for line in lines:
            try:
                events.append(Event.from_json(json.loads(line)))
            except (ValueError, UnicodeDecodeError):
                continue
        return events

    def _last_key(self) -> tuple[int, int]:
        events = self._tail_events()
        return events[-1].key if events else (0, 0)

    def closed(self) -> str | None:
        events = self._tail_events()
        last = events[-1] if events else None
        return last.data.get("outcome") if last is not None and last.type == "log.closed" else None

    def summary(self) -> dict | None:
        """What a writer last summarised: `position` (bytes covered), `last`
        [epoch, seq], `latest` (the last event of each type), `closed` (the
        outcome, or None), `newest_epoch` and `conflicting_writers`; None
        when there is none, or it belongs to a replaced file."""
        try:
            raw = json.loads(summary_path(self.path).read_text())
        except (FileNotFoundError, ValueError):
            return None
        if not isinstance(raw, dict) or raw.get("identity") != _file_identity(self.path):
            return None
        return raw

    # Writing.

    def resume_point(self) -> ResumePoint:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._handle = open(self.path, "ab")
        size = self.path.stat().st_size
        complete = 0
        for _, end, _ in self._lines(0):
            complete = end
        dropped = size - complete
        if dropped:
            self._handle.truncate(complete)
        self._position = complete
        self._summary = self._rebuilt_summary()
        last = self._summary["last"]
        return ResumePoint(last[0], last[1], dropped)

    @staticmethod
    def _empty_summary(identity: str | None) -> dict:
        return {"identity": identity, "position": 0, "last": [0, 0], "latest": {},
                "closed": None, "newest_epoch": 0, "conflicting_writers": []}

    def _rebuilt_summary(self) -> dict:
        summary = self.summary()
        if summary is None or summary["position"] > self._position or "newest_epoch" not in summary:
            summary = self._empty_summary(_file_identity(self.path))
        self._catch_up(summary)
        return summary

    def _catch_up(self, summary: dict) -> None:
        """Summarise what the file holds past `summary`'s position: read
        from the file itself, so another writer's events count too."""
        for offset, end, line in self._lines(summary["position"]):
            event = self._parse(offset, line)
            if event is not None:
                self._summarise(summary, event)
            summary["position"] = end

    @staticmethod
    def _summarise(summary: dict, event: Event) -> None:
        summary["last"] = list(event.key)
        summary["latest"][event.type] = event.as_json()
        summary["closed"] = event.data.get("outcome") if event.type == "log.closed" else None
        if event.epoch < summary["newest_epoch"]:
            summary["conflicting_writers"] = sorted(
                set(summary["conflicting_writers"]) | {event.epoch, summary["newest_epoch"]})
        summary["newest_epoch"] = max(summary["newest_epoch"], event.epoch)

    def append(self, events: list[Event]) -> None:
        if self._handle is None:
            raise RuntimeError("FileStore.append before resume_point: a writer opens the store first")
        data = b"".join(json.dumps(event.as_json(), separators=(",", ":")).encode() + b"\n"
                        for event in events)
        self._handle.write(data)

    def flush(self) -> None:
        if self._handle is None:
            return
        self._handle.flush()
        os.fsync(self._handle.fileno())
        self._summary["identity"] = _file_identity(self.path)
        self._catch_up(self._summary)
        target = summary_path(self.path)
        temporary = target.with_name(f".{target.name}.{os.getpid()}.tmp")
        temporary.write_text(json.dumps(self._summary, separators=(",", ":")))
        os.replace(temporary, target)

    def close(self) -> None:
        if self._handle is not None:
            self.flush()
            self._handle.close()
            self._handle = None


class TeeStore(EventStore):
    """A producer's own store: in-process readers from memory, everyone
    else (and readers fallen behind the memory) from the file. When the
    file fails to write, the memory still gets the events, marked
    `durable=False`, and the failure is raised to the writer."""

    def __init__(self, memory: MemoryStore, file: FileStore):
        self.memory, self.file = memory, file
        self._writing = False       # only the writer's own tee has its events in memory

    @property
    def guarantees(self) -> Guarantees:
        return self.file.guarantees

    def identity(self) -> str:
        return self.file.identity()

    def resume_point(self) -> ResumePoint:
        point = self.file.resume_point()
        self.memory._last = (point.epoch, point.seq)
        self._writing = True
        return point

    def append(self, events: list[Event]) -> None:
        try:
            self.file.append(events)
        except Exception:
            self.memory.append([replace(event, durable=False) for event in events])
            raise
        self.memory.append(events)

    def flush(self) -> None:
        self.file.flush()

    def close(self) -> None:
        self.file.close()

    def earliest(self) -> int:
        return self.file.earliest()

    def read(self, since: Cursor | None = None, limit: int = 1000) -> ReadResult:
        floor = since.seq if since is not None else 0
        if self.memory.read(None, 1).events and floor + 1 >= self.memory.earliest():
            result = self.memory.read(since, limit)
            identity = self.identity()
            return replace(result, cursor=replace(result.cursor, identity=identity, position=0))
        return self.file.read(since, limit)

    def wait(self, cursor: Cursor | None, timeout: float) -> bool:
        if self._writing:
            return self.memory.wait(cursor, timeout)
        return self.file.wait(cursor, timeout)

    def closed(self) -> str | None:
        return self.memory.closed() or self.file.closed()


def _complete_utf8(data: bytes) -> int:
    """How many leading bytes of `data` are whole UTF-8 characters."""
    for back in range(1, min(4, len(data)) + 1):
        byte = data[-back]
        if byte & 0b1100_0000 == 0b1000_0000:
            continue                                  # a continuation byte
        length = (1 if byte < 0x80 else 2 if byte >> 5 == 0b110 else
                  3 if byte >> 4 == 0b1110 else 4 if byte >> 3 == 0b11110 else 1)
        return len(data) if back >= length else len(data) - back
    return len(data)


class TextOutputStore(EventStore):
    """Captured program output (the scheduler's job output) as events: each
    an `output.text` chunk; seq and the cursor's position are byte offsets.
    The program keeps writing the file (it must outlive any process here),
    so the store is read-only."""

    def __init__(self, path: str | os.PathLike, *, chunk_bytes: int = 64 * 1024):
        self.path = Path(path)
        self.chunk_bytes = chunk_bytes

    @property
    def guarantees(self) -> Guarantees:
        return Guarantees(Durability.DISK)

    def identity(self) -> str:
        return _file_identity(self.path) or f"missing:{self.path}"

    def read(self, since: Cursor | None = None, limit: int = 1000) -> ReadResult:
        identity = _file_identity(self.path)
        if identity is None:
            return ReadResult([], since or Cursor(self.identity()))
        size = self.path.stat().st_size
        start, reset = 0, False
        if since is not None:
            if since.identity == identity and since.position <= size:
                start = since.position
            else:
                reset = since.position > 0          # replaced or truncated: from the start
        events, position = [], start
        with open(self.path, "rb") as handle:
            handle.seek(start)
            while len(events) < limit:
                data = handle.read(self.chunk_bytes)
                if not data:
                    break
                usable = _complete_utf8(data)
                if usable == 0:
                    break                              # waits for the rest of a character
                position += usable
                events.append(Event("output.text", 1, 0, position, "", RECORDED,
                                    {"text": data[:usable].decode("utf-8", errors="replace")}))
                if usable < len(data):
                    break
                handle.seek(position)
        return ReadResult(events, Cursor(identity, 0, position, position), reset)

    def earliest(self) -> int:
        return 0

    def wait(self, cursor: Cursor | None, timeout: float) -> bool:
        return _wait_for_growth(self.path, cursor, timeout)

    def closed(self) -> str | None:
        return None                     # only the state knows when output ends


__all__ = ["EventStore", "FileStore", "MemoryStore", "POLL_INTERVAL", "ReadOnlyStore",
           "ResumePoint", "TeeStore", "TextOutputStore", "summary_path"]
