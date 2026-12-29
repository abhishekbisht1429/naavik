"""`data_recorder`: records the values a session computes, by kind, each
kind in its own section with its own `call_every`.

`scalars` are numbers: they travel in `session.metrics` events and a printed
line. `tensors` and `tables` are too large for that, so each is written to a
file in the session directory and a `session.data_saved` event says what and
where it is (as `checkpoint.saved` does for a checkpoint). How a value is
written is a `DataFileFormat` (`naavik.data_files`, which also reads them
back): `.npy` for tensors and CSV for tables. `summaries` are tensors too
large to keep sample by sample: each is reduced over its samples here, where
it is computed (`naavik.summaries`, on its own device), and only its summary
per entry is written. `pictures` are drawn by the session itself (a
matplotlib figure) and written as PNG.
Where a value is written is said by its section, never guessed from the
value: a one-element tensor is a scalar under `scalars` and a file under
`tensors`, a dict is several scalars, several files or one table.
"""

from __future__ import annotations

import math
import numbers
import os
import re
import sys
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Annotated, Any, ClassVar, Literal, NotRequired, TypedDict, override

import numpy as np
import torch

from naavik.components import (
    ExtendableComponent,
    LifecycleHook,
    configuration_schema,
    hook,
    rank_zero_only,
    requires_resource,
)
from naavik.components.builtin.observability import (
    SessionMetrics,
    metrics_line,
    open_log_file,
    reported,
    scalar_pairs,
)
from naavik.components.config_schema import parse_component_config, positive_every
from naavik.components.json_schema import Description, Minimum
from naavik.quantities import COMBINES, REDUCING_COMBINES, ROLES, QuantityDeclaration, SessionQuantitiesDeclared
from naavik.summaries import summary_operators
from naavik.data_files import (  # noqa: F401  (the formats and the event are kept importable from here)
    EARLIER_TENSOR_KIND,
    CsvFormat,
    DataDescription,
    DataFileFormat,
    NpyFormat,
    PngFormat,
    SessionDataSaved,
    SummaryFormat,
)

if TYPE_CHECKING:
    from naavik.session import Session

#: The session directory's folder data files are written in.
DATA_FOLDER = "data"
#: The charts a recorded value may suggest (`view`); the UI can switch.
DATA_VIEWS = ("line", "heatmap", "histogram", "image", "scatter", "table")
DataView = Literal[DATA_VIEWS]
QuantityRole = Literal[ROLES]

_NAME_PART = re.compile(r"[A-Za-z0-9_.-]+")
_ROLE = Annotated[QuantityRole, Description(
    "What the session's iterations are to this quantity: progress (the ordered steps of one process: its last"
    " and best value mean something) or sample (passes over data in no order: its mean and spread do). When"
    " left out: progress in a training session, sample in an analysis.")]
_WEIGHT = Annotated[str, Description(
    "The scalar recorded here (by its name under scalars.values) that holds how many samples each value stands"
    " for: a batch's size, for a batch's mean. A mean over the session then weighs each value by it.")]
_COMBINE = Annotated[Literal[COMBINES], Description(
    "How an analysis's records of this value, one per batch, are combined into its result: mean (weighed by its"
    " weight when it has one), sum, min, max or last give one value; concat keeps every value (numbers: all of"
    " them; a tensor: joined along its sample_axis; a table: every row). Left out: not combined, unless it is"
    " chosen where the results are shown.")]
_FAMILY = Annotated[str, Description(
    "The value is a dict, recorded as one entry per key: with this, its entries are read as one quantity with"
    " an axis of this name (a value per layer: layer).")]


class ScalarValueSpec(TypedDict):
    """A recorded scalar with what is declared of it."""

    key: Annotated[str, Description("The iteration_context key whose value is recorded.")]
    weight: NotRequired[_WEIGHT]
    role: NotRequired[_ROLE]
    family: NotRequired[_FAMILY]
    combine: NotRequired[_COMBINE]


class DataValueSpec(TypedDict):
    """A recorded table with a suggested chart."""

    key: Annotated[str, Description("The iteration_context key whose value is recorded.")]
    view: NotRequired[Annotated[DataView, Description(
        "The chart suggested for it: line, heatmap, histogram, image or table; the viewer may switch.")]]
    combine: NotRequired[_COMBINE]


class TensorValueSpec(DataValueSpec):
    """A recorded tensor with a suggested chart and what is declared of it."""

    axes: NotRequired[Annotated[list[str], Description(
        "A name for each of the tensor's axes, in order (layer, head): what its charts call them.")]]
    labels: NotRequired[Annotated[dict[str, list[str]], Description(
        "The labels along an axis, by the axis's name: one per index.")]]
    sample_axis: NotRequired[Annotated[str, Description(
        "The axis (one of axes) that holds the samples the value was computed for, a batch: its length may"
        " differ from one iteration to the next, and every sample counts once.")]]
    weight: NotRequired[_WEIGHT]
    role: NotRequired[_ROLE]
    family: NotRequired[_FAMILY]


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
    values: Annotated[dict[str, str | ScalarValueSpec], Description(
        "What to record, as {name: iteration_context key} or {name: {key, weight, role, family, combine}}; each value is"
        " a number, a one-element tensor, or a dict of them (recorded as name/<key>).")]


class TensorsSection(TypedDict, total=False):
    """`data_recorder.tensors`: tensors and numpy arrays, as `.npy` files."""

    call_every: _CALL_EVERY
    values: Annotated[dict[str, str | TensorValueSpec], Description(
        "What to record, as {name: iteration_context key} or {name: {key, view, axes, labels, sample_axis,"
        " weight, role, family, combine}}; each value is a tensor or numpy array, or a dict of them (one file each, as"
        " name/<key>).")]


class TablesSection(TypedDict, total=False):
    """`data_recorder.tables`: tables, as CSV files."""

    call_every: _CALL_EVERY
    values: Annotated[dict[str, str | DataValueSpec], Description(
        "What to record, as {name: iteration_context key} or {name: {key, view, combine}}; each value is a table: a"
        " dict of equal-length columns (lists, tuples, 1-D tensors or arrays).")]


class SummaryValueSpec(DataValueSpec):
    """A value recorded as its summary over its samples, and what is declared of it."""

    axes: NotRequired[Annotated[list[str], Description(
        "A name for each of the value's axes, in order (sample, layer, head).")]]
    labels: NotRequired[Annotated[dict[str, list[str]], Description(
        "The labels along an axis, by the axis's name: one per index.")]]
    sample_axis: NotRequired[Annotated[str, Description(
        "The axis (one of axes) that holds the samples: the value is reduced over it, here, where it is computed."
        " Left out: the value is one sample.")]]
    role: NotRequired[_ROLE]


class SummariesSection(TypedDict, total=False):
    """`data_recorder.summaries`: tensors reduced over their samples where they are computed."""

    call_every: _CALL_EVERY
    values: Annotated[dict[str, str | SummaryValueSpec], Description(
        "What to record, as {name: iteration_context key} or {name: {key, view, axes, labels, sample_axis, role,"
        " combine}};"
        " each value is a tensor or numpy array (or a dict of them), reduced over its sample axis on its own"
        " device and written as a summary per entry: how many samples, their mean and spread, lowest and highest.")]


class PictureValueSpec(TypedDict):
    """A recorded picture."""

    key: Annotated[str, Description("The iteration_context key whose value is recorded.")]


class PicturesSection(TypedDict, total=False):
    """`data_recorder.pictures`: pictures the session draws, as `.png` files."""

    call_every: _CALL_EVERY
    values: Annotated[dict[str, str | PictureValueSpec], Description(
        "What to record, as {name: iteration_context key} or {name: {key}}; each value is a matplotlib figure, a"
        " PIL image or the bytes of a PNG or JPEG file, or a dict of them (one file each, as name/<key>).")]


#: The sections, in the order they are recorded, and the keys each takes.
SECTION_KEYS: dict[str, frozenset[str]] = {
    "scalars": frozenset({"call_every", "optimizer", "log_file", "values"}),
    "tensors": frozenset({"call_every", "values"}),
    "tables": frozenset({"call_every", "values"}),
    "summaries": frozenset({"call_every", "values"}),
    "pictures": frozenset({"call_every", "values"}),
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
    #: What is declared of the quantity (`naavik.quantities`); nothing unless the entry says.
    declaration: QuantityDeclaration = field(default_factory=QuantityDeclaration)


@dataclass(frozen=True)
class RecordedSection:
    """One section of the config, as recorded."""
    #: Its name: a key of `SECTION_KEYS`.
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
    summaries: Annotated[SummariesSection | None, Description(
        "Tensors reduced over their samples where they are computed (on their own device), each written as a"
        " summary to data/<name>/<iteration>.npz: for a value too large to keep sample by sample.")] = None
    pictures: Annotated[PicturesSection | None, Description(
        "Pictures the session draws (matplotlib figures, images), each written to data/<name>/<iteration>.png;"
        " an experiment's page slides through them by iteration.")] = None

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
            raise ValueError("data_recorder records nothing: give scalars, tensors, tables or summaries, or pictures")
        # Tensors and tables share data/: one name's folder holds its files only.
        _check_folders_apart([value.name for section in sections if section.name != "scalars"
                              for value in section.values])
        _check_weights(sections)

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
        recorded = tuple(_data_value(where, value_name, value, _DECLARED[name], viewed=name != "pictures")
                         for value_name, value in values.items())
        if not recorded:
            raise ValueError(f"{where} records nothing: give values")
        return RecordedSection(name=name, call_every=call_every, values=recorded)
    optimizer = entry.get("optimizer", True)
    if not isinstance(optimizer, bool):
        raise ValueError(f"{where}.optimizer must be true or false; got {optimizer!r}")
    log_file = entry.get("log_file")
    if log_file is not None and (not isinstance(log_file, str) or not log_file):
        raise ValueError(f"{where}.log_file must be a file path; got {log_file!r}")
    recorded = tuple(_scalar_value(where, value_name, entry) for value_name, entry in values.items())
    if not recorded and not optimizer:
        raise ValueError(f"{where} records nothing: give values, or leave optimizer true")
    return RecordedSection(name=name, call_every=call_every, values=recorded, optimizer=optimizer,
                           log_file=log_file)


#: What an entry of each section may declare of its quantity, beside its key (and the view of one drawn from its values).
_DECLARED: dict[str, tuple[str, ...]] = {
    "scalars": ("weight", "role", "family", "combine"),
    "tensors": ("axes", "labels", "sample_axis", "weight", "role", "family", "combine"),
    "tables": ("combine",),
    "summaries": ("axes", "labels", "sample_axis", "role", "combine"),
    "pictures": (),
}
#: The strategies a section's values can be combined by (`combine`): a table's rows only join; a summary holds
#: no samples to join.
_COMBINES: dict[str, tuple[str, ...]] = {
    "scalars": COMBINES, "tensors": COMBINES, "tables": ("concat",), "summaries": REDUCING_COMBINES,
}


def _declaration(where: str, name: str, entry: Mapping, declared: tuple[str, ...]) -> QuantityDeclaration:
    """What the entry `name` declares of its quantity; a ValueError says where it is wrong."""
    said = {key: entry[key] for key in declared if entry.get(key) is not None}
    if isinstance(said.get("axes"), list):
        said["axes"] = tuple(said["axes"])
    try:
        declaration = QuantityDeclaration(**said)
    except ValueError as error:
        raise ValueError(f"{where}.values.{name}: {error}") from None
    section = where.rsplit(".", 1)[-1]
    if declaration.combine is not None:
        allowed = _COMBINES[section]
        if declaration.combine not in allowed:
            raise ValueError(f"{where}.values.{name}.combine is one of {', '.join(allowed)} for {section}; "
                             f"got {declaration.combine!r}")
        if declaration.combine == "concat" and section == "tensors" and declaration.sample_axis is None:
            raise ValueError(f"{where}.values.{name}: combine concat joins a tensor's records along its sample axis; "
                             "name it (axes and sample_axis)")
    return declaration


def _scalar_value(where: str, name: Any, entry: Any) -> RecordedValue:
    declaration = QuantityDeclaration()
    key = entry
    if isinstance(name, str) and name and isinstance(entry, Mapping):
        accepted = ("key", *_DECLARED["scalars"])
        unknown = sorted(set(entry) - set(accepted), key=str)
        if unknown or "key" not in entry:
            raise ValueError(f"{where}.values.{name} is {{{', '.join(accepted)}}}, key required; got {dict(entry)!r}")
        key, declaration = entry["key"], _declaration(where, name, entry, _DECLARED["scalars"])
    for kind, text in (("name", name), ("key", key)):
        if not isinstance(text, str) or not text:
            raise ValueError(f"{where}.values maps non-empty names to non-empty iteration_context keys; "
                             f"got {kind} {text!r}")
    return RecordedValue(name=name, key=key, declaration=declaration)


def _check_weights(sections: tuple[RecordedSection, ...]) -> None:
    """A weight names a scalar this recorder records, at every iteration the weighed value is."""
    scalars = next((section for section in sections if section.name == "scalars"), None)
    of_name = {value.name: value for value in (scalars.values if scalars is not None else ())}
    for section in sections:
        for value in section.values:
            weight = value.declaration.weight
            if weight is None:
                continue
            where = f"data_recorder.{section.name}.values.{value.name}.weight"
            if weight not in of_name:
                raise ValueError(f"{where} names {weight!r}, which is not a scalar this recorder records "
                                 f"(scalars.values has: {', '.join(of_name) or 'none'})")
            if weight == value.name and section.name == "scalars":
                raise ValueError(f"{where}: a quantity is not its own weight")
            if of_name[weight].declaration.family is not None:
                raise ValueError(f"{where} names {weight!r}, a family: a weight is one scalar")
            if section.call_every % scalars.call_every:
                raise ValueError(
                    f"{where}: {value.name} is recorded every {section.call_every} iterations and its weight "
                    f"{weight} every {scalars.call_every}: a value recorded without its weight is not counted; "
                    f"make {section.name}.call_every a multiple of scalars.call_every")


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


def _data_value(where: str, name: Any, entry: Any, declared: tuple[str, ...] = (), viewed: bool = True) -> RecordedValue:
    """`viewed`: the entry may suggest a view (a picture has one: itself)."""
    problem = _folder_name_problem(name)
    if problem is not None:
        raise ValueError(f"{where}.values {problem}")
    declaration = QuantityDeclaration()
    if isinstance(entry, str):
        key, view = entry, None
    elif isinstance(entry, Mapping):
        accepted = ("key", *(("view",) if viewed else ()), *declared)
        unknown = sorted(set(entry) - set(accepted), key=str)
        if unknown or "key" not in entry:
            raise ValueError(f"{where}.values.{name} is {{{', '.join(accepted)}}}, key required; got {dict(entry)!r}")
        key, view = entry["key"], entry.get("view")
        declaration = _declaration(where, name, entry, declared)
        if view is not None and view not in DATA_VIEWS:
            raise ValueError(f"{where}.values.{name}.view must be one of {list(DATA_VIEWS)}; got {view!r}")
    else:
        raise ValueError(f"{where}.values.{name} must be a key or {{{'key, view' if viewed else 'key'}}}; got {entry!r}")
    if not isinstance(key, str) or not key:
        raise ValueError(f"{where}.values.{name} needs a non-empty iteration_context key; got {key!r}")
    return RecordedValue(name=name, key=key, view=view, declaration=declaration)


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


def _check_family(what: str, recorded: RecordedValue, value: Any, members: list[str]) -> None:
    """A quantity declared a family is a dict with one value per key."""
    family = recorded.declaration.family
    if family is None:
        return
    if not isinstance(value, Mapping):
        raise TypeError(f"{what} declares the family {family!r}: its value is a dict with an entry per {family}; "
                        f"got a {type(value).__name__}")
    deeper = [member for member in members if "/" in member[len(recorded.name) + 1:]]
    if deeper:
        raise ValueError(f"{what} declares the family {family!r}: its dict holds a value per {family}, not dicts "
                         f"of dicts ({deeper[0]})")


def _check_axes(what: str, declaration: QuantityDeclaration, value: Any) -> None:
    """A tensor has the axes its entry declares, and as many indices along one as it has labels."""
    axes = declaration.axes
    if axes is None:
        return
    shape = tuple(int(size) for size in value.shape)
    if len(shape) != len(axes):
        raise ValueError(f"{what} declares {len(axes)} axes ({', '.join(axes)}) and has {len(shape)}: shape {shape}")
    for axis, labels in declaration.labels.items():
        size = shape[axes.index(axis)]
        if size != len(labels):
            raise ValueError(f"{what} declares {len(labels)} labels along {axis} and has {size} there")


def _summarised(value: Any, declaration: QuantityDeclaration, iteration: int, what: str) -> dict[str, np.ndarray]:
    """`value`'s summary over its samples (its declared sample axis; one
    sample without one), a part of the summary per array, each of the
    value's shape beside its samples. Reduced on the value's own device, in
    64 bits (on the cpu for a device that has none: `mps`)."""
    tensor = value.detach() if isinstance(value, torch.Tensor) else torch.as_tensor(np.asarray(value))
    if tensor.dtype.is_complex:
        raise ValueError(f"{what} is a {tensor.dtype} tensor: real numbers are summarised")
    if tensor.device.type == "mps":
        tensor = tensor.cpu()
    reduce = summary_operators("torch", device=tensor.device)
    if declaration.sample_axis is not None:
        tensor = tensor.movedim(declaration.axes.index(declaration.sample_axis), 0)
    else:
        tensor = tensor.unsqueeze(0)
    samples, shape = tensor.shape[0], tuple(tensor.shape[1:])
    if samples == 0:
        raise ValueError(f"{what} has no sample at iteration {iteration}: its sample axis is empty")
    values = tensor.reshape(samples, -1)
    entries = values.shape[1]
    single = reduce.of_values(torch.full((values.numel(),), iteration, dtype=torch.int64), values.reshape(-1))
    of_entry = torch.arange(entries, device=tensor.device).repeat(samples)
    return {name: part.reshape(shape) for name, part in reduce.parts(reduce.merged(single, of_entry, entries)).items()}


#: What a section that also takes a dict of its values records: (one, all).
_FILE_VALUES = {
    "tensors": ("tensor", "tensors and numpy arrays"),
    "pictures": ("picture", "matplotlib figures, PIL images and the bytes of PNG or JPEG files"),
}


def _value_files(name: str, value: Any, what: str, file_format: DataFileFormat, section: str) -> list[tuple[str, Any]]:
    """`value` as (name, value) pairs of what `file_format` writes: one of
    its kind under `name`, a dict as one per entry (`name/key`, nested dicts
    likewise). `section`: the one whose values they are (`_FILE_VALUES`)."""
    one, all_of_them = _FILE_VALUES[section]
    if file_format.accepts(value):
        return [(name, value)]
    if isinstance(value, Mapping):
        if not value:
            raise ValueError(f"{what} is an empty dict: it holds no {one} to write")
        files = []
        for key, item in value.items():
            entry = f"{name}/{key}" if isinstance(key, str) else None
            if entry is None or "/" in key or _folder_name_problem(entry) is not None:
                raise ValueError(f"{what} has the key {key!r}: a dict's keys name folders: letters, digits, "
                                 "'_', '-' and '.' (not '.', '..' or starting with 'checkpoints')")
            files.extend(_value_files(entry, item, what, file_format, section))
        return files
    hint = "; record numbers under scalars" if isinstance(value, numbers.Real) else ""
    raise TypeError(f"{what} is a {type(value).__name__}: {section} records {all_of_them}, or a "
                    f"dict of them{hint}")


@rank_zero_only
@requires_resource("event_emitter")
@hook("data_recorder")
@configuration_schema(DataRecorderConfig)
class DataRecorder(LifecycleHook, ExtendableComponent):
    """Records the iteration's values after its steps, each section on its
    own `call_every` (and on the first and last iteration):

    - `scalars`: the optimizer's values (`optimizer: true`, the default) and
      the numbers `values` names, as a `session.metrics` event (through the
      `event_emitter`) and a printed line, to stdout or `log_file`;
    - `tensors`: each to `<session_dir>/data/<name>/<iteration>.npy`;
    - `tables`: each to `<session_dir>/data/<name>/<iteration>.csv`;
    - `summaries`: each, reduced over its sample axis, to
      `<session_dir>/data/<name>/<iteration>.npz`;
    - `pictures`: each to `<session_dir>/data/<name>/<iteration>.png`;

    each file described by a `session.data_saved` event (a run recording an
    iteration again replaces its file). The hook runs every gcd of the
    sections' `call_every`s. The values are iteration_context keys, read
    like any step's inputs, so a key no step writes is an error when the
    session is built; a value of the wrong kind for its section is an error
    naming it. Rank 0 only. Extending a run may change each section's
    `call_every`.
    """

    #: How the printed line starts.
    line_prefix = "Iteration"
    #: The format each file-writing section writes in.
    file_formats: ClassVar[dict[str, DataFileFormat]] = {"tensors": NpyFormat(), "tables": CsvFormat(),
                                                         "summaries": SummaryFormat(), "pictures": PngFormat()}

    def __init__(self) -> None:
        super().__init__()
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
        # What is declared of the quantities, said once before any is recorded (nothing: no event).
        declared = {value.name: value.declaration.as_json() for section in self._sections
                    for value in section.values if value.declaration.declares}
        if declared:
            self.get_dependency("event_emitter").emit(SessionQuantitiesDeclared(quantities=declared))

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
            pairs = scalar_pairs(recorded.name, reads[recorded.key], "data_recorder.scalars value")
            _check_family(f"data_recorder.scalars value {recorded.name!r}", recorded, reads[recorded.key],
                          [tag for tag, _ in pairs])
            values.update(pairs)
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
        iteration; what was written, a file per tensor, table or picture."""
        what = f"data_recorder.{section.name} value {recorded.name!r} (iteration_context key {recorded.key!r})"
        file_format = self.file_formats[section.name]
        if section.name in ("tensors", "summaries"):
            files = _value_files(recorded.name, value, what, NpyFormat(), "tensors")     # (reduced below, for a summary)
            _check_family(what, recorded, value, [name for name, _ in files])
            for name, item in files:
                _check_axes(f"{what}, {name}" if name != recorded.name else what, recorded.declaration, item)
            if section.name == "summaries":             # reduced here, where the value is
                files = [(name, _summarised(item, recorded.declaration, session.iteration, what)) for name, item in files]
        elif section.name == "pictures":
            files = _value_files(recorded.name, value, what, file_format, section.name)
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
            shape=description.shape, dtype=description.dtype, columns=description.columns, view=view,
            format=file_format.name)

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
