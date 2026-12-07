"""`data_recorder`: records the values a session computes, by kind, each
kind in its own section with its own `call_every`.

`scalars` are numbers: they travel in `session.metrics` events and a printed
line. `tensors` and `tables` are too large for that, so each is written to a
file in the session directory and a `session.data_saved` event says what and
where it is (as `checkpoint.saved` does for a checkpoint). How a value is
written is a `DataFileFormat`: `.npy` for tensors and CSV for tables.
Where a value is written is said by its section, never guessed from the
value: a one-element tensor is a scalar under `scalars` and a file under
`tensors`, a dict is several scalars, several files or one table.
"""

from __future__ import annotations

import csv
import math
import numbers
import os
import re
import sys
from abc import ABC, abstractmethod
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Annotated, Any, ClassVar, Literal, NotRequired, TypedDict, override

import numpy as np
import torch

from naavik import events
from naavik.components import ExtendableComponent, LifecycleHook, hook, rank_zero_only, requires_resource
from naavik.components.builtin.observability import (
    SessionMetrics,
    metrics_line,
    open_log_file,
    reported,
    scalar_pairs,
)
from naavik.components.config_schema import parse_component_config, positive_every
from naavik.components.json_schema import Description, Minimum

if TYPE_CHECKING:
    from naavik.session import Session

#: The session directory's folder data files are written in.
DATA_FOLDER = "data"
#: The charts a recorded value may suggest (`view`); the UI can switch.
DATA_VIEWS = ("line", "heatmap", "histogram", "image", "table")
DataView = Literal[DATA_VIEWS]

_NAME_PART = re.compile(r"[A-Za-z0-9_.-]+")
#: `SessionDataSaved.kind` of a tensor in events stored before it was "tensor".
EARLIER_TENSOR_KIND = "array"


@events.event_type("session.data_saved")
@dataclass(frozen=True)
class SessionDataSaved:
    """`data_recorder` wrote a tensor or table of the iteration to a data file."""

    #: The configured name (`values` key); `/` groups names.
    name: str
    #: The session's iteration when it was written.
    iteration: int
    #: The file, relative to the session directory, `/`-separated.
    path: str
    #: What the file holds: "tensor" or "table".
    kind: str
    #: A tensor's shape; a table's (rows, columns).
    shape: tuple = ()
    #: A tensor's element type (numpy's name); None for a table.
    dtype: str | None = None
    #: A table's column names, in order; None for a tensor.
    columns: tuple | None = None
    #: The chart the config suggests (`DATA_VIEWS`); None: chosen from the data.
    view: str | None = None

    def __post_init__(self) -> None:
        if self.kind == EARLIER_TENSOR_KIND:      # stored before tensors were named so
            object.__setattr__(self, "kind", NpyFormat.kind)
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
    """A tensor (torch tensor or numpy array) as numpy's `.npy`: exact shape
    and element type, readable without numpy too."""

    kind = "tensor"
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
            raise ValueError(f"a tensor of {value.dtype} cannot be written as .npy: {error}") from None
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
    """A recorded tensor or table with a suggested chart."""

    key: Annotated[str, Description("The iteration_context key whose value is recorded.")]
    view: NotRequired[Annotated[DataView, Description(
        "The chart suggested for it: line, heatmap, histogram, image or table; the viewer may switch.")]]


#: A section's `call_every` when it leaves it out.
DEFAULT_CALL_EVERY = 10
_CALL_EVERY = Annotated[int, Minimum(1), Description(
    "Record on the first iteration, every call_every-th, and the last; 10 when left out.")]


class ScalarsSection(TypedDict, total=False):
    """`data_recorder.scalars`: numbers, as `session.metrics` events and a printed line."""

    call_every: _CALL_EVERY
    optimizer: Annotated[bool, Description(
        "Also record the optimizer's learning rates, gradient norm, loss and completed steps, when it reports"
        " them; true when left out.")]
    log_file: Annotated[str | None, Description(
        "File the printed lines are written to (appended to when a run resumes); stdout when left out.")]
    values: Annotated[dict[str, str], Description(
        "What to record, as {name: iteration_context key}; each value is a number, a one-element tensor, or a"
        " dict of them (recorded as name/<key>).")]


class TensorsSection(TypedDict, total=False):
    """`data_recorder.tensors`: tensors and numpy arrays, as `.npy` files."""

    call_every: _CALL_EVERY
    values: Annotated[dict[str, str | DataValueSpec], Description(
        "What to record, as {name: iteration_context key} or {name: {key, view}}; each value is a tensor or"
        " numpy array, or a dict of them (one file each, as name/<key>).")]


class TablesSection(TypedDict, total=False):
    """`data_recorder.tables`: tables, as CSV files."""

    call_every: _CALL_EVERY
    values: Annotated[dict[str, str | DataValueSpec], Description(
        "What to record, as {name: iteration_context key} or {name: {key, view}}; each value is a table: a"
        " dict of equal-length columns (lists, tuples, 1-D tensors or arrays).")]


#: The sections, in the order they are recorded, and the keys each takes.
SECTION_KEYS: dict[str, frozenset[str]] = {
    "scalars": frozenset({"call_every", "optimizer", "log_file", "values"}),
    "tensors": frozenset({"call_every", "values"}),
    "tables": frozenset({"call_every", "values"}),
}
#: Keys of the entry's form before sections, and where each went.
_EARLIER_KEYS = {
    "call_every": "each section's call_every",
    "values": "tensors.values (tensors and numpy arrays) or tables.values (tables)",
    "optimizer": "scalars.optimizer",
    "log_file": "scalars.log_file",
}


@dataclass(frozen=True)
class RecordedValue:
    """One `values` entry of a section, in the one form."""
    name: str
    key: str
    view: str | None = None


@dataclass(frozen=True)
class RecordedSection:
    """One section of the config, as recorded."""
    #: "scalars", "tensors" or "tables".
    name: str
    call_every: int
    values: tuple[RecordedValue, ...]
    #: `scalars` only: record the optimizer's values too.
    optimizer: bool = False
    #: `scalars` only: the file the printed lines go to (None: stdout).
    log_file: str | None = None

    def due(self, iteration: int, max_iterations: int | None) -> bool:
        """Whether the section records at `iteration`: the first, the last,
        and every `call_every`-th."""
        return iteration in (1, max_iterations) or iteration % self.call_every == 0


@dataclass(frozen=True)
class DataRecorderConfig:
    """The `data_recorder` config: what is recorded, in a section per kind,
    each with its own `call_every`. A section records only when given; an
    entry gives at least one.
    """

    scalars: Annotated[ScalarsSection | None, Description(
        "Numbers, recorded as session.metrics events (the run's charts, Comparisons, summarize) and printed"
        " as a line.")] = None
    tensors: Annotated[TensorsSection | None, Description(
        "Tensors and numpy arrays, each written to data/<name>/<iteration>.npy.")] = None
    tables: Annotated[TablesSection | None, Description(
        "Tables, each written to data/<name>/<iteration>.csv.")] = None

    @staticmethod
    def check_keys(values: Mapping) -> None:
        earlier = [key for key in _EARLIER_KEYS if key in values]
        if earlier:
            moved = "; ".join(f"{key} -> {_EARLIER_KEYS[key]}" for key in earlier)
            raise ValueError(f"data_recorder records in sections (scalars, tensors, tables), each with its "
                             f"own call_every; move {', '.join(earlier)} into them: {moved}")

    def __post_init__(self) -> None:
        sections = self.sections
        if not sections:
            raise ValueError("data_recorder records nothing: give scalars, tensors or tables")
        # Tensors and tables share data/: one name's folder holds its files only.
        _check_folders_apart([value.name for section in sections if section.name != "scalars"
                              for value in section.values])

    @property
    def sections(self) -> tuple[RecordedSection, ...]:
        """The sections given, each in the one form."""
        return tuple(_section(name, getattr(self, name)) for name in SECTION_KEYS
                     if getattr(self, name) is not None)


def _section(name: str, entry: Any) -> RecordedSection:
    where = f"data_recorder.{name}"
    accepted = sorted(SECTION_KEYS[name])
    if not isinstance(entry, Mapping):
        raise ValueError(f"{where} must be a mapping of {', '.join(accepted)}; got {entry!r}")
    unknown = sorted(set(entry) - SECTION_KEYS[name], key=str)
    if unknown:
        raise ValueError(f"{where} has unknown keys {unknown}; accepted keys: {accepted}")
    call_every = entry.get("call_every", DEFAULT_CALL_EVERY)
    positive_every(call_every, f"{where}.call_every")
    values = entry.get("values", {})
    if not isinstance(values, Mapping):
        raise ValueError(f"{where}.values must be a mapping of name to iteration_context key; got {values!r}")
    if name != "scalars":
        recorded = tuple(_data_value(where, value_name, value) for value_name, value in values.items())
        if not recorded:
            raise ValueError(f"{where} records nothing: give values")
        return RecordedSection(name=name, call_every=call_every, values=recorded)
    optimizer = entry.get("optimizer", True)
    if not isinstance(optimizer, bool):
        raise ValueError(f"{where}.optimizer must be true or false; got {optimizer!r}")
    log_file = entry.get("log_file")
    if log_file is not None and (not isinstance(log_file, str) or not log_file):
        raise ValueError(f"{where}.log_file must be a file path; got {log_file!r}")
    recorded = tuple(_scalar_value(where, value_name, key) for value_name, key in values.items())
    if not recorded and not optimizer:
        raise ValueError(f"{where} records nothing: give values, or leave optimizer true")
    return RecordedSection(name=name, call_every=call_every, values=recorded, optimizer=optimizer,
                           log_file=log_file)


def _scalar_value(where: str, name: Any, key: Any) -> RecordedValue:
    for kind, text in (("name", name), ("key", key)):
        if not isinstance(text, str) or not text:
            raise ValueError(f"{where}.values maps non-empty names to non-empty iteration_context keys; "
                             f"got {kind} {text!r}")
    return RecordedValue(name=name, key=key)


def _folder_name_problem(name: Any) -> str | None:
    """Why `name` cannot be a data folder (`/`-separated parts), or None."""
    parts = name.split("/") if isinstance(name, str) else None
    if not parts or any(part in (".", "..") or not _NAME_PART.fullmatch(part) for part in parts):
        return ("names are folder names: letters, digits, '_', '-' and '.' in parts separated by '/' "
                f"(not '.' or '..'); got {name!r}")
    if any(part.startswith("checkpoints") for part in parts):
        return (f"name {name!r} has a part starting with 'checkpoints': fetching a session leaves such "
                "folders out (they are checkpoints), so its files would not come")
    return None


def _data_value(where: str, name: Any, entry: Any) -> RecordedValue:
    problem = _folder_name_problem(name)
    if problem is not None:
        raise ValueError(f"{where}.values {problem}")
    if isinstance(entry, str):
        key, view = entry, None
    elif isinstance(entry, Mapping):
        unknown = sorted(set(entry) - {"key", "view"})
        if unknown or "key" not in entry:
            raise ValueError(f"{where}.values.{name} is {{key, view}}, key required; got {dict(entry)!r}")
        key, view = entry["key"], entry.get("view")
        if view is not None and view not in DATA_VIEWS:
            raise ValueError(f"{where}.values.{name}.view must be one of {list(DATA_VIEWS)}; got {view!r}")
    else:
        raise ValueError(f"{where}.values.{name} must be a key or {{key, view}}; got {entry!r}")
    if not isinstance(key, str) or not key:
        raise ValueError(f"{where}.values.{name} needs a non-empty iteration_context key; got {key!r}")
    return RecordedValue(name=name, key=key, view=view)


def _check_folders_apart(names: list[str]) -> None:
    """A name's folder holds its files only: `a` and `a/b` would share one,
    as would `a` under both tensors and tables."""
    seen: set[str] = set()
    for name in names:
        if name in seen:
            raise ValueError(f"data_recorder records {name!r} under both tensors and tables: both would "
                             f"write into the folder {DATA_FOLDER}/{name}; rename one")
        seen.add(name)
    for name in names:
        for other in names:
            if other.startswith(name + "/"):
                raise ValueError(f"data_recorder names {name!r} and {other!r} would share the folder "
                                 f"{DATA_FOLDER}/{name}; rename one")


def _tensor_files(name: str, value: Any, what: str) -> list[tuple[str, Any]]:
    """`value` as (name, tensor) pairs: a tensor or numpy array under `name`,
    a dict as one per entry (`name/key`, nested dicts likewise)."""
    if NpyFormat().accepts(value):
        return [(name, value)]
    if isinstance(value, Mapping):
        if not value:
            raise ValueError(f"{what} is an empty dict: it holds no tensor to write")
        files = []
        for key, item in value.items():
            entry = f"{name}/{key}" if isinstance(key, str) else None
            if entry is None or "/" in key or _folder_name_problem(entry) is not None:
                raise ValueError(f"{what} has the key {key!r}: a dict's keys name folders: letters, digits, "
                                 "'_', '-' and '.' (not '.', '..' or starting with 'checkpoints')")
            files.extend(_tensor_files(entry, item, what))
        return files
    hint = "; record numbers under scalars" if isinstance(value, numbers.Real) else ""
    raise TypeError(f"{what} is a {type(value).__name__}: tensors records tensors and numpy arrays, or a "
                    f"dict of them{hint}")


@rank_zero_only
@requires_resource("event_emitter")
@hook("data_recorder")
class DataRecorder(LifecycleHook, ExtendableComponent):
    """Records the iteration's values after its steps, each section on its
    own `call_every` (and on the first and last iteration):

    - `scalars`: the optimizer's values (`optimizer: true`, the default) and
      the numbers `values` names, as a `session.metrics` event (through the
      `event_emitter`) and a printed line, to stdout or `log_file`;
    - `tensors`: each to `<session_dir>/data/<name>/<iteration>.npy`;
    - `tables`: each to `<session_dir>/data/<name>/<iteration>.csv`;

    each file described by a `session.data_saved` event (a run recording an
    iteration again replaces its file). The hook runs every gcd of the
    sections' `call_every`s. The values are iteration_context keys, read
    like any step's inputs, so a key no step writes is an error when the
    session is built; a value of the wrong kind for its section is an error
    naming it. Rank 0 only. Extending a run may change each section's
    `call_every`.
    """

    config_schema = DataRecorderConfig
    #: How the printed line starts.
    line_prefix = "Iteration"
    #: The format each file-writing section writes in.
    file_formats: ClassVar[dict[str, DataFileFormat]] = {"tensors": NpyFormat(), "tables": CsvFormat()}

    def __init__(self, config: Mapping | None = None) -> None:
        super().__init__(config)
        self._log_file = sys.stdout
        self._take_sections()

    @classmethod
    @override
    def check_instances(cls, configs: Mapping[str, Any]) -> None:
        """Refuse two instances recording one scalar name (the run's charts
        and table would keep one of the two values) or writing into one
        data folder (`a` and `a`, or `a` and `a/b`)."""
        scalars: dict[str, str] = {}
        folders: list[tuple[str, str]] = []
        for instance, config in configs.items():
            try:
                sections = parse_component_config(cls, config).sections
            except (TypeError, ValueError):
                continue                    # refused where it is built, saying why
            for section in sections:
                for value in section.values:
                    if section.name != "scalars":
                        folders.append((value.name, instance))
                    elif scalars.setdefault(value.name, instance) != instance:
                        raise ValueError(
                            f"{scalars[value.name]} and {instance} both record the scalar {value.name!r}: the "
                            "run's charts and metrics table would keep only one of the two; rename it in one")
        for name, instance in folders:
            for other, other_instance in folders:
                if other_instance != instance and (other == name or other.startswith(name + "/")):
                    raise ValueError(
                        f"{instance} records {name!r} and {other_instance} records {other!r}: both would write "
                        f"into the folder {DATA_FOLDER}/{name}; rename one")

    def _take_sections(self) -> None:
        self._sections = self._cfg.sections
        self.call_every = math.gcd(*(section.call_every for section in self._sections))

    @override
    def context_reads(self) -> dict[str, str]:
        # From the parsed config, which planning has without the constructor.
        # Keys need not be identifiers, so values arrive by key.
        keys = (value.key for section in self._cfg.sections for value in section.values)
        return {key: key for key in dict.fromkeys(keys)}

    def _scalars_section(self) -> RecordedSection | None:
        return next((section for section in self._sections if section.name == "scalars"), None)

    def pre_session(self, session: Session) -> None:
        scalars = self._scalars_section()
        if scalars is not None and scalars.log_file is not None:
            self._log_file = open_log_file(scalars.log_file, session, "data_recorder")

    def post_session(self, session: Session) -> None:
        log_file, self._log_file = self._log_file, sys.stdout
        if log_file is not sys.stdout:
            log_file.close()

    def pre_iteration_callback(self, session: Session) -> None:
        return None

    def post_iteration_callback(self, session: Session, /, *args: Any, **reads: Any) -> None:
        emitter = self.get_dependency("event_emitter")
        max_iterations = session.session_config.max_iterations
        for section in self._sections:
            if not section.due(session.iteration, max_iterations):
                continue
            if section.name == "scalars":
                metrics = self.metrics(session, section, reads)
                print(metrics_line(self.line_prefix, metrics), file=self._log_file, flush=True)
                emitter.emit(metrics)
                continue
            for recorded in section.values:
                for saved in self.save(session, section, recorded, reads[recorded.key]):
                    emitter.emit(saved)

    def metrics(self, session: Session, section: RecordedSection, reads: Mapping[str, Any]) -> SessionMetrics:
        """The scalars recorded at this iteration."""
        values: dict[str, float] = {}
        for recorded in section.values:
            values.update(scalar_pairs(recorded.name, reads[recorded.key], "data_recorder.scalars value"))
        lrs = grad_norm = loss = completed_steps = None
        if section.optimizer:
            reported_lrs = reported(session, "current_lrs")
            lrs = None if reported_lrs is None else tuple(float(lr) for lr in reported_lrs)
            reported_norm, reported_loss = reported(session, "grad_norm"), reported(session, "last_loss")
            grad_norm = None if reported_norm is None else float(reported_norm)
            loss = None if reported_loss is None else float(reported_loss)
            steps = reported(session, "completed_steps")
            completed_steps = None if steps is None else int(steps)
        return SessionMetrics(iteration=session.iteration,
                              max_iterations=session.session_config.max_iterations,
                              lrs=lrs, grad_norm=grad_norm, loss=loss, completed_steps=completed_steps,
                              values=values)

    def save(self, session: Session, section: RecordedSection, recorded: RecordedValue,
             value: Any) -> list[SessionDataSaved]:
        """Write `value` (recorded as `recorded` under `section`) for this
        iteration; what was written, a file per tensor or table."""
        what = f"data_recorder.{section.name} value {recorded.name!r} (iteration_context key {recorded.key!r})"
        file_format = self.file_formats[section.name]
        if section.name == "tensors":
            files = _tensor_files(recorded.name, value, what)
        elif file_format.accepts(value):
            files = [(recorded.name, value)]
        else:
            hint = ("; record numbers under scalars" if isinstance(value, numbers.Real)
                    else "; record tensors under tensors" if NpyFormat().accepts(value) else "")
            raise TypeError(f"{what} is a {type(value).__name__}: tables records tables, dicts of "
                            f"equal-length columns{hint}")
        return [self._write(session, name, item, file_format, recorded.view, what) for name, item in files]

    @staticmethod
    def _write(session: Session, name: str, value: Any, file_format: DataFileFormat, view: str | None,
               what: str) -> SessionDataSaved:
        relative = f"{DATA_FOLDER}/{name}/{session.iteration}.{file_format.extension}"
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
            name=name, iteration=session.iteration, path=relative, kind=file_format.kind,
            shape=description.shape, dtype=description.dtype, columns=description.columns, view=view)

    def apply_extension_config(self, config: Mapping, changed_paths: frozenset[tuple[str, ...]]) -> None:
        allowed = {(section.name, "call_every") for section in self._sections}
        unsupported = changed_paths - allowed
        if unsupported:
            names = ", ".join(".".join(path) for path in sorted(unsupported))
            may = ", ".join(".".join(path) for path in sorted(allowed))
            raise ValueError(f"data_recorder session extension does not allow changes to: {names} "
                             f"(it may change {may})")
        self._parse_config_schema(config)
        self._take_sections()
