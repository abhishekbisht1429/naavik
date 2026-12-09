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
from dataclasses import dataclass
from typing import Any

from naavik.reporting.sessions import ReportError

#: The most points a line is drawn with unless asked otherwise.
DEFAULT_POINTS = 2000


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
                raise ReportError(f"an iteration range's {name} iteration is an integer of at least 1; got {bound!r}")
        if self.first is not None and self.last is not None and self.last < self.first:
            raise ReportError(f"an iteration range ends at or after its start; got {self.first} to {self.last}")


@dataclass(frozen=True)
class Budget:
    """How much a presentation may hold. `points`: the most points one line
    is drawn with; a bucket of several iterations draws up to four (its
    first, lowest, highest and last value)."""

    points: int = DEFAULT_POINTS

    def __post_init__(self) -> None:
        if isinstance(self.points, bool) or not isinstance(self.points, int) or self.points < 4:
            raise ReportError(f"a budget's points is an integer of at least 4; got {self.points!r}")


@dataclass(frozen=True)
class RecordedSession:
    """A session whose recorded values are presented."""

    session_id: str
    session_dir: str
    #: Its seed group (the sessions that differ only in their seed); None: in none.
    group: str | None = None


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


def _lines(raw) -> tuple[Line, ...]:
    return tuple(Line(**{**line, "buckets": tuple(LineBucket(**bucket) for bucket in line["buckets"]),
                         "removed": tuple(line["removed"])}) for line in raw)


def _bands(raw) -> tuple[Band, ...]:
    return tuple(Band(**{**band, "buckets": tuple(BandBucket(**bucket) for bucket in band["buckets"]),
                         "removed": tuple(band["removed"])}) for band in raw)


__all__ = ["Band", "BandBucket", "Budget", "Curves", "CurvesUpdate", "DEFAULT_POINTS", "IterationRange", "Line",
           "LineBucket", "RecordedSession"]
