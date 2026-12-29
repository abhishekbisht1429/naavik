"""The summary operators on numpy: summaries are rows of one structured
array, a field per part of `layout.PARTS`."""

from __future__ import annotations

import math

from collections.abc import Mapping, Sequence
from typing import Any

import numpy as np

from naavik.summaries.layout import NO_ITERATION, PARTS
from naavik.summaries.operators import SummaryOperators

#: The rows `NumpyOperators` gives: a field per part.
SUMMARY = np.dtype([(name, np.int64 if kind == "int" else np.float64) for name, kind in PARTS])

_STAMP_PARTS = ("iteration", "attempt", "position", "value", "wall_time")


def _stamped(iteration, value, attempt, position, wall_time, weight):
    """The columns of recorded values, each as its array (the defaults filled in)."""
    value = np.asarray(value, dtype=np.float64)
    iteration = np.asarray(iteration, dtype=np.int64)
    attempt = np.ones(len(value), np.int64) if attempt is None else np.asarray(attempt, dtype=np.int64)
    position = np.zeros(len(value), np.int64) if position is None else np.asarray(position, dtype=np.int64)
    wall_time = np.full(len(value), np.nan) if wall_time is None else np.asarray(wall_time, dtype=np.float64)
    finite = np.isfinite(value)
    if weight is None:
        counted, weight = finite, finite.astype(np.float64)
    else:
        weight = np.asarray(weight, dtype=np.float64)
        with np.errstate(invalid="ignore"):
            counted = finite & np.isfinite(weight) & (weight > 0)
        weight = np.where(counted, weight, 0.0)
    return {"iteration": iteration, "attempt": attempt, "position": position, "value": value,
            "wall_time": wall_time}, finite, counted, weight


def _value_order(value: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Keys ordering values as NaN < −inf < numbers < +inf (used only to
    break a tie between equal stamps)."""
    rank = np.where(np.isnan(value), 0, np.where(np.isneginf(value), 1, np.where(np.isposinf(value), 3, 2)))
    return rank, np.where(rank == 2, value, 0.0)


class NumpyOperators(SummaryOperators):
    name = "numpy"

    def of_values(self, iteration, value, *, attempt=None, position=None, wall_time=None, weight=None) -> np.ndarray:
        columns, finite, counted, weight = _stamped(iteration, value, attempt, position, wall_time, weight)
        value, iteration = columns["value"], columns["iteration"]
        summaries = np.zeros(len(value), SUMMARY)
        summaries["count"], summaries["weight"] = counted, weight
        summaries["reference"] = np.where(counted, value, 0.0)     # about itself: total and squares are 0
        summaries["nonfinite"] = ~finite
        summaries["missing_weight"] = finite & ~counted
        summaries["low"] = np.where(finite, value, np.inf)
        summaries["high"] = np.where(finite, value, -np.inf)
        summaries["low_iteration"] = summaries["high_iteration"] = np.where(finite, iteration, NO_ITERATION)
        for end in ("first", "last"):
            for part in _STAMP_PARTS:
                summaries[f"{end}_{part}"] = columns[part]
        return summaries

    def of_runs(self, iteration, value, starts, *, attempt=None, position=None, wall_time=None, weight=None,
                reference=0.0) -> np.ndarray:
        columns, finite, counted, weight = _stamped(iteration, value, attempt, position, wall_time, weight)
        value, iteration = columns["value"], columns["iteration"]
        cut = np.asarray(starts, dtype=np.int64)
        summaries = np.zeros(len(cut), SUMMARY)
        if len(cut) == 0:
            return summaries
        end = np.r_[cut[1:], len(value)] - 1
        run = np.repeat(np.arange(len(cut)), np.diff(np.r_[cut, len(value)]))
        reference = np.broadcast_to(np.asarray(reference, np.float64), (len(cut),))
        about = np.where(counted, value - reference[run], 0.0)
        summaries["count"] = np.add.reduceat(counted.astype(np.int64), cut)
        summaries["weight"] = np.add.reduceat(weight, cut)
        summaries["reference"] = reference
        summaries["total"] = np.add.reduceat(weight * about, cut)
        summaries["squares"] = np.add.reduceat(weight * about * about, cut)
        summaries["nonfinite"] = np.add.reduceat((~finite).astype(np.int64), cut)
        summaries["missing_weight"] = np.add.reduceat((finite & ~counted).astype(np.int64), cut)
        low = np.minimum.reduceat(np.where(finite, value, np.inf), cut)
        high = np.maximum.reduceat(np.where(finite, value, -np.inf), cut)
        summaries["low"], summaries["high"] = low, high
        summaries["low_iteration"] = np.minimum.reduceat(
            np.where(finite & (value == low[run]), iteration, NO_ITERATION), cut)
        summaries["high_iteration"] = np.minimum.reduceat(
            np.where(finite & (value == high[run]), iteration, NO_ITERATION), cut)
        for part in _STAMP_PARTS:
            summaries[f"first_{part}"], summaries[f"last_{part}"] = columns[part][cut], columns[part][end]
        return summaries

    def reference_for(self, values) -> float | None:
        values = np.asarray(values, np.float64)
        finite = values[np.isfinite(values)]
        return float(finite[0]) if len(finite) else None

    def of_parts(self, parts: Mapping[str, Any]) -> np.ndarray:
        missing = [name for name, _ in PARTS if name not in parts]
        if missing:
            raise ValueError(f"a summary has every part of its layout; missing: {', '.join(missing)}")
        columns = {name: np.asarray(parts[name]) for name, _ in PARTS}
        sizes = {len(column) for column in columns.values()}
        if len(sizes) > 1:
            raise ValueError(f"a summary's parts are of one length; got {sorted(sizes)}")
        summaries = np.zeros(sizes.pop() if sizes else 0, SUMMARY)
        for name, column in columns.items():
            summaries[name] = column
        return summaries

    def check(self, summaries: Any) -> None:
        if not isinstance(summaries, np.ndarray) or summaries.dtype != SUMMARY:
            raise TypeError(f"summaries have dtype SUMMARY; got {getattr(summaries, 'dtype', type(summaries).__name__)}")

    def size(self, summaries: np.ndarray) -> int:
        return len(summaries)

    def taken(self, summaries: np.ndarray, entries) -> np.ndarray:
        return summaries[np.asarray(entries)]

    def joined(self, several: Sequence[np.ndarray]) -> np.ndarray:
        return np.concatenate(list(several)) if len(several) else np.zeros(0, SUMMARY)

    def merged(self, summaries: np.ndarray, group, groups: int) -> np.ndarray:
        group = np.asarray(group, dtype=np.int64)
        merged = np.zeros(groups, SUMMARY)
        merged["low"], merged["high"] = np.inf, -np.inf
        merged["low_iteration"] = merged["high_iteration"] = NO_ITERATION
        merged["first_wall_time"] = merged["last_wall_time"] = merged["first_value"] = merged["last_value"] = np.nan
        # A summary of nothing (what a group no entry names gets) merges as nothing: it has no first or last.
        of_something = (summaries["count"] + summaries["nonfinite"] + summaries["missing_weight"]) > 0
        if not of_something.all():
            summaries, group = summaries[of_something], group[of_something]
        if len(summaries) == 0:
            return merged
        weight = summaries["weight"]

        # Moments, about the reference of the group's first entry that counts a value.
        holds = np.flatnonzero(summaries["count"] > 0)
        first_holding = np.full(groups, len(summaries), np.int64)
        np.minimum.at(first_holding, group[holds], holds)
        reference = np.zeros(groups)
        found = first_holding < len(summaries)
        reference[found] = summaries["reference"][first_holding[found]]
        moved = summaries["reference"] - reference[group]
        merged["count"] = np.bincount(group, summaries["count"].astype(np.float64), groups)
        merged["weight"] = np.bincount(group, weight, groups)
        merged["reference"] = reference
        merged["total"] = np.bincount(group, summaries["total"] + weight * moved, groups)
        merged["squares"] = np.bincount(group, summaries["squares"] + 2 * moved * summaries["total"]
                                        + weight * moved * moved, groups)
        merged["nonfinite"] = np.bincount(group, summaries["nonfinite"], groups)
        merged["missing_weight"] = np.bincount(group, summaries["missing_weight"], groups)
        named = np.zeros(groups, bool)
        named[group] = True

        def chosen(keys: tuple, last: bool) -> np.ndarray:
            """The entry of each named group that is first (or last) by `keys`."""
            order = np.lexsort(keys + (group,))
            edge = np.searchsorted(group[order], np.flatnonzero(named), "right" if last else "left")
            return order[edge - 1 if last else edge]

        lowest = chosen((summaries["low_iteration"], summaries["low"]), last=False)
        merged["low"][named], merged["low_iteration"][named] = summaries["low"][lowest], summaries["low_iteration"][lowest]
        highest = chosen((summaries["high_iteration"], -summaries["high"]), last=False)
        merged["high"][named] = summaries["high"][highest]
        merged["high_iteration"][named] = summaries["high_iteration"][highest]
        for end, last in (("first", False), ("last", True)):
            rank, number = _value_order(summaries[f"{end}_value"])
            tie = (number, rank) if last else (-number, -rank)        # equal stamps: the larger value
            pick = chosen(tie + (summaries[f"{end}_position"], summaries[f"{end}_attempt"],
                                 summaries[f"{end}_iteration"]), last=last)
            for part in _STAMP_PARTS:
                merged[f"{end}_{part}"][named] = summaries[f"{end}_{part}"][pick]
        return merged

    def about(self, summaries: np.ndarray, reference) -> np.ndarray:
        moved = np.where(summaries["count"] > 0, summaries["reference"] - reference, 0.0)
        rebased = summaries.copy()
        rebased["squares"] = summaries["squares"] + 2 * moved * summaries["total"] + summaries["weight"] * moved * moved
        rebased["total"] = summaries["total"] + summaries["weight"] * moved
        rebased["reference"] = reference
        return rebased

    def parts(self, summaries: np.ndarray) -> Mapping[str, np.ndarray]:
        return {name: summaries[name] for name, _ in PARTS}

    def mean(self, summaries: np.ndarray) -> np.ndarray:
        weight = summaries["weight"]
        with np.errstate(invalid="ignore", divide="ignore"):
            return np.where(weight > 0, summaries["reference"] + summaries["total"] / weight, np.nan)

    def total(self, summaries: np.ndarray) -> np.ndarray:
        weight = summaries["weight"]
        return np.where(weight > 0, summaries["reference"] * weight + summaries["total"], np.nan)

    def sample_deviation(self, summaries: np.ndarray) -> np.ndarray:
        count, weight = summaries["count"].astype(np.float64), summaries["weight"]
        with np.errstate(invalid="ignore", divide="ignore"):
            # Every weight 1: n − 1, exactly as an unweighted sample's. Otherwise the weighted spread
            # between the values, scaled by the same n / (n − 1).
            freedom = np.where(weight == count, count - 1, weight * (count - 1) / count)
            spread = np.maximum(summaries["squares"] - summaries["total"] ** 2 / weight, 0.0) / freedom
            return np.where(count > 1, np.sqrt(spread), np.nan)


    def finite_range(self, values) -> tuple[float, float] | None:
        values = np.asarray(values, np.float64)
        finite = values[np.isfinite(values)]
        return (float(finite.min()), float(finite.max())) if finite.size else None

    def block_means(self, grid, block: int) -> np.ndarray:
        grid = np.asarray(grid, np.float64)
        rows, columns = grid.shape
        finite = np.isfinite(grid)

        def pooled(values: np.ndarray) -> np.ndarray:
            return np.add.reduceat(np.add.reduceat(values, np.arange(0, rows, block), axis=0),
                                   np.arange(0, columns, block), axis=1)

        with np.errstate(invalid="ignore", divide="ignore"):
            return pooled(np.where(finite, grid, 0.0)) / pooled(finite.astype(np.float64))

    def histogram(self, values, bins: int, low: float, high: float) -> tuple[np.ndarray, np.ndarray, int]:
        values = np.asarray(values, np.float64).ravel()
        with np.errstate(invalid="ignore"):
            inside = values[np.isfinite(values) & (values >= low) & (values <= high)]
        outside = int(values.size - inside.size)
        if high == low:
            return np.array([low - 0.5, high + 0.5]), np.array([inside.size], np.int64), outside
        counts, edges = np.histogram(inside, bins=bins, range=(low, high))
        return edges, counts, outside

    def pixel_levels(self, values, low: float, high: float) -> np.ndarray:
        values = np.asarray(values, np.float64)
        with np.errstate(invalid="ignore"):
            level = np.where(np.isfinite(values), (values - low) / ((high - low) or 1.0) * 255.0, 0.0)
        return np.clip(np.rint(level), 0, 255).astype(np.uint8)

    def difference(self, a, b) -> np.ndarray:
        with np.errstate(invalid="ignore"):
            return np.asarray(a, np.float64) - np.asarray(b, np.float64)

    def distance(self, a, b) -> float:
        apart = self.difference(a, b)
        finite = apart[np.isfinite(apart)]
        return float(np.sqrt(np.sum(finite * finite))) if finite.size else float("nan")

    def distances(self, a, b) -> np.ndarray:
        apart = self.difference(a, b)
        apart = apart.reshape(apart.shape[0], math.prod(apart.shape[1:]))
        finite = np.isfinite(apart)
        squares = np.where(finite, apart, 0.0) ** 2
        with np.errstate(invalid="ignore"):
            return np.where(finite.any(axis=1), np.sqrt(squares.sum(axis=1)), np.nan)

    def relative_distances(self, a, b) -> np.ndarray:
        b = np.asarray(b, np.float64)
        apart = self.difference(a, b)
        apart, b = (each.reshape(each.shape[0], math.prod(each.shape[1:])) for each in (apart, b))
        finite = np.isfinite(apart)
        distance = np.sqrt((np.where(finite, apart, 0.0) ** 2).sum(axis=1))
        size = np.sqrt((np.where(finite, b, 0.0) ** 2).sum(axis=1))
        with np.errstate(divide="ignore", invalid="ignore"):
            return np.where(finite.any(axis=1) & (size > 0), distance / size, np.nan)

    def difference_size(self, apart) -> Mapping[str, float]:
        apart = np.asarray(apart, np.float64)
        finite = np.abs(apart[np.isfinite(apart)])
        return {"elements": int(apart.size), "differing": int(np.count_nonzero(finite)),
                "nonfinite": int(apart.size - finite.size), "greatest": float(finite.max(initial=0.0)),
                "mean": float(finite.mean()) if finite.size else 0.0}


__all__ = ["NumpyOperators", "SUMMARY"]
