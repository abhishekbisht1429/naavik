"""Where events live: the `EventStore` abstraction and its backends.

An `EventStore` is a queue with one writer and any number of readers: the
writer enqueues (`append`), and each reader dequeues from its own cursor
(`read`, waiting for events when asked). Reading never removes an event, so
every reader sees all of them and can start again from any cursor.

Concurrency lives in the abstraction: every public method is safe to call
from any thread; `append` and `read` are atomic with respect to each other
in this process; `append` wakes the readers waiting in `read`; a store
object has at most one writer at a time. A backend implements only the
primitives (`_read`, `_append`, ...), which are always called under the
store's lock, so it never deals with threads. Events another process
appends (a file written elsewhere) are found by polling: a backend that can
have them says so (`_external_writes`).

The contract assumes no encoding and no event size: JSON lines and "small
events" are properties of the file backend only, so later backends (a
metrics store with its own format) fit the same contract.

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
from typing import Callable, Collection, Iterable

from naavik.events.byte_sources import ByteSource, LocalByteSource
from naavik.events.file_formats import EVENT_FILE_FORMATS, JSON_LINES, EventFileFormat, recognised_format
from naavik.events.event import (
    Cursor, Durability, Event, Guarantees, RECORDED, ReadResult,
)

#: How often a reader waiting in `read` looks for events another process
#: appended (seconds).
POLL_INTERVAL = 0.05


class ReadOnlyStore(TypeError):
    """Writing to a store nobody in this process writes."""


@dataclass(frozen=True)
class ResumePoint:
    """Where a writer opening a store continues."""

    #: The last epoch and seq in the store (0, 0 when empty).
    epoch: int
    seq: int
    #: Bytes after the last complete event, cut on opening.
    bytes_dropped: int = 0


class EventStore(ABC):
    """One stream of events: a queue with one writer and many readers.

    The public methods are final: they hold the store's lock and call the
    primitives a backend implements."""

    def __init__(self):
        self._lock = threading.Condition(threading.Lock())
        self._writing = False

    # The writer's side (enqueue).

    def resume_point(self) -> ResumePoint:
        """Open the store for its one writer: where it continues."""
        with self._lock:
            if self._writing:
                raise RuntimeError(f"{type(self).__name__} already has a writer in this "
                                   "process; a store has one writer")
            point = self._resume_point()
            self._writing = True
            return point

    def append(self, events: Iterable[Event]) -> None:
        """Enqueue `events` (the writer only); wakes every waiting reader."""
        with self._lock:
            if not self._writing:
                raise RuntimeError("append before resume_point: the writer opens the store first")
            try:
                self._append(list(events))
            finally:
                self._lock.notify_all()

    def flush(self) -> None:
        """Make what was appended durable, as far as the store can."""
        with self._lock:
            if self._writing:
                self._flush()

    def close(self) -> None:
        """The writer is done with the store."""
        with self._lock:
            if self._writing:
                try:
                    self._close()
                finally:
                    self._writing = False
                    self._lock.notify_all()

    # The readers' side (dequeue, each from its own cursor).

    def read(self, since: Cursor | None = None, limit: int = 1000,
             timeout: float = 0.0, types: Collection[str] | None = None) -> ReadResult:
        """Up to `limit` events after `since` (from the earliest kept when
        None); never a partly written one. With `timeout`, waits up to that
        many seconds for events when there are none yet. `types`: only
        events of these types (exact names); the cursor still passes the
        others, and no events means none of them are left."""
        deadline = time.monotonic() + timeout
        wanted = None if types is None else frozenset(types)
        with self._lock:
            while True:
                result = self._read(since, limit) if wanted is None else self._read_of_types(since, limit, wanted)
                remaining = deadline - time.monotonic()
                if result.events or result.reset or remaining <= 0:
                    return result
                self._lock.wait(min(remaining, self._poll_interval()) if self._external_writes()
                                else remaining)

    def identity(self) -> str:
        """Changes when the store is replaced (a cursor from before then
        finds its place again by seq)."""
        with self._lock:
            return self._identity()

    def earliest(self) -> int:
        """The seq of the earliest event kept (retention); last seq + 1 when
        there is none."""
        with self._lock:
            return self._earliest()

    def closed(self) -> str | None:
        """The outcome when the last event closed the writer, else None."""
        with self._lock:
            return self._closed()

    def summary(self) -> dict | None:
        """What a writer last summarised, so a new reader need not replay
        the whole store: `position`, `identity`, `last` [epoch, seq], `latest`
        (the last event of each type, as JSON), `closed`, `newest_epoch`,
        `conflicting_writers`. None for a store that keeps no summary."""
        with self._lock:
            return self._summary()

    @property
    @abstractmethod
    def guarantees(self) -> Guarantees: ...

    # The primitives a backend implements (called under the lock).

    @abstractmethod
    def _read(self, since: Cursor | None, limit: int) -> ReadResult: ...

    def _read_of_types(self, since: Cursor | None, limit: int, types: frozenset[str]) -> ReadResult:
        """`_read`, keeping only events of `types`; reads on past what has
        none of them, so no events means the end. A store that can skip
        events without reading them overrides it."""
        while True:
            result = self._read(since, limit)
            kept = [event for event in result.events if event.type in types]
            if kept or result.reset or not result.events:
                return replace(result, events=kept)
            since = result.cursor

    @abstractmethod
    def _identity(self) -> str: ...

    @abstractmethod
    def _earliest(self) -> int: ...

    @abstractmethod
    def _closed(self) -> str | None: ...

    def _summary(self) -> dict | None:
        return None

    def _external_writes(self) -> bool:
        """Whether another process may append (readers then poll)."""
        return False

    def _poll_interval(self) -> float:
        """How often a waiting reader polls, when `_external_writes`."""
        return POLL_INTERVAL

    def _resume_point(self) -> ResumePoint:
        raise ReadOnlyStore(f"{type(self).__name__} is read-only")

    def _append(self, events: list[Event]) -> None:
        raise ReadOnlyStore(f"{type(self).__name__} is read-only")

    def _flush(self) -> None:
        pass

    def _close(self) -> None:
        pass


def _after(events: Iterable[Event], since: Cursor | None) -> list[Event]:
    floor = since.seq if since is not None else 0
    return [event for event in events if event.seq > floor]


class MemoryStore(EventStore):
    """The latest `capacity` events, in this process."""

    def __init__(self, capacity: int = 10_000):
        super().__init__()
        if capacity < 1:
            raise ValueError("capacity must be at least 1")
        self._events: collections.deque[Event] = collections.deque(maxlen=capacity)
        self._capacity = capacity
        self._id = f"memory:{uuid.uuid4().hex}"
        self._last = (0, 0)

    @property
    def guarantees(self) -> Guarantees:
        return Guarantees(Durability.PROCESS, self._capacity)

    def _continue_after(self, epoch: int, seq: int) -> None:
        """Start the sequence after (epoch, seq): a tee's memory, whose file
        already has events."""
        with self._lock:
            self._last = (epoch, seq)

    def _identity(self) -> str:
        return self._id

    def _resume_point(self) -> ResumePoint:
        return ResumePoint(*self._last)

    def _append(self, events: list[Event]) -> None:
        self._events.extend(events)
        if events:
            self._last = events[-1].key

    def _earliest(self) -> int:
        return self._events[0].seq if self._events else self._last[1] + 1

    def _read(self, since: Cursor | None, limit: int) -> ReadResult:
        earliest = self._earliest()
        events = _after(self._events, since)[:limit]
        reset = since is not None and since.seq + 1 < earliest
        if events:
            last = events[-1]
            cursor = Cursor(self._id, last.epoch, last.seq, last.seq)
        else:
            cursor = Cursor(self._id) if since is None else replace(since, identity=self._id)
        return ReadResult(events, cursor, reset)

    def _closed(self) -> str | None:
        last = self._events[-1] if self._events else None
        return last.data.get("outcome") if last is not None and last.type == "writer.closed" else None


def _byte_source(source: str | os.PathLike | ByteSource) -> ByteSource:
    return source if isinstance(source, ByteSource) else LocalByteSource(source)


def _identity_or_none(source: ByteSource) -> str | None:
    stat = source.stat()
    return None if stat is None else stat[0]


def _missing_identity(source: ByteSource) -> str:
    return f"missing:{source}"


def _identity_of(source: ByteSource) -> str:
    return _identity_or_none(source) or _missing_identity(source)


def summary_name(name: str) -> str:
    """The name of the summary `FileStore` keeps beside the file `name`
    (`events.jsonl` -> `events.summary.json`)."""
    return f"{Path(name).stem}.summary.json"


def summary_path(path: Path) -> Path:
    """Where `FileStore(path)` keeps its summary."""
    return path.with_name(summary_name(path.name))


class FileStore(EventStore):
    """Events in one file, laid out by its `EventFileFormat` (JSON lines
    unless given another); a summary beside it, so a new reader need not
    replay months of events (`summary()`). Other processes may read it (and,
    by mistake, write it: two writers are detected by epoch).

    `source` is the file: a path here, or a `ByteSource` (e.g. a file on
    another machine, which is then read-only). `file_format`: the file's
    format -- a file not written yet is created in it, one written in
    another is refused; when None, a file's format is recognised from its
    first bytes, and a new file is JSON lines."""

    #: How much of the end of the file `closed()` looks at.
    _TAIL = 64 * 1024
    #: How much one read asks the source for.
    _CHUNK = 1024 * 1024

    def __init__(self, source: str | os.PathLike | ByteSource, *,
                 durability: Durability = Durability.DISK,
                 on_warning: Callable[[str], None] | None = None,
                 file_format: EventFileFormat | None = None):
        super().__init__()
        self.source = _byte_source(source)
        self._given_format = file_format
        self._found_format: EventFileFormat | None = None
        #: The file, when it is on this machine (only then can it be written).
        self.path = self.source.local_path
        self._durability = Durability(durability)
        self._warn = on_warning or (lambda message: None)
        self._warned: set[int] = set()
        self._handle = None
        self._kept_summary: dict | None = None
        self._position = 0

    @property
    def guarantees(self) -> Guarantees:
        return Guarantees(self._durability)

    def _external_writes(self) -> bool:
        return True

    def _poll_interval(self) -> float:
        return self.source.poll_interval

    def _identity(self) -> str:
        return _identity_of(self.source)

    #: How many first bytes recognise a file's format.
    _HEAD = 64

    def _file_format(self, head: bytes | None = None) -> EventFileFormat:
        """The file's format (`head`: its first bytes, when already read).
        Only a header tells formats apart, so while no format has one no
        byte is read for it; a file not written yet is not settled."""
        if self._found_format is not None:
            return self._found_format
        given = self._given_format
        if not any(candidate.header for candidate in (*EVENT_FILE_FORMATS, *([given] if given else []))):
            self._found_format = given or JSON_LINES
            return self._found_format
        if head is None:
            try:
                head = self.source.read(0, self._HEAD)
            except FileNotFoundError:
                head = b""
        if not head:
            return given or JSON_LINES
        detected = recognised_format(head)
        if given is not None and given is not detected and (detected.header or not given.recognises(head)):
            raise ValueError(f"{self.source} is not a {given.name} event file ({detected.name})")
        self._found_format = given or detected
        return self._found_format

    def _records_start(self) -> int:
        """Where the file's records start: after its format's header."""
        return len(self._file_format().header)

    # Reading.

    def _lines(self, start: int, first: bytes | None = None, size: int | None = None):
        """(offset, end, record) for every complete record from `start`; a
        record written partly waits for the rest. `first`: the bytes from
        `start` already read; `size`: the file's size when they were, so
        reading stops there (what is written later, the next read finds)
        rather than asking once more to find the end."""
        offset, pending, data = start, b"", first
        while True:
            if data is None:
                if size is not None and offset + len(pending) >= size:
                    return
                try:
                    data = self.source.read(offset + len(pending), self._CHUNK)
                except FileNotFoundError:
                    return
            if not data:
                return
            complete, pending = self._file_format().split(pending + data)
            data = None
            for record in complete:
                end = offset + len(record)
                yield offset, end, record
                offset = end

    def _parse(self, offset: int, line: bytes) -> Event | None:
        try:
            return self._file_format().decode(line)
        except (ValueError, UnicodeDecodeError) as error:
            if offset not in self._warned:
                self._warned.add(offset)
                self._warn(f"{self.source}: skipping the corrupt event at byte {offset} ({error})")
            return None

    def _read_of_types(self, since: Cursor | None, limit: int, types: frozenset[str]) -> ReadResult:
        return self._read(since, limit, types)

    def _read(self, since: Cursor | None, limit: int, types: frozenset[str] | None = None) -> ReadResult:
        hint = since.position if since is not None else 0
        found = self.source.stat_and_read(hint, self._CHUNK)
        if found is None:
            return ReadResult([], since or Cursor(_missing_identity(self.source)))
        identity, size, data = found
        records = len(self._file_format(data if hint == 0 else None).header)
        start, floor = records, (since.seq if since is not None else 0)
        if since is not None and since.identity == identity and records < since.position <= size:
            start, floor = since.position, None       # the hint is exact
        # Whether the place asked for is gone (`reset`) is told by the first
        # event after it, of any type: so while finding it by seq, every
        # record is decoded; otherwise records surely of other types are
        # passed without decoding them.
        finding = since is not None and floor is not None
        possibly_wanted = (self._file_format().type_prefilter(types)
                           if types is not None and not finding else None)
        first = data[start - hint:] if hint <= start <= hint + len(data) else None
        events: list[Event] = []
        first_after: int | None = None
        position = start
        for offset, end, line in self._lines(start, first, size):
            position = end
            if possibly_wanted is not None and not possibly_wanted(line):
                continue
            event = self._parse(offset, line)
            if event is None or (floor is not None and event.seq <= floor):
                continue
            if first_after is None:
                first_after = event.seq
            if types is not None and event.type not in types:
                continue
            events.append(event)
            if len(events) >= limit:
                break
        reset = bool(finding and first_after is not None and first_after > since.seq + 1)
        if events:
            last = events[-1]
            cursor = Cursor(identity, last.epoch, last.seq, position)
        elif since is not None:
            cursor = Cursor(identity, since.epoch, since.seq, position)
        else:
            cursor = Cursor(identity, 0, 0, position)
        return ReadResult(events, cursor, reset)

    def _earliest(self) -> int:
        if self.source.stat() is None:
            return 1
        for offset, _, line in self._lines(self._records_start()):
            event = self._parse(offset, line)
            if event is not None:
                return event.seq
        return self._last_key()[1] + 1

    def _tail_events(self) -> list[Event]:
        stat = self.source.stat()
        if stat is None:
            return []
        records = self._records_start()
        start = max(records, stat[1] - self._TAIL)
        try:
            data = self.source.read(start)
        except FileNotFoundError:
            return []
        file_format = self._file_format()
        events = []
        for record in file_format.tail_records(data, at_start=start == records):
            try:
                events.append(file_format.decode(record))
            except (ValueError, UnicodeDecodeError):
                continue
        return events

    def _last_key(self) -> tuple[int, int]:
        events = self._tail_events()
        return events[-1].key if events else (0, 0)

    def _closed(self) -> str | None:
        events = self._tail_events()
        last = events[-1] if events else None
        return last.data.get("outcome") if last is not None and last.type == "writer.closed" else None

    def _summary(self) -> dict | None:
        try:
            raw = json.loads(self.source.sibling(summary_name(self.source.name)).read(0))
        except (FileNotFoundError, ValueError):
            return None
        stat = self.source.stat()
        if not isinstance(raw, dict) or stat is None or raw.get("identity") != stat[0]:
            return None
        return raw

    # Writing.

    def _resume_point(self) -> ResumePoint:
        if self.path is None:
            raise ReadOnlyStore(f"{self.source} is on another machine: read-only here")
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._handle = open(self.path, "ab")
        file_format = self._file_format()
        if self.path.stat().st_size == 0 and file_format.header:
            self._handle.write(file_format.header)       # a new file: its format first
            self._handle.flush()
        self._found_format = file_format
        size = self.path.stat().st_size
        complete = len(file_format.header)
        for _, end, _ in self._lines(complete):
            complete = end
        dropped = size - complete
        if dropped:
            self._handle.truncate(complete)
        self._position = complete
        self._kept_summary = self._rebuilt_summary()
        last = self._kept_summary["last"]
        return ResumePoint(last[0], last[1], dropped)

    @staticmethod
    def _empty_summary(identity: str | None, position: int) -> dict:
        return {"identity": identity, "position": position, "last": [0, 0], "latest": {},
                "closed": None, "newest_epoch": 0, "conflicting_writers": []}

    def _rebuilt_summary(self) -> dict:
        summary = self._summary()
        if summary is None or summary["position"] > self._position or "newest_epoch" not in summary:
            summary = self._empty_summary(_identity_or_none(self.source), self._records_start())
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
        summary["closed"] = event.data.get("outcome") if event.type == "writer.closed" else None
        if event.epoch < summary["newest_epoch"]:
            summary["conflicting_writers"] = sorted(
                set(summary["conflicting_writers"]) | {event.epoch, summary["newest_epoch"]})
        summary["newest_epoch"] = max(summary["newest_epoch"], event.epoch)

    def _append(self, events: list[Event]) -> None:
        self._handle.write(self._file_format().encode(events))

    def _flush(self) -> None:
        self._handle.flush()
        os.fsync(self._handle.fileno())
        self._kept_summary["identity"] = _identity_or_none(self.source)
        self._catch_up(self._kept_summary)
        target = summary_path(self.path)
        temporary = target.with_name(f".{target.name}.{os.getpid()}.tmp")
        temporary.write_text(json.dumps(self._kept_summary, separators=(",", ":")))
        os.replace(temporary, target)

    def _close(self) -> None:
        try:
            self._flush()
        finally:
            self._handle.close()
            self._handle = None


class TeeStore(EventStore):
    """A producer's own store: in-process readers from memory, everyone
    else (and readers fallen behind the memory) from the file. When the
    file fails to write, the memory still gets the events, marked
    `durable=False`, and the failure is raised to the writer."""

    def __init__(self, memory: MemoryStore, file: FileStore):
        super().__init__()
        self.memory, self.file = memory, file

    @property
    def guarantees(self) -> Guarantees:
        return self.file.guarantees

    def _external_writes(self) -> bool:
        return not self._writing            # only the writer's tee has every event in memory

    def _identity(self) -> str:
        return self.file.identity()

    def _resume_point(self) -> ResumePoint:
        point = self.file.resume_point()
        self.memory.resume_point()
        self.memory._continue_after(point.epoch, point.seq)
        return point

    def _append(self, events: list[Event]) -> None:
        try:
            self.file.append(events)
        except Exception:
            self.memory.append([replace(event, durable=False) for event in events])
            raise
        self.memory.append(events)

    def _flush(self) -> None:
        self.file.flush()

    def _close(self) -> None:
        try:
            self.file.close()
        finally:
            self.memory.close()

    def _earliest(self) -> int:
        return self.file.earliest()

    def _read(self, since: Cursor | None, limit: int) -> ReadResult:
        floor = since.seq if since is not None else 0
        if self.memory.read(None, 1).events and floor + 1 >= self.memory.earliest():
            result = self.memory.read(since, limit)
            return replace(result, cursor=replace(result.cursor, identity=self._identity(),
                                                  position=0))
        return self.file.read(since, limit)

    def _closed(self) -> str | None:
        return self.memory.closed() or self.file.closed()

    def _summary(self) -> dict | None:
        return self.file.summary()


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

    def __init__(self, source: str | os.PathLike | ByteSource, *, chunk_bytes: int = 64 * 1024):
        super().__init__()
        self.source = _byte_source(source)
        self.path = self.source.local_path
        self.chunk_bytes = chunk_bytes

    @property
    def guarantees(self) -> Guarantees:
        return Guarantees(Durability.DISK)

    def _external_writes(self) -> bool:
        return True

    def _poll_interval(self) -> float:
        return self.source.poll_interval

    def _identity(self) -> str:
        return _identity_of(self.source)

    def _read(self, since: Cursor | None, limit: int) -> ReadResult:
        hint = since.position if since is not None else 0
        found = self.source.stat_and_read(hint, self.chunk_bytes)
        if found is None:
            return ReadResult([], since or Cursor(_missing_identity(self.source)))
        identity, size, data = found
        start, reset = 0, False
        if since is not None:
            if since.identity == identity and since.position <= size:
                start = since.position
            else:
                reset = since.position > 0          # replaced or truncated: from the start
        events, position = [], start
        if start != hint:
            data = None                              # read from elsewhere: not these bytes
        while len(events) < limit:
            if data is None:
                if position >= size:                 # what is written later, the next read finds
                    break
                try:
                    data = self.source.read(position, self.chunk_bytes)
                except FileNotFoundError:
                    break
            if not data:
                break
            usable = _complete_utf8(data)
            if usable == 0:
                break                                  # waits for the rest of a character
            position += usable
            events.append(Event("output.text", 1, 0, position, "", RECORDED,
                                {"text": data[:usable].decode("utf-8", errors="replace")}))
            if usable < len(data):
                break
            data = None
        return ReadResult(events, Cursor(identity, 0, position, position), reset)

    def tail_cursor(self, length: int) -> Cursor | None:
        """A cursor from which a read gives about the last `length` bytes:
        from just after the first newline in them (a line's start, so never
        inside a character), or, without a newline there, from the first
        character's start. None (read from the start) when the output is
        no longer than `length`, or does not exist yet. One read of the
        source: on a host, one round trip."""
        if length < 0:
            raise ValueError(f"a tail's length is 0 or more bytes; got {length}")
        stat = self.source.stat()
        if stat is None or stat[1] <= length:
            return None
        identity, size = stat
        start = size - length
        try:                                  # with the byte before: is `start` a line's?
            data = self.source.read(start - 1, length + 1)
        except FileNotFoundError:
            return None
        newline = data.find(b"\n")
        if newline >= 0:
            skip = newline
        else:                                 # past continuation bytes (0b10xxxxxx)
            skip = next((index for index, byte in enumerate(data[1:]) if byte >> 6 != 0b10),
                        length)
        return Cursor(identity, 0, start + skip, start + skip)

    def _earliest(self) -> int:
        return 0

    def _closed(self) -> str | None:
        return None                     # only the state knows when output ends


__all__ = ["EventStore", "FileStore", "MemoryStore", "POLL_INTERVAL", "ReadOnlyStore",
           "ResumePoint", "TeeStore", "TextOutputStore", "summary_path"]
