"""A session's recorded scalars, read from its event store.

Every scalar quantity `data_recorder.scalars` recorded (its
`session.metrics` events, tags named as `reporting.session_metrics` names
them) is a `Series`. A session read before is read on from where that read
stopped: only the events appended since are read, unless its store was
replaced (another file) or no longer has that place, when it is read again
from the start.

The store is read through `naavik.events`, so whatever it is written in and
wherever its bytes are, it is read here.
"""

from __future__ import annotations

import os
import threading
from collections import OrderedDict
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime

from naavik.events import Cursor
from naavik.presentation.series import Series
from naavik.reporting.session_metrics import METRICS_EVENT, tagged_values
from naavik.session.session_events import SESSION_EVENTS_FILE, session_event_store

#: How many values the sessions read before are remembered with, together;
#: the sessions read longest ago are forgotten first.
REMEMBERED_VALUES = 2_000_000
#: How many events one read of a store asks for.
_BATCH = 1000


@dataclass(frozen=True)
class RecordedScalars:
    """What a session's events recorded, as far as they were read."""

    #: Which store was read: another identity is another store (the file was
    #: replaced), whose positions mean other events.
    identity: str
    #: The position (`seq`) of the last event read; 0 before any.
    position: int
    #: Each scalar quantity, by its tag.
    series: dict[str, Series]
    #: Events that could not be read, each said once.
    problems: tuple[str, ...]


@dataclass
class _Session:
    lock: threading.Lock = field(default_factory=threading.Lock)
    cursor: Cursor | None = None
    series: dict[str, Series] = field(default_factory=dict)
    problems: list[str] = field(default_factory=list)

    @property
    def values(self) -> int:
        return max(1, sum(len(series) for series in self.series.values()))

    def forget(self) -> None:
        self.cursor, self.series, self.problems = None, {}, []


_remembered: OrderedDict[str, _Session] = OrderedDict()
_remembering = threading.Lock()


@contextmanager
def recorded_scalars(session_dir: str | os.PathLike) -> Iterator[RecordedScalars]:
    """The scalars the session in `session_dir` recorded, read up to the end
    of its events. Inside the `with`, no other reader changes its series."""
    key = os.path.abspath(session_dir)
    with _remembering:
        session = _remembered.get(key)
        if session is None:
            session = _remembered[key] = _Session()
        _remembered.move_to_end(key)
    with session.lock:
        _read_on(session, key)
        yield RecordedScalars(identity=session.cursor.identity, position=session.cursor.seq,
                              series=session.series, problems=tuple(session.problems))
    with _remembering:
        held = sum(each.values for each in _remembered.values())
        while held > REMEMBERED_VALUES and len(_remembered) > 1:
            _, forgotten = _remembered.popitem(last=False)
            held -= forgotten.values


def _read_on(session: _Session, session_dir: str) -> None:
    warnings: list[str] = []
    # A warning starts with the store's file; said here by its name in the session.
    store = session_event_store(session_dir, on_warning=lambda message: warnings.append(
        f"{SESSION_EVENTS_FILE}: {message.split(': ', 1)[-1]}"))
    while True:
        result = store.read(session.cursor, _BATCH, types=(METRICS_EVENT,))
        if result.reset or (session.cursor is not None and result.cursor.identity != session.cursor.identity):
            session.forget()            # another store, or one without the place read to: from its start
            warnings.clear()
            continue
        session.cursor = result.cursor
        if not result.events:
            break
        recorded: dict[str, list[tuple[int, int, int, float, float]]] = {}
        for event in result.events:
            try:
                iteration = int(event.data["iteration"])
                pairs = tagged_values(event.data)
                wall_time = datetime.fromisoformat(event.time).timestamp()
            except (KeyError, TypeError, ValueError) as error:
                session.problems.append(f"{SESSION_EVENTS_FILE}: a {METRICS_EVENT} event (seq {event.seq}) "
                                        f"cannot be read ({error!r}); left out")
                continue
            for tag, value in pairs:
                recorded.setdefault(tag, []).append((iteration, event.epoch, event.seq, value, wall_time))
        for tag, rows in recorded.items():
            session.series.setdefault(tag, Series()).record(*zip(*rows))
    session.problems.extend(warnings)


__all__ = ["REMEMBERED_VALUES", "RecordedScalars", "recorded_scalars"]
