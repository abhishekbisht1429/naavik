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

from dataclasses import dataclass

import numpy as np

from naavik.presentation.field import NO_ITERATION, SUMMARY, summaries_of_values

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
    summaries: np.ndarray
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
            finite = new["value"][np.isfinite(new["value"])]
            self._reference = float(finite[0]) if len(finite) else None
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

    def buckets(self, width: int, first: int | None = None, last: int | None = None
                ) -> tuple[np.ndarray, np.ndarray]:
        """The bucket starts and summaries of the values from iteration
        `first` to `last` (None: from the start, to the end), in buckets of
        `width` iterations; only buckets holding a value."""
        low, high = self._slice(first, last)
        if width == 1 or low == high:
            return self._summarised(low, high, width)
        level = self._level(width)
        # The buckets wholly inside the range come from the level. What the range holds before the
        # first of them and after the last (the buckets it cuts) is summarised from the values.
        inside_from = 0 if first is None else int(np.searchsorted(level.starts, first, "left"))
        inside_to = len(level.starts) if last is None else int(np.searchsorted(level.starts, last - width + 1, "right"))
        if inside_to <= inside_from:
            return self._summarised(low, high, width)
        before = int(np.searchsorted(self.iterations, level.starts[inside_from], "left"))
        after = int(np.searchsorted(self.iterations, level.starts[inside_to - 1] + width, "left"))
        head_starts, head = self._summarised(low, max(low, before), width)
        tail_starts, tail = self._summarised(min(after, high), high, width)
        return (np.concatenate([head_starts, level.starts[inside_from:inside_to], tail_starts]),
                np.concatenate([head, level.summaries[inside_from:inside_to], tail]))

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
            level.summaries = np.concatenate([level.summaries[:kept], summaries])
            level.stale_from = None
        return level

    def _summarised(self, low: int, high: int, width: int) -> tuple[np.ndarray, np.ndarray]:
        """The values at positions `low` to `high` (of the iteration order),
        summarised per bucket of `width`."""
        iteration = self.iterations[low:high]
        value = self._column("value")[low:high]
        if width == 1 or len(iteration) == 0:
            return iteration.copy(), self._moved(summaries_of_values(
                iteration, value, attempt=self._column("attempt")[low:high],
                position=self._column("position")[low:high], wall_time=self._column("wall_time")[low:high]))
        start = bucket_start(iteration, width)
        cut = np.flatnonzero(np.r_[True, start[1:] != start[:-1]])
        end = np.r_[cut[1:], len(iteration)] - 1
        bucket = np.repeat(np.arange(len(cut)), np.diff(np.r_[cut, len(iteration)]))
        finite = np.isfinite(value)
        reference = 0.0 if self._reference is None else self._reference
        about = np.where(finite, value - reference, 0.0)
        summaries = np.zeros(len(cut), SUMMARY)
        summaries["count"] = np.add.reduceat(finite.astype(np.int64), cut)
        summaries["reference"] = reference
        summaries["total"] = np.add.reduceat(about, cut)
        summaries["squares"] = np.add.reduceat(about * about, cut)
        summaries["nonfinite"] = np.add.reduceat((~finite).astype(np.int64), cut)
        low_value = np.minimum.reduceat(np.where(finite, value, np.inf), cut)
        high_value = np.maximum.reduceat(np.where(finite, value, -np.inf), cut)
        summaries["low"], summaries["high"] = low_value, high_value
        summaries["low_iteration"] = np.minimum.reduceat(
            np.where(finite & (value == low_value[bucket]), iteration, NO_ITERATION), cut)
        summaries["high_iteration"] = np.minimum.reduceat(
            np.where(finite & (value == high_value[bucket]), iteration, NO_ITERATION), cut)
        for part in ("iteration", "attempt", "position", "value", "wall_time"):
            column = self._column(part)[low:high]
            summaries[f"first_{part}"], summaries[f"last_{part}"] = column[cut], column[end]
        return start[cut], summaries

    def _moved(self, summaries: np.ndarray) -> np.ndarray:
        """Single-value summaries with their moments about the series'
        reference, as its buckets have them."""
        if self._reference is not None:
            held = summaries["count"] > 0
            about = np.where(held, summaries["reference"] - self._reference, 0.0)
            summaries["total"], summaries["squares"] = about, about * about
            summaries["reference"] = self._reference
        return summaries


__all__ = ["Series", "bucket_start"]
