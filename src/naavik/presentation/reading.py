"""What a session recorded, read from its event store.

Every scalar quantity `data_recorder.scalars` recorded (its
`session.metrics` events, tags named as `reporting.session_metrics` names
them) is a `Series`. Every tensor and table `data_recorder` wrote to a data
file is known by what its `session.data_saved` events say of it (`SavedData`:
its kind, shape and files; the files are not read here). A session read before is read on from where that read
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

from naavik.data_files import SessionDataSaved, data_file_format
from naavik.events import Cursor
from naavik.presentation.presentations import PresentationError, RecordedSession
from naavik.presentation.series import Series
from naavik.quantities import QuantityDeclaration
from naavik.reporting.session_metrics import METRICS_EVENT, tagged_values
from naavik.session.session_events import SESSION_EVENTS_FILE, session_event_store

#: How many values the sessions read before are remembered with, together;
#: the sessions read longest ago are forgotten first.
REMEMBERED_VALUES = 2_000_000
#: How many events one read of a store asks for.
_BATCH = 1000
#: The event `data_recorder` describes a tensor or table file with.
DATA_SAVED_EVENT = "session.data_saved"
#: The event a recorder says what it declares of its quantities with.
DECLARED_EVENT = "session.quantities_declared"


@dataclass
class SavedData:
    """A tensor, table or picture quantity, as the events of its files describe it."""

    #: "tensor", "table", "summary" or "picture".
    kind: str
    #: As its file of the latest iteration has them: a tensor's shape and
    #: element type, a table's (rows, columns) and column names, and the
    #: chart its config suggests (None: none).
    shape: tuple
    dtype: str | None
    columns: tuple | None
    view: str | None
    #: The format its files are in (`DataFileFormat.name`); None: recorded
    #: before formats were named (`data_files.data_file_format` says which).
    format: str | None = None
    #: Its file of each iteration, relative to the session directory.
    files: dict[int, str] = field(default_factory=dict)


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
    #: Each tensor and table quantity, by its name.
    saved: dict[str, SavedData]
    #: What the session declares of its quantities, by name (`naavik.quantities`):
    #: the latest said. A quantity not here declares nothing.
    declared: dict[str, QuantityDeclaration]
    #: Events that could not be read, each said once.
    problems: tuple[str, ...]


@dataclass
class _Session:
    lock: threading.Lock = field(default_factory=threading.Lock)
    cursor: Cursor | None = None
    series: dict[str, Series] = field(default_factory=dict)
    saved: dict[str, SavedData] = field(default_factory=dict)
    declared: dict[str, QuantityDeclaration] = field(default_factory=dict)
    problems: list[str] = field(default_factory=list)
    #: The values it counted for in the remembered total when it was last read.
    held: int = 0

    @property
    def values(self) -> int:
        return max(1, sum(len(series) for series in self.series.values())
                   + sum(len(saved.files) for saved in self.saved.values()))

    def forget(self) -> None:
        self.cursor, self.series, self.saved, self.declared, self.problems = None, {}, {}, {}, []


_remembered: OrderedDict[str, _Session] = OrderedDict()
#: The values the remembered sessions hold, together: kept as each is read or forgotten, so a read
#: costs as much with thousands of sessions remembered as with one.
_held = 0
_remembering = threading.Lock()


@contextmanager
def recorded_scalars(session_dir: str | os.PathLike, *, store=None, host: str | None = None
                     ) -> Iterator[RecordedScalars]:
    """What the session in `session_dir` recorded, read up to the end of its
    events: the file there, or `store` when its events are elsewhere (on
    `host`, where `session_dir` is). Inside the `with`, no other reader
    changes it."""
    key = session_key(session_dir, host)
    with _remembering:
        session = _remembered.get(key)
        if session is None:
            session = _remembered[key] = _Session()
        _remembered.move_to_end(key)
    with session.lock:
        _read_on(session, session_dir, store)
        yield RecordedScalars(identity=session.cursor.identity, position=session.cursor.seq,
                              series=session.series, saved=session.saved, declared=session.declared,
                              problems=tuple(session.problems))
    global _held
    with _remembering:
        if _remembered.get(key) is session:          # not forgotten meanwhile by another reader
            now = session.values
            _held += now - session.held
            session.held = now
        while _held > REMEMBERED_VALUES and len(_remembered) > 1:
            _, forgotten = _remembered.popitem(last=False)
            _held -= forgotten.held
            forgotten.held = 0


def session_key(session_dir: str | os.PathLike, host: str | None) -> str:
    """What tells a session from every other: its directory, and its host
    when it is not this machine."""
    return os.path.abspath(session_dir) if host is None else f"{host}:{os.fspath(session_dir)}"


def _read_on(session: _Session, session_dir, store) -> None:
    warnings: list[str] = []
    if store is None:
        # A warning starts with the store's file; said here by its name in the session.
        store = session_event_store(session_dir, on_warning=lambda message: warnings.append(
            f"{SESSION_EVENTS_FILE}: {message.split(': ', 1)[-1]}"))
    while True:
        result = store.read(session.cursor, _BATCH, types=(METRICS_EVENT, DATA_SAVED_EVENT, DECLARED_EVENT))
        if result.reset or (session.cursor is not None and result.cursor.identity != session.cursor.identity):
            session.forget()            # another store, or one without the place read to: from its start
            warnings.clear()
            continue
        session.cursor = result.cursor
        if not result.events:
            break
        recorded: dict[str, list[tuple[int, int, int, float, float]]] = {}
        for event in result.events:
            if event.type == DATA_SAVED_EVENT:
                _saved(session, event)
                continue
            if event.type == DECLARED_EVENT:
                _declared(session, event)
                continue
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


def _saved(session: _Session, event) -> None:
    try:
        said = SessionDataSaved(**event.data)
        iteration = int(said.iteration)
    except (TypeError, ValueError) as error:
        session.problems.append(f"{SESSION_EVENTS_FILE}: a {DATA_SAVED_EVENT} event (seq {event.seq}) "
                                f"cannot be read ({error!r}); left out")
        return
    saved = session.saved.setdefault(said.name, SavedData(said.kind, said.shape, said.dtype, said.columns, said.view,
                                                           said.format))
    if iteration >= max(saved.files, default=iteration):
        saved.kind, saved.shape, saved.dtype = said.kind, said.shape, said.dtype
        saved.columns, saved.view, saved.format = said.columns, said.view, said.format
    saved.files[iteration] = said.path


def _declared(session: _Session, event) -> None:
    """What the session declares of its quantities: the latest event stands, whole."""
    try:
        said = {str(name): QuantityDeclaration.from_json(declared) for name, declared in event.data["quantities"].items()}
    except (KeyError, TypeError, AttributeError, ValueError) as error:
        session.problems.append(f"{SESSION_EVENTS_FILE}: a {DECLARED_EVENT} event (seq {event.seq}) "
                                f"cannot be read ({error}); its quantities are read as declaring nothing")
        return
    session.declared.clear()
    session.declared.update(said)


def read_data_file(session: RecordedSession, saved: SavedData, path: str):
    """What the file at `path` holds, read in the format its events name
    (`data_files.data_file_format`): a tensor as an array (of a file here,
    read as it is used: a slice reads only its part), a table as (column
    names, rows of cells), a summary as its parts (an array each, of the
    value's shape beside its samples), or a picture (`data_files.Picture`)."""
    try:
        file_format = data_file_format(saved.format, saved.kind)
        if session.read_file is not None:
            source = session.read_file(path)
        else:
            inside = os.path.realpath(session.session_dir)
            source = os.path.realpath(os.path.join(inside, path))
            if not source.startswith(inside + os.sep):
                raise PresentationError(f"{path} leads outside the session directory; it is not read")
        value = file_format.read(source)
        if saved.kind == "tensor":
            if value.dtype.kind not in "biuf":
                raise PresentationError(f"{path}: an array of {value.dtype} is not presented (numbers and booleans are)")
            return value
        if saved.kind in ("summary", "picture"):
            return value
    except (OSError, ValueError, UnicodeDecodeError) as error:
        raise PresentationError(f"{path} cannot be read: {error}") from None
    return list(value.columns), [list(row) for row in value.rows]


__all__ = ["DATA_SAVED_EVENT", "DECLARED_EVENT", "REMEMBERED_VALUES", "RecordedScalars", "SavedData",
           "read_data_file", "recorded_scalars", "session_key"]
