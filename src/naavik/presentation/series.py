"""One session's recorded values of one scalar quantity, by iteration, and
their summaries per bucket of iterations.

A series holds one value per iteration: the one recorded last (a resumed run
records the iterations after its checkpoint again, and its values replace the
earlier ones). Iterations are put into buckets of a width; the bucket of
iteration i is named by its first iteration, `bucket_start(i, width)`, so a
bucket means the same iterations whatever range is asked for.

The summaries of a width are kept (a level). When the series changes, a
level is brought up to date from the earliest changed iteration on, not
rebuilt. A range that cuts a bucket takes the buckets wholly inside it from
the level and summarises the cut ones from their values inside the range:
whole buckets would show values from outside it.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np

from naavik.presentation.computing import operators

_COLUMNS = (("iteration", np.int64), ("attempt", np.int64), ("position", np.int64),
            ("value", np.float64), ("wall_time", np.float64))


def bucket_start(iteration, width: int):
    """The first iteration of the bucket of `width` iterations that holds
    `iteration` (buckets are 1..width, width+1..2·width, ...)."""
    return (np.asarray(iteration) - 1) // width * width + 1


@dataclass
class _Level:
    """The summaries of every bucket of one width, by bucket start."""

    starts: np.ndarray
    #: One per bucket (the summary operators' own).
    summaries: Any
    #: The earliest iteration recorded since the level was made (None: none).
    stale_from: int | None = None


class Series:
    """The values of one quantity of one session, one per iteration."""

    def __init__(self) -> None:
        self._size = 0
        self._columns = {name: np.empty(0, dtype) for name, dtype in _COLUMNS}
        #: What the moments of this series are taken about: its first finite value.
        self._reference: float | None = None
        self._levels: dict[int, _Level] = {}

    def __len__(self) -> int:
        return self._size

    def _column(self, name: str) -> np.ndarray:
        return self._columns[name][:self._size]

    @property
    def iterations(self) -> np.ndarray:
        return self._column("iteration")

    @property
    def values(self) -> np.ndarray:
        return self._column("value")

    def record(self, iteration, attempt, position, value, wall_time) -> None:
        """Values (at least one) in the order they were recorded, one array
        per part. A value at an iteration that has one replaces it."""
        new = {"iteration": np.asarray(iteration, np.int64), "attempt": np.asarray(attempt, np.int64),
               "position": np.asarray(position, np.int64), "value": np.asarray(value, np.float64),
               "wall_time": np.asarray(wall_time, np.float64)}
        # Of several values at one iteration the last recorded stays.
        _, latest = np.unique(new["iteration"][::-1], return_index=True)
        new = {name: column[::-1][latest] for name, column in new.items()}          # now in iteration order
        if self._reference is None:
            self._reference = operators().reference_for(new["value"])
        at = np.searchsorted(self.iterations, new["iteration"])
        replaces = at < self._size
        replaces[replaces] = self.iterations[at[replaces]] == new["iteration"][replaces]
        for name in self._columns:
            self._column(name)[at[replaces]] = new[name][replaces]
        added = {name: column[~replaces] for name, column in new.items()}
        if len(added["iteration"]):
            in_order = self._size == 0 or added["iteration"][0] > self.iterations[-1]
            self._append(added)
            if not in_order:
                order = np.argsort(self.iterations, kind="stable")
                for name in self._columns:
                    self._column(name)[:] = self._column(name)[order]
        earliest = int(new["iteration"][0])
        for level in self._levels.values():
            level.stale_from = earliest if level.stale_from is None else min(level.stale_from, earliest)

    def _append(self, added: dict[str, np.ndarray]) -> None:
        size = self._size + len(added["iteration"])
        for name, dtype in _COLUMNS:
            if size > len(self._columns[name]):
                grown = np.empty(max(size, 2 * len(self._columns[name]), 64), dtype)
                grown[:self._size] = self._column(name)
                self._columns[name] = grown
            self._columns[name][self._size:size] = added[name]
        self._size = size

    def changed_after(self, position: int) -> np.ndarray:
        """The iterations whose value was recorded after `position` of the
        session's event store."""
        return self.iterations[self._column("position") > position]

    def count_between(self, first: int | None, last: int | None) -> int:
        """How many iterations from `first` to `last` (None: from the start,
        to the end) have a value."""
        low, high = self._slice(first, last)
        return high - low

    def extent(self, first: int | None, last: int | None) -> tuple[int, int] | None:
        """The first and the last iteration with a value from `first` to
        `last`; None when there is none."""
        low, high = self._slice(first, last)
        return None if low == high else (int(self.iterations[low]), int(self.iterations[high - 1]))

    def _slice(self, first: int | None, last: int | None) -> tuple[int, int]:
        low = 0 if first is None else int(np.searchsorted(self.iterations, first, "left"))
        high = self._size if last is None else int(np.searchsorted(self.iterations, last, "right"))
        return low, max(low, high)

    def pieces(self, width: int, first: int | None = None, last: int | None = None
               ) -> tuple[_Level | None, int, int, list[tuple[int, int]]]:
        """Where the buckets of `width` iterations from `first` to `last` come
        from, nothing summarised: the level of `width` (brought up to date) and
        the range of its buckets wholly inside (`inside_from`, `inside_to`), or
        None when no level serves; and the positions (of the iteration order)
        of the values to summarise: those in the buckets the range cuts, or
        every value in it."""
        low, high = self._slice(first, last)
        if width == 1 or low == high:
            return None, 0, 0, [(low, high)]
        level = self._level(width)
        # The buckets wholly inside the range come from the level. What the range holds before the
        # first of them and after the last (the buckets it cuts) is summarised from the values.
        inside_from = 0 if first is None else int(np.searchsorted(level.starts, first, "left"))
        inside_to = len(level.starts) if last is None else int(np.searchsorted(level.starts, last - width + 1, "right"))
        if inside_to <= inside_from:
            return None, 0, 0, [(low, high)]
        before = int(np.searchsorted(self.iterations, level.starts[inside_from], "left"))
        after = int(np.searchsorted(self.iterations, level.starts[inside_to - 1] + width, "left"))
        return level, inside_from, inside_to, [(low, max(low, before)), (min(after, high), high)]

    @property
    def reference(self) -> float:
        """What the moments of the series' values are taken about: its first finite value (0 without one)."""
        return 0.0 if self._reference is None else self._reference

    def columns(self, low: int, high: int) -> dict[str, np.ndarray]:
        """The values at positions `low` to `high` (of the iteration order) and their stamps, a column each."""
        return {name: self._column(name)[low:high] for name, _ in _COLUMNS}

    def buckets(self, width: int, first: int | None = None, last: int | None = None) -> tuple[np.ndarray, Any]:
        """The bucket starts and summaries of the values from iteration
        `first` to `last` (None: from the start, to the end), in buckets of
        `width` iterations; only buckets holding a value."""
        level, inside_from, inside_to, around = self.pieces(width, first, last)
        made = [self._summarised(low, high, width) for low, high in around]
        if level is None:
            return made[0]
        (head_starts, head), (tail_starts, tail) = made
        inside = operators().taken(level.summaries, np.arange(inside_from, inside_to))
        return (np.concatenate([head_starts, level.starts[inside_from:inside_to], tail_starts]),
                operators().joined([head, inside, tail]))

    def summary(self, last_points: int | None = None, weights: Series | None = None) -> Any:
        """One summary of all the series' values, or of its last
        `last_points` (the values of the latest iterations that have one);
        no summary when it has no value. With `weights`, each value weighs
        what that series holds at the same iteration, and one it holds
        nothing for there has a missing weight."""
        low = 0 if last_points is None else max(0, self._size - last_points)
        if self._size == low:
            return operators().joined([])
        return operators().of_runs(**self.stamped(weights, last_points), starts=np.array([0], np.int64),
                                   reference=0.0 if self._reference is None else self._reference)

    def stamped(self, weights: Series | None = None, last_points: int | None = None) -> dict[str, np.ndarray]:
        """Its values (or its last `last_points`) and their stamps, a column each, as the summary operators
        take them (`iteration`, `attempt`, `position`, `value`, `wall_time`), and `weight`: with `weights`,
        what that series holds at each value's iteration, NaN (a missing weight) where it holds nothing; 1
        each without. The columns of many series, joined, are one field's values (`field_of_values`)."""
        low = 0 if last_points is None else max(0, self._size - last_points)
        columns = {name: self._column(name)[low:] for name, _ in _COLUMNS}
        columns["weight"] = (np.ones(len(columns["iteration"]), np.float64) if weights is None
                             else _weights_at(weights, columns["iteration"]))
        return columns

    def _level(self, width: int) -> _Level:
        level = self._levels.get(width)
        if level is None:
            level = self._levels[width] = _Level(*self._summarised(0, self._size, width))
        elif level.stale_from is not None:
            start = bucket_start(level.stale_from, width)
            kept = int(np.searchsorted(level.starts, start, "left"))
            starts, summaries = self._summarised(int(np.searchsorted(self.iterations, start, "left")),
                                                 self._size, width)
            level.starts = np.concatenate([level.starts[:kept], starts])
            level.summaries = operators().joined([operators().taken(level.summaries, np.arange(kept)), summaries])
            level.stale_from = None
        return level

    def _summarised(self, low: int, high: int, width: int) -> tuple[np.ndarray, Any]:
        """The values at positions `low` to `high` (of the iteration order),
        summarised per bucket of `width`, their moments about the series'
        reference."""
        iteration = self.iterations[low:high]
        stamped = {"attempt": self._column("attempt")[low:high], "position": self._column("position")[low:high],
                   "wall_time": self._column("wall_time")[low:high]}
        value = self._column("value")[low:high]
        if width == 1 or len(iteration) == 0:
            single = operators().of_values(iteration, value, **stamped)
            return iteration.copy(), single if self._reference is None else operators().about(single, self._reference)
        start = bucket_start(iteration, width)
        cut = np.flatnonzero(np.r_[True, start[1:] != start[:-1]])       # where each bucket's values begin
        return start[cut], operators().of_runs(iteration, value, cut, **stamped,
                                               reference=0.0 if self._reference is None else self._reference)


def gathered(series: Sequence[Series], weights: Sequence[Series | None]) -> tuple[np.ndarray, dict[str, np.ndarray]]:
    """Every value of every one of `series`, laid end to end, as `stamped`
    gives each (`weights[n]`: what series n's values weigh, None for 1 each):
    (how many values each has, the columns). One join per column, however
    many series there are."""
    lengths = np.array([len(each) for each in series], np.int64)
    columns = {name: np.concatenate([np.empty(0, dtype)] + [each._column(name) for each in series])
               for name, dtype in _COLUMNS}
    weight = np.ones(len(columns["iteration"]), np.float64)
    # Consecutive series weighed by the same series (a session's family) are looked up together.
    start, low, by = 0, 0, None
    for length, of_series in zip(lengths.tolist(), weights):
        if of_series is not by:
            if by is not None:
                weight[low:start] = _weights_at(by, columns["iteration"][low:start])
            low, by = start, of_series
        start += length
    if by is not None:
        weight[low:start] = _weights_at(by, columns["iteration"][low:start])
    columns["weight"] = weight
    return lengths, columns


def _weights_at(weights: Series, iteration: np.ndarray) -> np.ndarray:
    """What `weights` holds at each of `iteration`; NaN (a missing weight) where it holds nothing."""
    at = np.searchsorted(weights.iterations, iteration)
    held = at < len(weights)
    held[held] = weights.iterations[at[held]] == iteration[held]
    weight = np.full(len(iteration), math.nan)
    weight[held] = weights.values[at[held]]
    return weight


__all__ = ["Series", "bucket_start", "gathered"]
