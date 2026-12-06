"""`data_recorder`: records arrays and tables the session computes as data
files, each described by a `session.data_saved` event.

Metrics are numbers and travel in events (`metrics_recorder`); arrays and
tables are too large for that, so each is written to a file in the session
directory and the event says what and where it is (as `checkpoint.saved`
does for a checkpoint). How a value is written is a `DataFileFormat`:
`.npy` for arrays and CSV for tables; another format is one more class.
"""

from __future__ import annotations

import csv
import numbers
import os
import re
from abc import ABC, abstractmethod
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Annotated, Any, ClassVar, Literal, NotRequired, TypedDict, override

import numpy as np
import torch

from naavik import events
from naavik.components import ExtendableComponent, LifecycleHook, hook, rank_zero_only, requires_resource
from naavik.components.config_schema import positive_every
from naavik.components.json_schema import Description, Minimum

if TYPE_CHECKING:
    from naavik.session import Session

#: The session directory's folder data files are written in.
DATA_FOLDER = "data"
#: The charts a recorded value may suggest (`view`); the UI can switch.
DATA_VIEWS = ("line", "heatmap", "histogram", "image", "table")
DataView = Literal[DATA_VIEWS]

_NAME_PART = re.compile(r"[A-Za-z0-9_.-]+")


@events.event_type("session.data_saved")
@dataclass(frozen=True)
class SessionDataSaved:
    """`data_recorder` wrote a value of the iteration to a data file."""

    #: The configured name (`values` key); `/` groups names.
    name: str
    #: The session's iteration when it was written.
    iteration: int
    #: The file, relative to the session directory, `/`-separated.
    path: str
    #: What the file holds: "array" or "table".
    kind: str
    #: An array's shape; a table's (rows, columns).
    shape: tuple = ()
    #: An array's element type (numpy's name); None for a table.
    dtype: str | None = None
    #: A table's column names, in order; None for an array.
    columns: tuple | None = None
    #: The chart the config suggests (`DATA_VIEWS`); None: chosen from the data.
    view: str | None = None

    def __post_init__(self) -> None:
        # Read back from a file store, sequences arrive as lists.
        object.__setattr__(self, "shape", tuple(self.shape))
        if self.columns is not None:
            object.__setattr__(self, "columns", tuple(self.columns))


@dataclass(frozen=True)
class DataDescription:
    """What a format wrote, as the event says it."""
    shape: tuple[int, ...]
    dtype: str | None = None
    columns: tuple[str, ...] | None = None


class DataFileFormat(ABC):
    """How one kind of value is written to a data file."""

    #: What the format holds, as `SessionDataSaved.kind` says it.
    kind: ClassVar[str]
    #: The file name's extension, without the dot.
    extension: ClassVar[str]

    @abstractmethod
    def accepts(self, value: Any) -> bool:
        """Whether `value` is of this format's kind (it may still be refused
        by `write`, saying why)."""

    @abstractmethod
    def write(self, value: Any, file: Any) -> DataDescription:
        """Write `value` to the binary `file`; raise ValueError naming what
        cannot be written."""


class NpyFormat(DataFileFormat):
    """An array (tensor or numpy array) as numpy's `.npy`: exact shape and
    element type, readable without numpy too."""

    kind = "array"
    extension = "npy"

    def accepts(self, value: Any) -> bool:
        return isinstance(value, (torch.Tensor, np.ndarray))

    def write(self, value: Any, file: Any) -> DataDescription:
        if isinstance(value, torch.Tensor):
            try:
                value = value.detach().cpu().numpy()
            except TypeError as error:
                raise ValueError(f"a {value.dtype} tensor has no .npy element type; convert it first "
                                 f"(e.g. .float()): {error}") from None
        try:
            np.save(file, value, allow_pickle=False)
        except ValueError as error:
            raise ValueError(f"an array of {value.dtype} cannot be written as .npy: {error}") from None
        return DataDescription(shape=tuple(int(size) for size in value.shape), dtype=value.dtype.name)


class CsvFormat(DataFileFormat):
    """A table -- a mapping of column name to equal-length columns (lists,
    tuples, 1-D tensors or arrays) of numbers, booleans or strings -- as CSV
    with a header row."""

    kind = "table"
    extension = "csv"

    def accepts(self, value: Any) -> bool:
        return isinstance(value, Mapping)

    def write(self, value: Any, file: Any) -> DataDescription:
        columns = {name: self._column(name, column) for name, column in self._named(value)}
        lengths = {name: len(column) for name, column in columns.items()}
        if len(set(lengths.values())) > 1:
            raise ValueError(f"a table's columns must have equal lengths; got {lengths}")
        text = _TextFile(file)
        writer = csv.writer(text, lineterminator="\n")
        writer.writerow(columns)
        writer.writerows(zip(*columns.values()))
        text.flush()
        rows = next(iter(lengths.values()))
        return DataDescription(shape=(rows, len(columns)), columns=tuple(columns))

    @staticmethod
    def _named(table: Mapping) -> list[tuple[str, Any]]:
        if not table:
            raise ValueError("a table needs at least one column; got an empty mapping")
        for name in table:
            if not isinstance(name, str) or not name:
                raise ValueError(f"a table's column names are non-empty strings; got {name!r}")
        return list(table.items())

    @staticmethod
    def _column(name: str, column: Any) -> list:
        if isinstance(column, (torch.Tensor, np.ndarray)):
            if column.ndim != 1:
                raise ValueError(f"table column {name!r} must be 1-D; got shape {tuple(column.shape)}")
            column = column.tolist()
        elif not isinstance(column, Sequence) or isinstance(column, (str, bytes)):
            raise ValueError(f"table column {name!r} must be a list, a tuple or a 1-D tensor; "
                             f"got {type(column).__name__}")
        for item in column:
            if isinstance(item, (str, numbers.Real)):
                continue
            raise ValueError(f"table column {name!r} holds numbers, booleans or strings; got {item!r} "
                             f"({type(item).__name__}; for a missing number use nan)")
        return list(column)


class _TextFile:
    """A binary file written as UTF-8 text (what `csv.writer` needs)."""

    def __init__(self, file: Any):
        self._file = file

    def write(self, text: str) -> int:
        return self._file.write(text.encode("utf-8"))

    def flush(self) -> None:
        self._file.flush()


class DataValueSpec(TypedDict):
    """A recorded value with a suggested chart."""

    key: Annotated[str, Description("The iteration_context key whose value is recorded.")]
    view: NotRequired[Annotated[DataView, Description(
        "The chart suggested for it: line, heatmap, histogram, image or table; the viewer may switch.")]]


@dataclass(frozen=True)
class RecordedValue:
    """One `values` entry, either form."""
    name: str
    key: str
    view: str | None = None


@dataclass(frozen=True)
class DataRecorderConfig:
    """The `data_recorder` config.

    `values` maps a name to the iteration_context key whose value is
    recorded under it -- `{name: key}`, or `{name: {key, view}}` to suggest
    a chart. A name is its file's folder under `data/`; `/` nests it.
    """

    call_every: Annotated[int, Minimum(1), Description(
        "Record on the first iteration, every call_every-th, and the last.")] = 10
    values: Annotated[dict[str, str | DataValueSpec], Description(
        "What to record, as {name: iteration_context key} or {name: {key, view}}; each value is an array"
        " (tensor or numpy array) or a table (a mapping of equal-length columns).")] = field(
        default_factory=dict)

    def __post_init__(self) -> None:
        positive_every(self.call_every, "data_recorder.call_every")
        if not isinstance(self.values, Mapping):
            raise ValueError("data_recorder.values must be a mapping of name to iteration_context key; "
                             f"got {self.values!r}")
        _check_folders_apart([value.name for value in self.recorded])
        object.__setattr__(self, "values", dict(self.values))

    @property
    def recorded(self) -> tuple[RecordedValue, ...]:
        """The `values` entries, each in the one form."""
        return tuple(_recorded_value(name, entry) for name, entry in self.values.items())


def _recorded_value(name: Any, entry: Any) -> RecordedValue:
    parts = name.split("/") if isinstance(name, str) else None
    if not parts or any(part in (".", "..") or not _NAME_PART.fullmatch(part) for part in parts):
        raise ValueError("data_recorder.values names are folder names: letters, digits, '_', '-' and '.'"
                         f" in parts separated by '/' (not '.' or '..'); got {name!r}")
    if any(part.startswith("checkpoints") for part in parts):
        raise ValueError(f"data_recorder.values name {name!r} has a part starting with 'checkpoints': fetching a"
                         " session leaves such folders out (they are checkpoints), so its files would not come")
    if isinstance(entry, str):
        key, view = entry, None
    elif isinstance(entry, Mapping):
        unknown = sorted(set(entry) - {"key", "view"})
        if unknown or "key" not in entry:
            raise ValueError(f"data_recorder.values.{name} is {{key, view}}, key required; got {dict(entry)!r}")
        key, view = entry["key"], entry.get("view")
        if view is not None and view not in DATA_VIEWS:
            raise ValueError(f"data_recorder.values.{name}.view must be one of {list(DATA_VIEWS)}; "
                             f"got {view!r}")
    else:
        raise ValueError(f"data_recorder.values.{name} must be a key or {{key, view}}; got {entry!r}")
    if not isinstance(key, str) or not key:
        raise ValueError(f"data_recorder.values.{name} needs a non-empty iteration_context key; got {key!r}")
    return RecordedValue(name=name, key=key, view=view)


def _check_folders_apart(names: list[str]) -> None:
    """A name's folder holds its files only: `a` and `a/b` would share one."""
    for name in names:
        for other in names:
            if other.startswith(name + "/"):
                raise ValueError(f"data_recorder.values names {name!r} and {other!r} would share the "
                                 f"folder {DATA_FOLDER}/{name}; rename one")


@rank_zero_only
@requires_resource("event_emitter")
@hook("data_recorder")
class DataRecorder(LifecycleHook, ExtendableComponent):
    """Records arrays and tables every `call_every` iterations, after the
    iteration's steps: each configured value to
    `<session_dir>/data/<name>/<iteration>.<extension>` (a run recording an
    iteration again replaces its file), described by a `session.data_saved`
    event (through the `event_emitter`).

    The values are iteration_context keys, read like any step's inputs, so a
    key no step writes is an error when the session is built; a value that is
    neither an array nor a table is an error naming it. Rank 0 only.
    Extending a run may change `call_every`.
    """

    config_schema = DataRecorderConfig
    #: The formats values are written in; the first that accepts a value writes it.
    file_formats: ClassVar[tuple[DataFileFormat, ...]] = (NpyFormat(), CsvFormat())

    def __init__(self, config: Mapping | None = None) -> None:
        super().__init__(config)
        self.call_every = self._cfg.call_every

    @override
    def context_reads(self) -> dict[str, str]:
        # Keys need not be identifiers, so values arrive by key.
        return {value.key: value.key for value in self._cfg.recorded}

    def pre_session(self, session: Session) -> None:
        return None

    def post_session(self, session: Session) -> None:
        return None

    def pre_iteration_callback(self, session: Session) -> None:
        return None

    def post_iteration_callback(self, session: Session, /, *args: Any, **reads: Any) -> None:
        emitter = self.get_dependency("event_emitter")
        for value in self._cfg.recorded:
            emitter.emit(self.save(session, value, reads[value.key]))

    def save(self, session: Session, recorded: RecordedValue, value: Any) -> SessionDataSaved:
        """Write `value` (recorded as `recorded`) for this iteration; what was written."""
        file_format = next((candidate for candidate in self.file_formats if candidate.accepts(value)), None)
        what = f"data_recorder value {recorded.name!r} (iteration_context key {recorded.key!r})"
        if file_format is None:
            kinds = ", ".join(f"{candidate.kind} ({type(candidate).__name__})" for candidate in self.file_formats)
            hint = "; record numbers with metrics_recorder" if isinstance(value, numbers.Real) else ""
            raise TypeError(f"{what} is a {type(value).__name__}, which no data file format writes "
                            f"(it writes: {kinds}){hint}")
        relative = f"{DATA_FOLDER}/{recorded.name}/{session.iteration}.{file_format.extension}"
        path = Path(session.session_config.session_dir) / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        partial = path.with_name(path.name + ".partial")
        try:
            with open(partial, "wb") as file:
                description = file_format.write(value, file)
        except ValueError as error:
            partial.unlink(missing_ok=True)
            raise ValueError(f"{what}: {error}") from None
        os.replace(partial, path)              # a reader never sees half a file
        return SessionDataSaved(
            name=recorded.name, iteration=session.iteration, path=relative, kind=file_format.kind,
            shape=description.shape, dtype=description.dtype, columns=description.columns,
            view=recorded.view)

    def apply_extension_config(self, config: Mapping, changed_paths: frozenset[tuple[str, ...]]) -> None:
        unsupported = changed_paths - {("call_every",)}
        if unsupported:
            names = ", ".join(".".join(path) for path in sorted(unsupported))
            raise ValueError("data_recorder session extension does not allow changes to: " + names)
        self._parse_config_schema(config)
        self.call_every = self._cfg.call_every
