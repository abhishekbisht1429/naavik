"""What a renderer draws: the presentation types.

A presentation is data with what it means, never how it looks: no colours,
no chart library. The control room draws it, and so can anything else. Each
type is a frozen dataclass that goes to JSON and back (`as_json`,
`from_json`).

`Curves` is one scalar quantity of several sessions over iterations: a line
per session and a band per seed group. Iterations are shown in buckets (of
one iteration when everything fits the budget), and each bucket is named by
its first iteration (`start`), which is what an update replaces it by.
"""

from __future__ import annotations

import dataclasses
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

#: The most points a line is drawn with unless asked otherwise.
DEFAULT_POINTS = 2000


class PresentationError(Exception):
    """What was asked cannot be presented; the message says why."""


@dataclass(frozen=True)
class MissingLaunch:
    """A launch selected that ran on another host and has no fetched copy
    here: the `index`-th of the selection's launches."""

    index: int
    launch: str
    message: str


class NotFetched(PresentationError):
    """Launches selected ran elsewhere and have no fetched copy here
    (`missing`); fetching them is what is left to do."""

    def __init__(self, missing: Sequence[MissingLaunch]):
        self.missing = tuple(missing)
        super().__init__("\n".join(each.message for each in self.missing))


@dataclass(frozen=True)
class Selection:
    """Which sessions to present, and how they are grouped: the sessions of
    launches and of recorded runs on this machine, and those found under
    directories. Sessions that differ only in their seed form a seed group."""

    #: Launches, by their ID (read where they ran when that is this machine,
    #: else from their fetched copy; never downloaded).
    launches: tuple[str, ...] = ()
    #: Recorded runs, by their id or the start of it.
    runs: tuple[str, ...] = ()
    #: Directories holding session directories.
    directories: tuple[str, ...] = ()
    #: Only sessions whose id matches one of these globs; not those matching `exclude`.
    include: tuple[str, ...] = ()
    exclude: tuple[str, ...] = ()
    #: Whether sessions that differ only in their seed are grouped.
    seed_groups: bool = True
    #: The seed's config paths, and config keys left out of the comparison (None: the usual ones).
    seed_keys: tuple[str, ...] | None = None
    ignored_keys: tuple[str, ...] | None = None
    #: Where fetched copies of launches are (None: where `naavik fetch` run here puts them).
    fetched: str | None = None


@dataclass(frozen=True)
class IterationRange:
    """The iterations shown: from `first` to `last`, both included (None:
    from the first recorded, to the last)."""

    first: int | None = None
    last: int | None = None

    def __post_init__(self) -> None:
        for name in ("first", "last"):
            bound = getattr(self, name)
            if bound is not None and (isinstance(bound, bool) or not isinstance(bound, int) or bound < 1):
                raise PresentationError(f"an iteration range's {name} iteration is an integer of at least 1; got {bound!r}")
        if self.first is not None and self.last is not None and self.last < self.first:
            raise PresentationError(f"an iteration range ends at or after its start; got {self.first} to {self.last}")


@dataclass(frozen=True)
class AnalysedCheckpoint:
    """A checkpoint as one analysis analysed it: the training run
    `experiment` of the launch `launch`, at its training iteration
    `iteration`, analysed with the analysis's own `settings` (each by name,
    its own seed among them: as `AnalysedWith` gives them). An analysis
    presentation given some presents only the analyses they name."""

    launch: str
    experiment: str
    iteration: int
    settings: Mapping[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        for name in ("launch", "experiment"):
            given = getattr(self, name)
            if not isinstance(given, str) or not given:
                raise PresentationError(f"an analysed checkpoint's {name} is named; got {given!r}")
        if isinstance(self.iteration, bool) or not isinstance(self.iteration, int) or self.iteration < 0:
            raise PresentationError(f"an analysed checkpoint's iteration is an integer of at least 0; got {self.iteration!r}")
        if not isinstance(self.settings, Mapping) or not all(isinstance(name, str) for name in self.settings):
            raise PresentationError(f"an analysed checkpoint's settings are values by name; got {self.settings!r}")


@dataclass(frozen=True)
class Budget:
    """How much a presentation may hold. `points`: the most points one line
    is drawn with; a bucket of several iterations draws up to four (its
    first, lowest, highest and last value)."""


    points: int = DEFAULT_POINTS
    #: The most cells a grid of values is shown with (a larger one is pooled).
    cells: int = 250_000
    #: The most rows of a table.
    rows: int = 1000
    #: The most points of a scatter (more are thinned evenly).
    scatter_points: int = 20_000

    def __post_init__(self) -> None:
        for name, least in (("points", 4), ("cells", 1), ("rows", 1), ("scatter_points", 1)):
            given = getattr(self, name)
            if isinstance(given, bool) or not isinstance(given, int) or given < least:
                raise PresentationError(f"a budget's {name} is an integer of at least {least}; got {given!r}")


@dataclass(frozen=True)
class RecordedSession:
    """A session whose recorded values are presented."""

    session_id: str
    session_dir: str
    #: Its seed group (the sessions that differ only in their seed); None: in none.
    group: str | None = None
    #: Its scalars as already read, by tag, each a sequence of points
    #: (`step`, `value`, `wall_time`) in step order: what is presented when
    #: given. None: its scalars are read from its events. (A session with
    #: TensorBoard files is given as `reporting` read it, those files and its
    #: events merged; with no place in a store to continue from, a change in
    #: them makes an update a reset.)
    scalars: Mapping[str, Sequence[Any]] | None = field(default=None, compare=False, repr=False)
    #: Its event store, when that is not the file in `session_dir` here: the
    #: store of a session on another host (`naavik.events`, read where it
    #: is), with `host` naming where.
    store: Any = field(default=None, compare=False, repr=False)
    host: str | None = None
    #: How a file of the session is read, by its path in the session
    #: directory, when the directory is not here: a function giving its bytes.
    read_file: Any = field(default=None, compare=False, repr=False)


@dataclass(frozen=True)
class LineBucket:
    """What one session recorded in one bucket of iterations."""

    #: The bucket's first iteration: its name.
    start: int
    #: How many finite values it holds, and how many that are not (left out of the rest).
    count: int
    nonfinite: int
    #: Of the finite values (None without one); the lowest and highest with
    #: the earliest iteration each was reached at.
    mean: float | None
    low: float | None
    low_iteration: int | None
    high: float | None
    high_iteration: int | None
    #: The first and the last value recorded (None when that value is not
    #: finite), and their iterations.
    first_value: float | None
    first_value_iteration: int
    last_value: float | None
    last_value_iteration: int


@dataclass(frozen=True)
class Line:
    """One session's values of the quantity."""

    session_id: str
    group: str | None
    #: Finite values in the range shown, and values not finite (left out).
    values: int
    nonfinite: int
    #: In a whole presentation, every bucket holding a value, in iteration
    #: order; in an update, the buckets to replace.
    buckets: tuple[LineBucket, ...]
    #: In an update: the starts of the buckets shown that hold nothing now.
    removed: tuple[int, ...] = ()


@dataclass(frozen=True)
class BandBucket:
    """A seed group in one bucket of iterations: each member counts once,
    by its mean in the bucket, however many values it recorded there."""

    start: int
    #: Members with a finite value in the bucket, and members without.
    seeds: int
    missing: int
    #: Of the members' means: their mean, their sample standard deviation
    #: (None with fewer than two members), the lowest and the highest.
    mean: float
    deviation: float | None
    lowest_mean: float
    highest_mean: float
    #: The lowest and highest value any member recorded in the bucket.
    low: float
    high: float


@dataclass(frozen=True)
class Band:
    """A seed group's values of the quantity."""

    group: str
    #: The sessions of the group, with or without the quantity.
    members: int
    buckets: tuple[BandBucket, ...]
    #: In an update: the starts of the buckets shown in which no member has
    #: a finite value now (a resume recorded them again as not finite).
    removed: tuple[int, ...] = ()


@dataclass(frozen=True)
class Curves:
    """One scalar quantity over iterations: a line per session, a band per
    seed group."""

    quantity: str
    #: How many iterations a bucket spans; 1: every recorded value is shown.
    bucket_width: int
    #: The range asked for (None: open on that side).
    first_iteration: int | None
    last_iteration: int | None
    lines: tuple[Line, ...]
    bands: tuple[Band, ...]
    #: What the presentation leaves out or reduces, said.
    notes: tuple[str, ...]
    #: What to ask an update with (`curves_update`).
    cursor: str

    def as_json(self) -> dict[str, Any]:
        return dataclasses.asdict(self)

    @classmethod
    def from_json(cls, raw: dict[str, Any]) -> Curves:
        try:
            return cls(quantity=raw["quantity"], bucket_width=raw["bucket_width"],
                       first_iteration=raw["first_iteration"], last_iteration=raw["last_iteration"],
                       lines=_lines(raw["lines"]), bands=_bands(raw["bands"]), notes=tuple(raw["notes"]),
                       cursor=raw["cursor"])
        except (KeyError, TypeError) as error:
            raise ValueError(f"not curves: {error!r}") from None


@dataclass(frozen=True)
class CurvesUpdate:
    """What changed in `Curves` since a cursor: applied with `apply_update`,
    it gives what asking anew would."""

    #: True: the buckets shown no longer mean what they did (another bucket
    #: width, another range, another store), or no usable cursor was given.
    #: `curves` then holds everything and replaces what is shown.
    reset: bool
    curves: Curves | None
    #: Without a reset: each changed line and band with its counts as they
    #: are now, only the buckets to replace (or add) by their `start`, and
    #: the starts of the buckets to take away (`removed`).
    lines: tuple[Line, ...]
    bands: tuple[Band, ...]
    notes: tuple[str, ...]
    cursor: str

    def as_json(self) -> dict[str, Any]:
        return dataclasses.asdict(self)

    @classmethod
    def from_json(cls, raw: dict[str, Any]) -> CurvesUpdate:
        try:
            return cls(reset=raw["reset"], curves=None if raw["curves"] is None else Curves.from_json(raw["curves"]),
                       lines=_lines(raw["lines"]), bands=_bands(raw["bands"]), notes=tuple(raw["notes"]),
                       cursor=raw["cursor"])
        except (KeyError, TypeError) as error:
            raise ValueError(f"not a curves update: {error!r}") from None


@dataclass(frozen=True)
class AcrossPoint:
    """The sessions of one line at one value of x: each counts once, by its
    value of the field."""

    x: float
    sessions: int
    mean: float
    #: Their sample standard deviation; None with fewer than two sessions.
    deviation: float | None
    low: float
    high: float


@dataclass(frozen=True)
class AcrossLine:
    """The sessions that share every other setting, by their value of x."""

    #: The settings that tell the line from the others, said: `lr=0.1, depth=4`.
    name: str
    settings: Mapping[str, Any]
    points: tuple[AcrossPoint, ...]


@dataclass(frozen=True)
class Across:
    """One value per session (a field of a quantity: its last value, its
    best, the mean of its last points) against a setting the sessions differ
    in: a hyperparameter, or the training iteration of the checkpoint an
    analysis session analysed."""

    quantity: str
    field: str
    #: The setting on the x axis (a column of the summary).
    x: str
    lines: tuple[AcrossLine, ...]
    notes: tuple[str, ...]

    def as_json(self) -> dict[str, Any]:
        return dataclasses.asdict(self)

    @classmethod
    def from_json(cls, raw: dict[str, Any]) -> Across:
        try:
            return cls(quantity=raw["quantity"], field=raw["field"], x=raw["x"], notes=tuple(raw["notes"]),
                       lines=tuple(AcrossLine(line["name"], dict(line["settings"]),
                                              tuple(AcrossPoint(**point) for point in line["points"]))
                                   for line in raw["lines"]))
        except (KeyError, TypeError) as error:
            raise ValueError(f"not an across presentation: {error!r}") from None


@dataclass(frozen=True)
class AnalysisCell:
    """One analysis of one checkpoint, as one of its quantity's values: what
    it says over the samples it went through."""

    #: The analysis's own settings (those the analyses shown differ in), and its name from them.
    analysis: str
    settings: Mapping[str, Any]
    #: The training session whose checkpoint it analysed, and that checkpoint's training iteration.
    launch: str
    experiment: str
    checkpoint: int
    #: Which value of the quantity: a family's key or a tensor's label; None for a scalar.
    entry: str | None
    #: The analysis session shown (the newest of its repeats), and how many repeats there are.
    session_id: str
    repeats: int
    #: The value asked for (`AnalysisValues.field`); None: not defined (no value counted).
    value: float | None
    #: How many samples it counts, how many it left out as not finite, or for a missing weight.
    samples: int
    nonfinite: int
    missing_weight: int
    #: Over the samples counted: their (weighted) mean, their sample standard
    #: deviation (None with fewer than two), the lowest and the highest.
    mean: float | None
    deviation: float | None
    low: float | None
    high: float | None
    #: The analysis session file it ran (None: its launch ran one file, not recorded per task).
    file: str | None = None
    #: The analysis's own launch and experiment (None: not found under a launch).
    analysis_launch: str | None = None
    analysis_experiment: str | None = None
    #: The session ids of its older repeats (pooled in with `repeats="pooled"`).
    others: tuple[str, ...] = ()
    #: Where it stands along training as asked (`AnalysisValues.along`): its checkpoint's iteration, or
    #: that iteration's share of its run's training (0 to 1); None: not said (read from before it was).
    at: float | None = None


@dataclass(frozen=True)
class AnalysisValues:
    """A quantity of the analyses of a training's checkpoints: a cell per
    analysis, checkpoint and entry of the quantity."""

    quantity: str
    #: Which value each cell gives (`mean`, `min`, `max`, `last`), and what the
    #: analyses' iterations are to the quantity (`sample` or `progress`).
    field: str
    role: str
    #: How repeats are taken: `newest` or `pooled`.
    repeats: str
    #: The name of the axis the entries are along (a family's, a tensor's); None for a scalar.
    axis: str | None
    cells: tuple[AnalysisCell, ...]
    notes: tuple[str, ...]
    #: What a place along training is: `iteration` (a checkpoint's) or `share` (of its run's training).
    along: str = "iteration"

    def as_json(self) -> dict[str, Any]:
        return dataclasses.asdict(self)

    @classmethod
    def from_json(cls, raw: dict[str, Any]) -> AnalysisValues:
        try:
            return cls(quantity=raw["quantity"], field=raw["field"], role=raw["role"], repeats=raw["repeats"],
                       axis=raw["axis"], notes=tuple(raw["notes"]), along=raw.get("along", "iteration"),
                       cells=tuple(AnalysisCell(**{**cell, "settings": dict(cell["settings"]),
                                                   "others": tuple(cell.get("others", ()))}) for cell in raw["cells"]))
        except (KeyError, TypeError) as error:
            raise ValueError(f"not an analysis values presentation: {error!r}") from None


@dataclass(frozen=True)
class EntryAxis:
    """One named axis of a quantity's entries (a tensor's declared axis, a family's key axis) and its
    labels, in order."""

    name: str
    labels: tuple[str, ...]


@dataclass(frozen=True)
class AnalysisQuantity:
    """A quantity the analyses recorded, as it is presented: once, whatever
    its members or files."""

    name: str
    #: `scalar`, `family` (scalars by key, read as one), `tensor` or `summary` (a tensor reduced where recorded).
    kind: str
    #: The axis its entries are along, and their labels; None and () for a scalar.
    axis: str | None
    entries: tuple[str, ...]
    #: What the analyses' iterations are to it (`sample` or `progress`), and the values it may be asked for.
    role: str
    fields: tuple[str, ...]
    #: The quantity that weighs its values (None: 1 each); the quantities it is itself the weight of.
    weight: str | None
    weighs: tuple[str, ...]
    #: How many of the analyses shown recorded it.
    analyses: int
    #: Its entries' axes, each apart (`axis` and `entries` flatten them: `head × layer`, `cls, 0`); () for a scalar.
    axes: tuple[EntryAxis, ...] = ()


@dataclass(frozen=True)
class AnalysedWith:
    """One combination of the analysis's own settings a training run was
    analysed with (its own seed among them), and at which of the run's
    checkpoints, in order."""

    settings: Mapping[str, Any]
    checkpoints: tuple[int, ...]


@dataclass(frozen=True)
class AnalysedRun:
    """A training run whose checkpoints were analysed: its settings (seeds
    among them), the checkpoints analysed, in order, and each combination of
    the analysis's own settings it was analysed with, in the order first met."""

    launch: str
    experiment: str
    settings: Mapping[str, Any]
    checkpoints: tuple[int, ...]
    analysed_with: tuple[AnalysedWith, ...] = ()
    #: The iterations its training was resolved to (the largest its analysed checkpoints say: an extended
    #: run's earlier ones say less); None: not recorded where it was analysed.
    total_iterations: int | None = None


@dataclass(frozen=True)
class AnalysisSetting:
    """A setting the analyses shown differ in: the analysis's own (`of`:
    `analysis`) or its training run's (`training`), each value it has, and
    whether it is a seed."""

    name: str
    of: str
    values: tuple
    seed: bool


@dataclass(frozen=True)
class AnalysisQuantities:
    """What the analyses of a training's checkpoints measured, and over what:
    each quantity once, the training runs analysed, the settings they differ in."""

    #: The analysis session file asked for (None: every one).
    analysis: str | None
    quantities: tuple[AnalysisQuantity, ...]
    runs: tuple[AnalysedRun, ...]
    settings: tuple[AnalysisSetting, ...]
    notes: tuple[str, ...]
    #: The analysis launches whose analyses these are, in the order first met (one found outside a
    #: launch is not among them).
    launches: tuple[str, ...] = ()

    def as_json(self) -> dict[str, Any]:
        return dataclasses.asdict(self)

    @classmethod
    def from_json(cls, raw: dict[str, Any]) -> AnalysisQuantities:
        try:
            return cls(
                analysis=raw["analysis"], notes=tuple(raw["notes"]), launches=tuple(raw.get("launches", ())),
                quantities=tuple(AnalysisQuantity(**{**each, "entries": tuple(each["entries"]),
                                                     "fields": tuple(each["fields"]), "weighs": tuple(each["weighs"]),
                                                     "axes": tuple(EntryAxis(axis["name"], tuple(axis["labels"]))
                                                                   for axis in each.get("axes", ()))})
                                 for each in raw["quantities"]),
                runs=tuple(AnalysedRun(each["launch"], each["experiment"], dict(each["settings"]),
                                       tuple(each["checkpoints"]),
                                       tuple(AnalysedWith(dict(made["settings"]), tuple(made["checkpoints"]))
                                             for made in each.get("analysed_with", ())),
                                       each.get("total_iterations"))
                           for each in raw["runs"]),
                settings=tuple(AnalysisSetting(each["name"], each["of"], tuple(each["values"]), each["seed"])
                               for each in raw["settings"]))
        except (KeyError, TypeError) as error:
            raise ValueError(f"not an analysis quantities presentation: {error!r}") from None


@dataclass(frozen=True)
class OverTrainingLine:
    """One seed group's analyses of a quantity with an axis, as the model
    trained: a value per entry and checkpoint."""

    #: The settings that tell the line from the others, said: `depth=2, lr=0.1`.
    name: str
    settings: Mapping[str, Any]
    #: The points along training, in order, the columns: the checkpoints' training iterations, or their
    #: shares of training (`ValueOverTraining.along`).
    checkpoints: tuple[float, ...]
    #: How many analyses the line has at each checkpoint (each counts once).
    analyses: tuple[int, ...]
    #: `values[entry][checkpoint]`: the mean over those analyses of each one's
    #: value of the entry; None: no analysis has it there.
    values: tuple[tuple[float | None, ...], ...]


@dataclass(frozen=True)
class ValueOverTraining:
    """A quantity with an axis (a family, a tensor with one axis beside its
    samples) against the training iteration of the checkpoint analysed."""

    quantity: str
    field: str
    role: str
    repeats: str
    #: The axis and its entries, in order: the rows.
    axis: str
    entries: tuple[str, ...]
    lines: tuple[OverTrainingLine, ...]
    #: The least and the greatest value over every line (None: no value).
    low: float | None
    high: float | None
    notes: tuple[str, ...]
    #: What a place along training is: `iteration` (a checkpoint's) or `share` (of its run's training).
    along: str = "iteration"

    def as_json(self) -> dict[str, Any]:
        return dataclasses.asdict(self)

    @classmethod
    def from_json(cls, raw: dict[str, Any]) -> ValueOverTraining:
        try:
            lines = tuple(OverTrainingLine(line["name"], dict(line["settings"]), tuple(line["checkpoints"]),
                                           tuple(line["analyses"]), tuple(tuple(row) for row in line["values"]))
                          for line in raw["lines"])
            return cls(quantity=raw["quantity"], field=raw["field"], role=raw["role"], repeats=raw["repeats"],
                       axis=raw["axis"], entries=tuple(raw["entries"]), lines=lines, low=raw["low"], high=raw["high"],
                       notes=tuple(raw["notes"]), along=raw.get("along", "iteration"))
        except (KeyError, TypeError) as error:
            raise ValueError(f"not a value over training presentation: {error!r}") from None


@dataclass(frozen=True)
class ValueOverSettings:
    """One value of the analyses (a single value, or one entry of a quantity
    with an axis) at one place along training, over one or two of the settings
    they differ in: a cell per pair of their values, the mean over the analyses
    there, each counting once; every other setting fixed or averaged over,
    seeds always averaged over."""

    quantity: str
    #: The entry of a quantity with an axis laid out (None: a single value).
    entry: str | None
    field: str
    role: str
    repeats: str
    #: What a place along training is (`iteration` or `share`), the place shown, and every place an
    #: analysis is at (what it may be), in order.
    along: str
    at: float
    points: tuple[float, ...]
    #: The setting down the rows and the one across the columns (None: over the rows' alone, one column):
    #: `cells` names its axes by them and labels each row and column with its value.
    rows: str
    columns: str | None
    cells: ValueCells
    #: How many analyses each cell's value is the mean of, row by row (0: none there).
    analyses: tuple[int, ...]
    #: The settings held at one value, and those whose values the cells average over.
    fixed: Mapping[str, Any]
    averaged: tuple[str, ...]
    notes: tuple[str, ...]

    def as_json(self) -> dict[str, Any]:
        return dataclasses.asdict(self)

    @classmethod
    def from_json(cls, raw: dict[str, Any]) -> ValueOverSettings:
        try:
            cells = raw["cells"]
            return cls(**{**raw, "points": tuple(raw["points"]), "analyses": tuple(raw["analyses"]),
                          "fixed": dict(raw["fixed"]), "averaged": tuple(raw["averaged"]), "notes": tuple(raw["notes"]),
                          "cells": ValueCells(**{**cells, "values": tuple(cells["values"]),
                                                 "row_labels": None if cells["row_labels"] is None else tuple(cells["row_labels"]),
                                                 "column_labels": None if cells["column_labels"] is None
                                                 else tuple(cells["column_labels"])})})
        except (KeyError, TypeError) as error:
            raise ValueError(f"not a value over settings presentation: {error!r}") from None


@dataclass(frozen=True)
class AnalysisHistogram:
    """One value of the analyses (a single value, or one entry of a quantity
    with an axis) counted in equal bins: each analysis's value counted once,
    wherever along training it is."""

    quantity: str
    #: The entry of a quantity with an axis counted (None: a single value).
    entry: str | None
    field: str
    role: str
    repeats: str
    histogram: ValueHistogram
    #: How many analyses' values are counted (one with none is not).
    analyses: int
    notes: tuple[str, ...]

    def as_json(self) -> dict[str, Any]:
        return dataclasses.asdict(self)

    @classmethod
    def from_json(cls, raw: dict[str, Any]) -> AnalysisHistogram:
        try:
            counted = raw["histogram"]
            return cls(**{**raw, "notes": tuple(raw["notes"]), "histogram": ValueHistogram(
                tuple(counted["edges"]), tuple(counted["counts"]), counted["nonfinite"])})
        except (KeyError, TypeError) as error:
            raise ValueError(f"not an analysis histogram presentation: {error!r}") from None


@dataclass(frozen=True)
class ValuesAgainst:
    """One value of the analyses against another (and a third): a point per
    analysed run (or seed group) and place along training where each of them
    has a value; a run's points on one path, in order along training."""

    #: What is on each axis: a single value, or one entry of a quantity with an axis (`norm/fc1`).
    x: str
    y: str
    z: str | None
    #: The value of each analysis on each axis, in that order (`mean`, `last`, ...).
    fields: tuple[str, ...]
    repeats: str
    along: str
    scatter: ValueScatter
    notes: tuple[str, ...]

    def as_json(self) -> dict[str, Any]:
        return dataclasses.asdict(self)

    @classmethod
    def from_json(cls, raw: dict[str, Any]) -> ValuesAgainst:
        try:
            scatter = {name: tuple(value) if isinstance(value, list) else value for name, value in raw["scatter"].items()}
            return cls(**{**raw, "fields": tuple(raw["fields"]), "notes": tuple(raw["notes"]), "scatter": ValueScatter(**scatter)})
        except (KeyError, TypeError) as error:
            raise ValueError(f"not a presentation of values against each other: {error!r}") from None


@dataclass(frozen=True)
class ChartMeasure:
    """What a chart measures (spec §12.3): one quantity of the analyses, as the value `field` of each analysis
    (None: the first its role has); `entry`: one entry of a quantity with entries (None: every entry, its
    axes then coordinates of the chart); `change`: how far it moved along training within each analysed run,
    from the checkpoint before (`previous`) or to the run's last (`final`), every entry together, as the L2
    `distance` or the `relative` one (that over the size of the value compared with)."""

    quantity: str
    field: str | None = None
    entry: str | None = None
    change: str | None = None
    distance: str = "l2"

    @property
    def name(self) -> str:
        """The measure said: `acc`, `norm/fc1`, `norm: change from the previous checkpoint (relative)`."""
        said = self.quantity if self.entry is None else f"{self.quantity}/{self.entry}"
        if self.change is not None:
            said += f": change from the {self.change} checkpoint" + (" (relative)" if self.distance == "relative" else "")
        return said


@dataclass(frozen=True)
class ChartCoordinate:
    """A coordinate of a chart's analyses (spec §12.2) and what the chart does with it (§12.4)."""

    name: str
    #: `place` (along training), `setting` (the training's, or the analysis's own) or `entries` (an axis of a
    #: measure's entries).
    of: str
    #: Whether its values are in an order that means something (numbers), or only told apart.
    ordered: bool
    #: Every value it has among the chart's analyses, in order.
    values: tuple
    #: `kept` (on an axis), `series` (tells marks apart), `point` (a path's points, on no axis), `held` (at
    #: one value), `averaged` (pushed forward away, each analysis counting once) or `pooled` (counted
    #: together, in a histogram).
    treatment: str
    #: The value it is held at, when held.
    held: Any = None


@dataclass(frozen=True)
class ChartStatistic:
    """One measure at one point of a chart: over the analyses there, each counting once."""

    analyses: int
    mean: float | None
    #: Their sample standard deviation; None with fewer than two.
    deviation: float | None
    low: float | None
    high: float | None


@dataclass(frozen=True)
class ChartPoint:
    """A point of a series: its value of each kept coordinate (in `AnalysisChart.keep`'s order), its place
    along training when the place is a point of the series (a path's order; else None), and each measure
    there (in `AnalysisChart.measures`' order)."""

    at: tuple
    place: float | None
    measures: tuple[ChartStatistic, ...]


@dataclass(frozen=True)
class ChartSeries:
    """The analyses that share every series coordinate's value (`settings`): their points in order, or in a
    histogram the counts of their values."""

    name: str
    settings: Mapping[str, Any]
    points: tuple[ChartPoint, ...]
    histogram: ValueHistogram | None = None


@dataclass(frozen=True)
class AnalysisChart:
    """A chart of the analyses' values (spec §12): its measures joined on what they share, pushed forward
    onto (series, the coordinates kept), every other coordinate held, averaged or a series as asked. How it
    is drawn (which slot holds what) is not part of it."""

    measures: tuple[ChartMeasure, ...]
    #: The coordinates on its axes, in the order asked.
    keep: tuple[str, ...]
    #: Every coordinate of its analyses, with its treatment.
    coordinates: tuple[ChartCoordinate, ...]
    series: tuple[ChartSeries, ...]
    #: Each measure's least and greatest value shown (None: none), in `measures`' order.
    ranges: tuple[tuple[float, float] | None, ...]
    #: The bins of a histogram (None: points).
    bins: int | None
    along: str
    repeats: str
    notes: tuple[str, ...]

    def as_json(self) -> dict[str, Any]:
        return dataclasses.asdict(self)

    @classmethod
    def from_json(cls, raw: dict[str, Any]) -> AnalysisChart:
        try:
            return cls(
                measures=tuple(ChartMeasure(**each) for each in raw["measures"]), keep=tuple(raw["keep"]),
                coordinates=tuple(ChartCoordinate(**{**each, "values": tuple(each["values"])}) for each in raw["coordinates"]),
                series=tuple(ChartSeries(
                    each["name"], dict(each["settings"]),
                    tuple(ChartPoint(tuple(point["at"]), point["place"],
                                     tuple(ChartStatistic(**measure) for measure in point["measures"]))
                          for point in each["points"]),
                    None if each["histogram"] is None else ValueHistogram(
                        tuple(each["histogram"]["edges"]), tuple(each["histogram"]["counts"]), each["histogram"]["nonfinite"]))
                    for each in raw["series"]),
                ranges=tuple(None if span is None else (span[0], span[1]) for span in raw["ranges"]),
                bins=raw["bins"], along=raw["along"], repeats=raw["repeats"], notes=tuple(raw["notes"]))
        except (KeyError, TypeError) as error:
            raise ValueError(f"not an analysis chart: {error!r}") from None


@dataclass(frozen=True)
class ChartField:
    """A coordinate or a measure a chart of the analyses can place in a slot (spec §12.2-12.3)."""

    name: str
    #: `coordinate` or `measure`.
    kind: str
    #: A coordinate: `place`, `setting` or `entries` (an axis of some measures' entries). A measure: `value`
    #: (one value per analysis) or `entries` (a value per entry: kept, each entry a coordinate, unless one
    #: entry is named or its change is measured).
    of: str
    #: A coordinate's values are numbers in an order that means something.
    ordered: bool = False
    #: A coordinate's values, or a measure's entries (by their flattened labels), in order.
    values: tuple = ()
    #: The entry axes: of a measure that keeps its entries, or (one) of an entry coordinate.
    axes: tuple[str, ...] = ()
    #: The values an analysis's measure may be (`mean`, `min`, `max`, `last`), the first given unasked.
    fields: tuple[str, ...] = ()


@dataclass(frozen=True)
class ChartFields:
    """Every coordinate and measure on offer for charts of the analyses (`chart_fields`)."""

    fields: tuple[ChartField, ...]

    def as_json(self) -> dict[str, Any]:
        return dataclasses.asdict(self)

    @classmethod
    def from_json(cls, raw: dict[str, Any]) -> ChartFields:
        try:
            return cls(tuple(ChartField(**{**each, "values": tuple(each["values"]), "axes": tuple(each["axes"]),
                                           "fields": tuple(each["fields"])}) for each in raw["fields"]))
        except (KeyError, TypeError) as error:
            raise ValueError(f"not chart fields: {error!r}") from None


@dataclass(frozen=True)
class ChartPick:
    """What is placed in a slot of a chart: a coordinate by its name, or a measure."""

    coordinate: str | None = None
    measure: ChartMeasure | None = None


@dataclass(frozen=True)
class ChartOffer:
    """Whether a field placed in a slot (in place of what is there) can still make a chart, and if not why.
    A measure with entries is offered twice: keeping its entries, and as one value (an entry, or its change)."""

    field: str
    one_value: bool
    slot: str
    fits: bool
    #: Why it does not fit, with the rule (spec §12.5); None when it fits.
    reason: str | None


@dataclass(frozen=True)
class ChartCheck:
    """What the picks placed in slots make (`check_chart`): a chart or not yet, its form, what to ask
    `analysis_chart` for, and for every field and slot whether it fits."""

    complete: bool
    #: `spread`, `against`, `lines`, `categories`, `path`, `grid` or `surface`; None while incomplete.
    form: str | None
    #: The measures (in slot order) and the coordinates kept on axes, for `analysis_chart`.
    measures: tuple[ChartMeasure, ...]
    keep: tuple[str, ...]
    #: Why what is placed makes no chart, or what it still needs; None when complete.
    reason: str | None
    offers: tuple[ChartOffer, ...]

    def as_json(self) -> dict[str, Any]:
        return dataclasses.asdict(self)


#: What a recorded tensor or table can be drawn as, in the order offered.
VIEWS = ("line", "heatmap", "image", "histogram", "scatter", "table")


@dataclass(frozen=True)
class ValueLine:
    """Values against an x: `y[i]` at `x[i]` (None: not finite there)."""

    name: str
    x: tuple[float, ...]
    y: tuple[float | None, ...]


@dataclass(frozen=True)
class ValueCells:
    """A grid of values, row by row (None: not finite), and the range its
    colours span."""

    rows: int
    columns: int
    values: tuple[float | None, ...]
    low: float
    high: float
    #: The names of the axes down the rows and across the columns: those the recorder declared
    #: (`QuantityDeclaration.axes`), else `row` and `column`.
    row_axis: str = "row"
    column_axis: str = "column"
    #: The label of each row and each column where the recorder declared them (None: their index; also
    #: when the grid is pooled, as a cell is then a block of them).
    row_labels: tuple[str, ...] | None = None
    column_labels: tuple[str, ...] | None = None


@dataclass(frozen=True)
class ValueScatter:
    """Points, each at `x[i]`, `y[i]` (and `z[i]` in 3-D; None: not finite there), and what colours them:
    a label per point (classes), or a number per point (a scale), or nothing."""

    #: What each coordinate is: a table's columns, or a tensor's last axis's labels (else x, y, z).
    x_axis: str
    y_axis: str
    z_axis: str | None
    x: tuple[float | None, ...]
    y: tuple[float | None, ...]
    #: None: the points are 2-D.
    z: tuple[float | None, ...] | None
    #: What the colours say: a table's column, or a quantity recorded at the same iteration (None: no colour).
    colour_by: str | None = None
    #: Each point's label, when its colour names a class; `label_order`: the labels, as they first appear.
    labels: tuple[str, ...] | None = None
    label_order: tuple[str, ...] = ()
    #: Each point's number, when its colour is a scale (None: not finite).
    shades: tuple[float | None, ...] | None = None
    #: How many points were recorded (more than are shown, when thinned).
    recorded: int = 0
    #: Each point's path, where points are on paths (an analysed run's places along training, in order):
    #: what is joined is a path's points, whatever their colour. None: no paths.
    paths: tuple[str, ...] | None = None


@dataclass(frozen=True)
class ValueHistogram:
    """Counts in equal bins: `counts[i]` values from `edges[i]` to
    `edges[i + 1]`; `nonfinite`: values left out (not finite, or outside)."""

    edges: tuple[float, ...]
    counts: tuple[int, ...]
    nonfinite: int


@dataclass(frozen=True)
class ValueImage:
    """Pixels: `rgba` is base64 of width × height × 4 bytes, row by row;
    `low` and `high` are the values drawn as 0 and 255."""

    width: int
    height: int
    rgba: str
    low: float
    high: float


@dataclass(frozen=True)
class ValueTable:
    """Rows of cells under column names; `total_rows`: how many there are."""

    columns: tuple[str, ...]
    rows: tuple[tuple[Any, ...], ...]
    total_rows: int


@dataclass(frozen=True)
class RecordedValue:
    """A tensor or table a session recorded at an iteration, as `view`
    draws it: exactly the part of `lines`, `cells`, `histogram`, `image`,
    `table`, `scatter` that view needs is given."""

    quantity: str
    #: "tensor" or "table".
    kind: str
    iteration: int
    #: Every iteration the session recorded it at.
    iterations: tuple[int, ...]
    #: A tensor's shape and element type; a table's (rows, columns) and column names.
    shape: tuple[int, ...]
    dtype: str | None
    columns: tuple[str, ...] | None
    view: str
    #: What it can be drawn as.
    views: tuple[str, ...]
    #: The index of each leading axis the view does not draw.
    at: tuple[int, ...]
    lines: tuple[ValueLine, ...] = ()
    cells: ValueCells | None = None
    histogram: ValueHistogram | None = None
    image: ValueImage | None = None
    table: ValueTable | None = None
    scatter: ValueScatter | None = None
    notes: tuple[str, ...] = ()

    def as_json(self) -> dict[str, Any]:
        return dataclasses.asdict(self)

    @classmethod
    def from_json(cls, raw: dict[str, Any]) -> RecordedValue:
        try:
            made = lambda kind, part: None if part is None else kind(**{                      # noqa: E731
                name: tuple(tuple(row) if isinstance(row, list) else row for row in value) if isinstance(value, list)
                else value for name, value in part.items()})
            return cls(**{**raw, "iterations": tuple(raw["iterations"]), "shape": tuple(raw["shape"]),
                          "columns": None if raw["columns"] is None else tuple(raw["columns"]),
                          "views": tuple(raw["views"]), "at": tuple(raw["at"]), "notes": tuple(raw["notes"]),
                          "lines": tuple(made(ValueLine, line) for line in raw["lines"]),
                          "cells": made(ValueCells, raw["cells"]), "histogram": made(ValueHistogram, raw["histogram"]),
                          "image": made(ValueImage, raw["image"]), "table": made(ValueTable, raw["table"]),
                          "scatter": made(ValueScatter, raw.get("scatter"))})
        except (KeyError, TypeError) as error:
            raise ValueError(f"not a recorded value: {error!r}") from None


@dataclass(frozen=True)
class Difference:
    """How far two tensors of one shape are apart, element by element."""

    elements: int
    #: Elements that differ, and those whose difference is not finite.
    differing: int
    nonfinite: int
    #: The greatest and the mean |A − B| of the finite differences.
    greatest: float
    mean: float


@dataclass(frozen=True)
class ComparedTable:
    """Two tables row by row: rows matched by `key_column` (None: by row
    number), the columns both have side by side."""

    key_column: str | None
    #: (name, whether it is numbers in both: then its A − B is given).
    columns: tuple[tuple[str, bool], ...]
    #: (key, A's cells, B's cells, A − B per column), None where a side has no such row or no number.
    rows: tuple[tuple[str, tuple[Any, ...], tuple[Any, ...], tuple[float | None, ...]], ...]
    total_rows: int
    only_a: tuple[str, ...]
    only_b: tuple[str, ...]


@dataclass(frozen=True)
class ValuesCompared:
    """One quantity of two sessions at an iteration both recorded it."""

    quantity: str
    iteration: int
    #: The iterations both recorded it at.
    iterations: tuple[int, ...]
    #: Tensors: A and B drawn on one scale, and A − B (None when their shapes differ).
    a: RecordedValue | None
    b: RecordedValue | None
    difference: RecordedValue | None
    summary: Difference | None
    #: Tables.
    table: ComparedTable | None
    notes: tuple[str, ...]

    def as_json(self) -> dict[str, Any]:
        return dataclasses.asdict(self)

    @classmethod
    def from_json(cls, raw: dict[str, Any]) -> ValuesCompared:
        try:
            value = lambda part: None if part is None else RecordedValue.from_json(part)        # noqa: E731
            table = raw["table"]
            return cls(
                quantity=raw["quantity"], iteration=raw["iteration"], iterations=tuple(raw["iterations"]),
                a=value(raw["a"]), b=value(raw["b"]), difference=value(raw["difference"]),
                summary=None if raw["summary"] is None else Difference(**raw["summary"]),
                table=None if table is None else ComparedTable(
                    table["key_column"], tuple(tuple(column) for column in table["columns"]),
                    tuple((key, tuple(a), tuple(b), tuple(apart)) for key, a, b, apart in table["rows"]),
                    table["total_rows"], tuple(table["only_a"]), tuple(table["only_b"])),
                notes=tuple(raw["notes"]))
        except (KeyError, TypeError, ValueError) as error:
            raise ValueError(f"not compared values: {error!r}") from None


def _lines(raw) -> tuple[Line, ...]:
    return tuple(Line(**{**line, "buckets": tuple(LineBucket(**bucket) for bucket in line["buckets"]),
                         "removed": tuple(line["removed"])}) for line in raw)


def _bands(raw) -> tuple[Band, ...]:
    return tuple(Band(**{**band, "buckets": tuple(BandBucket(**bucket) for bucket in band["buckets"]),
                         "removed": tuple(band["removed"])}) for band in raw)


__all__ = ["Across", "AcrossLine", "AcrossPoint", "Band", "BandBucket", "Budget", "ComparedTable", "Difference",
           "RecordedValue", "VIEWS", "ValueCells", "ValueHistogram", "ValueImage", "ValueLine", "ValueTable",
           "ValuesCompared", "Curves", "CurvesUpdate", "DEFAULT_POINTS", "IterationRange", "Line",
           "LineBucket", "MissingLaunch", "NotFetched", "PresentationError", "RecordedSession", "Selection"]
