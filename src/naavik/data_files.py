"""Data files: the files a session writes its recorded tensors, tables and
pictures to, and the event that describes each.

A `DataFileFormat` says how one kind of value is laid out in a file, both
ways: `write` for whoever records (`data_recorder`), `read` for whoever
shows what was recorded (`naavik.presentation`). A file's format is named in
its `session.data_saved` event, so a reader asks for that format by name
(`data_file_format`) and never guesses it from the file's name. Another
format is another `DataFileFormat` in `DATA_FILE_FORMATS`.

This module is neutral ground between recording and presenting: it knows
neither, and it does not import torch (a torch tensor is recognised only
when torch is already loaded, which it is wherever one exists; a matplotlib
figure and a PIL image likewise).
"""

from __future__ import annotations

import csv
import io
import numbers
import os
import struct
import sys
from abc import ABC, abstractmethod
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, ClassVar

import numpy as np

from naavik import events
from naavik.summaries.layout import PARTS

#: `SessionDataSaved.kind` of a tensor in events stored before it was "tensor".
EARLIER_TENSOR_KIND = "array"


@dataclass(frozen=True)
class DataDescription:
    """What a format wrote, as the event says it."""
    shape: tuple[int, ...]
    dtype: str | None = None
    columns: tuple[str, ...] | None = None


@dataclass(frozen=True)
class Table:
    """A table as a file holds it: its column names and its rows of cells
    (text, as written)."""
    columns: tuple[str, ...]
    rows: tuple[tuple[str, ...], ...]


@dataclass(frozen=True)
class Picture:
    """A picture, encoded: `png` is a whole PNG file of `width` x `height` pixels."""

    width: int
    height: int
    png: bytes


class DataFileFormat(ABC):
    """How one kind of value is written to a data file, and read from it."""

    #: Its name, as `SessionDataSaved.format` says it.
    name: ClassVar[str]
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

    @abstractmethod
    def read(self, source: Any) -> Any:
        """The value a file holds, as its kind is held (a tensor: an array;
        a table: a `Table`). `source` is the file's path, read as it is used
        where the format can (a slice then reads only its part), or its whole
        content as bytes. Raises ValueError or OSError for a file that is not
        one of this format."""


def _is_torch_tensor(value: Any) -> bool:
    """Whether `value` is a torch tensor, without importing torch: a tensor
    exists only where torch is loaded."""
    torch = sys.modules.get("torch")
    return torch is not None and isinstance(value, torch.Tensor)


class NpyFormat(DataFileFormat):
    """A tensor (torch tensor or numpy array) as numpy's `.npy`: exact shape
    and element type, readable without numpy too."""

    name = "npy"
    kind = "tensor"
    extension = "npy"

    def accepts(self, value: Any) -> bool:
        return _is_torch_tensor(value) or isinstance(value, np.ndarray)

    def write(self, value: Any, file: Any) -> DataDescription:
        if _is_torch_tensor(value):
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

    def read(self, source: Any) -> np.ndarray:
        if isinstance(source, (bytes, bytearray, memoryview)):
            return np.load(io.BytesIO(source), allow_pickle=False)
        return np.load(os.fspath(source), mmap_mode="r", allow_pickle=False)


class CsvFormat(DataFileFormat):
    """A table -- a mapping of column name to equal-length columns (lists,
    tuples, 1-D tensors or arrays) of numbers, booleans or strings -- as CSV
    with a header row."""

    name = "csv"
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

    def read(self, source: Any) -> Table:
        if isinstance(source, (bytes, bytearray, memoryview)):
            text = bytes(source).decode("utf-8")
        else:
            with open(os.fspath(source), encoding="utf-8", newline="") as file:
                text = file.read()
        records = list(csv.reader(io.StringIO(text, newline="")))
        header, rows = (records[0], records[1:]) if records else ([], [])
        uneven = next((index for index, row in enumerate(rows) if len(row) != len(header)), None)
        if uneven is not None:
            raise ValueError(f"row {uneven + 1} has {len(rows[uneven])} cells, the header {len(header)}")
        return Table(tuple(header), tuple(tuple(row) for row in rows))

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
        if _is_torch_tensor(column) or isinstance(column, np.ndarray):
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


class SummaryFormat(DataFileFormat):
    """A value's summary over its samples (`naavik.summaries`), reduced where
    the value was computed: numpy's `.npz`, an array per part of the
    summary's layout, each of the value's shape beside its samples (an entry
    of the value at each index). What is written and read is those parts, by
    name."""

    name = "summary"
    kind = "summary"
    extension = "npz"

    def accepts(self, value: Any) -> bool:
        return isinstance(value, Mapping) and all(part in value for part, _ in PARTS)

    def write(self, value: Any, file: Any) -> DataDescription:
        parts = {part: np.asarray(value[part], dtype=np.int64 if holds == "int" else np.float64) for part, holds in PARTS}
        shapes = {array.shape for array in parts.values()}
        if len(shapes) != 1:
            raise ValueError(f"a summary's parts are of one shape; got {sorted(shapes)}")
        np.savez(file, **parts)
        return DataDescription(shape=tuple(int(size) for size in shapes.pop()))

    def read(self, source: Any) -> dict[str, np.ndarray]:
        opened = np.load(io.BytesIO(source) if isinstance(source, (bytes, bytearray, memoryview)) else os.fspath(source),
                         allow_pickle=False)
        if not hasattr(opened, "files"):
            raise ValueError("not a summary: one array, where an array per part of a summary is held")
        with opened:
            missing = [part for part, _ in PARTS if part not in opened.files]
            if missing:
                raise ValueError(f"not a summary: it lacks {', '.join(missing)}")
            return {part: opened[part] for part, _ in PARTS}


_PNG_START = b"\x89PNG\r\n\x1a\n"
_JPEG_START = b"\xff\xd8\xff"


class PngFormat(DataFileFormat):
    """A picture as PNG: a matplotlib figure (drawn at its own size and
    resolution, and left open), a PIL image, or the bytes of a PNG file (kept
    as they are) or of a JPEG one (its pixels, as PNG)."""

    name = "png"
    kind = "picture"
    extension = "png"

    def accepts(self, value: Any) -> bool:
        if isinstance(value, (bytes, bytearray, memoryview)):
            return bytes(value[:8]) == _PNG_START or bytes(value[:3]) == _JPEG_START
        return self._is(value, "matplotlib.figure", "Figure") or self._is(value, "PIL.Image", "Image")

    def write(self, value: Any, file: Any) -> DataDescription:
        content = self._encoded(value)
        picture = self.read(content)
        file.write(content)
        return DataDescription(shape=(picture.height, picture.width))

    def read(self, source: Any) -> Picture:
        if isinstance(source, (bytes, bytearray, memoryview)):
            content = bytes(source)
        else:
            with open(os.fspath(source), "rb") as file:
                content = file.read()
        # Its header says its size; its last chunk, that it is whole.
        if not content.startswith(_PNG_START) or content[12:16] != b"IHDR" or b"IEND" not in content[-12:]:
            raise ValueError("not a whole PNG picture")
        width, height = struct.unpack(">II", content[16:24])
        return Picture(width, height, content)

    @staticmethod
    def _is(value: Any, module: str, name: str) -> bool:
        """Whether `value` is of the class `name` of `module`, which is loaded wherever one exists."""
        loaded = sys.modules.get(module)
        return loaded is not None and isinstance(value, getattr(loaded, name))

    @classmethod
    def _encoded(cls, value: Any) -> bytes:
        made = io.BytesIO()
        if cls._is(value, "matplotlib.figure", "Figure"):
            value.savefig(made, format="png")
            return made.getvalue()
        if isinstance(value, (bytes, bytearray, memoryview)):
            if bytes(value[:8]) == _PNG_START:
                return bytes(value)
            from PIL import Image

            try:
                value = Image.open(io.BytesIO(value))
                value.load()
            except OSError as error:
                raise ValueError(f"the JPEG picture cannot be read: {error}") from None
        try:
            value.save(made, format="PNG")
        except OSError as error:
            raise ValueError(f"a {value.mode} picture cannot be written as PNG: {error}; "
                             "convert it first (e.g. .convert('RGB'))") from None
        return made.getvalue()


#: Every format a data file may be in. The first of a kind is the one events
#: stored before they named their format were written in.
DATA_FILE_FORMATS: tuple[DataFileFormat, ...] = (NpyFormat(), CsvFormat(), SummaryFormat(), PngFormat())


def data_file_format(name: str | None, kind: str) -> DataFileFormat:
    """The format named `name` (`SessionDataSaved.format`). None -- an event
    stored before formats were named -- is the format files of `kind` were
    written in then. Raises ValueError for a name or kind no format has."""
    if name is None:
        earlier = next((candidate for candidate in DATA_FILE_FORMATS if candidate.kind == kind), None)
        if earlier is None:
            raise ValueError(f"no data file format holds a {kind}; kinds: "
                             f"{', '.join(sorted({candidate.kind for candidate in DATA_FILE_FORMATS}))}")
        return earlier
    found = next((candidate for candidate in DATA_FILE_FORMATS if candidate.name == name), None)
    if found is None:
        raise ValueError(f"{name!r} is not a data file format; formats: "
                         f"{', '.join(candidate.name for candidate in DATA_FILE_FORMATS)}")
    if found.kind != kind:
        raise ValueError(f"the data file format {name!r} holds a {found.kind}, not a {kind}")
    return found


@events.event_type("session.data_saved")
@dataclass(frozen=True)
class SessionDataSaved:
    """`data_recorder` wrote a tensor, table or picture of the iteration to a data file."""

    #: The configured name (`values` key); `/` groups names.
    name: str
    #: The session's iteration when it was written.
    iteration: int
    #: The file, relative to the session directory, `/`-separated.
    path: str
    #: What the file holds: "tensor", "table", "summary" (a value's summary over its samples) or "picture".
    kind: str
    #: A tensor's shape; a table's (rows, columns); a summary's value's shape beside its samples; a
    #: picture's (height, width) in pixels.
    shape: tuple = ()
    #: A tensor's element type (numpy's name); None for a table.
    dtype: str | None = None
    #: A table's column names, in order; None for a tensor.
    columns: tuple | None = None
    #: The chart the config suggests (`DATA_VIEWS`); None: chosen from the data.
    view: str | None = None
    #: The format the file is in (`DataFileFormat.name`). None in events
    #: stored before formats were named: `.npy` for a tensor, CSV for a table
    #: (`data_file_format`).
    format: str | None = None

    def __post_init__(self) -> None:
        if self.kind == EARLIER_TENSOR_KIND:      # stored before tensors were named so
            object.__setattr__(self, "kind", NpyFormat.kind)
        # Read back from a file store, sequences arrive as lists.
        object.__setattr__(self, "shape", tuple(self.shape))
        if self.columns is not None:
            object.__setattr__(self, "columns", tuple(self.columns))


__all__ = ["CsvFormat", "DATA_FILE_FORMATS", "DataDescription", "DataFileFormat", "EARLIER_TENSOR_KIND",
           "NpyFormat", "Picture", "PngFormat", "SessionDataSaved", "SummaryFormat", "Table", "data_file_format"]
