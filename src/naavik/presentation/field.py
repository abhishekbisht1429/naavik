"""Fields: recorded values at coordinates, summarised.

A *field* is a finite set of entries. An entry sits at coordinates on named
axes (session, iteration, seed group, ...) and holds a *summary* of the
recorded values merged into it. Merging two summaries is associative and
commutative, so entries may be merged in any order and in any steps. A
summary keeps:

- moments: how many finite values, their sum and their sum of squares, both
  taken about a reference value the summary carries (so a large mean loses
  no precision). Two summaries are brought to one reference before they are
  added; adding the sums of different references would be wrong;
- how many values were not finite (NaN or infinite: left out of the rest);
- the lowest and the highest value, each with the earliest iteration it was
  reached at;
- the first and the last value by stamp: iteration, then attempt (a resume
  is a later attempt), then position in the session's event store.

The operators, each giving a field:

- `restrict` keeps the entries a mask selects;
- `push_forward` gives every entry new coordinates and merges the entries
  that land on the same ones. Dropping an axis, putting iterations into
  buckets and regrouping sessions by seed group are all this one operator;
- `merge` is the entries of two fields, merged where coordinates match;
- `lift` reads one statistic out of every entry and enters it again as a
  single value: how a statistic of one level (a session's mean in a bucket)
  becomes one sample of the next (a member of its seed group).

`restrict`, `push_forward` and `merge` commute with merging (pushing a
merged field forward is merging the two pushed forward); `lift` does not,
which is why an expression says where it lifts.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass

import numpy as np

#: The summaries of a field's entries, one row each.
SUMMARY = np.dtype([
    ("count", np.int64), ("reference", np.float64), ("total", np.float64), ("squares", np.float64),
    ("nonfinite", np.int64),
    ("low", np.float64), ("low_iteration", np.int64),
    ("high", np.float64), ("high_iteration", np.int64),
    ("first_iteration", np.int64), ("first_attempt", np.int64), ("first_position", np.int64),
    ("first_value", np.float64), ("first_wall_time", np.float64),
    ("last_iteration", np.int64), ("last_attempt", np.int64), ("last_position", np.int64),
    ("last_value", np.float64), ("last_wall_time", np.float64),
])

#: `low_iteration` / `high_iteration` of a summary without a finite value.
NO_ITERATION = int(np.iinfo(np.int64).max)


@dataclass(frozen=True)
class Field:
    """Entries at coordinates: `coordinates[axis][entry]` and `summaries[entry]`.
    No two entries share all their coordinates, and every entry summarises at
    least one value."""

    coordinates: Mapping[str, np.ndarray]
    summaries: np.ndarray

    def __post_init__(self) -> None:
        if self.summaries.dtype != SUMMARY:
            raise TypeError(f"a field's summaries have dtype SUMMARY; got {self.summaries.dtype}")
        for axis, column in self.coordinates.items():
            if len(column) != len(self.summaries):
                raise ValueError(f"axis {axis!r} has {len(column)} coordinates for {len(self.summaries)} entries")

    def __len__(self) -> int:
        return len(self.summaries)

    @property
    def axes(self) -> tuple[str, ...]:
        return tuple(self.coordinates)


def summaries_of_values(iteration, value, *, attempt=None, position=None, wall_time=None) -> np.ndarray:
    """One summary per recorded value: `value[entry]` recorded at
    `iteration[entry]` (attempt 1, position 0 and no wall time unless given)."""
    value = np.asarray(value, dtype=np.float64)
    iteration = np.asarray(iteration, dtype=np.int64)
    attempt = np.ones(len(value), np.int64) if attempt is None else np.asarray(attempt, dtype=np.int64)
    position = np.zeros(len(value), np.int64) if position is None else np.asarray(position, dtype=np.int64)
    wall_time = np.full(len(value), np.nan) if wall_time is None else np.asarray(wall_time, dtype=np.float64)
    finite = np.isfinite(value)
    summaries = np.zeros(len(value), SUMMARY)
    summaries["count"] = finite
    summaries["reference"] = np.where(finite, value, 0.0)      # about itself: total and squares are 0
    summaries["nonfinite"] = ~finite
    summaries["low"] = np.where(finite, value, np.inf)
    summaries["high"] = np.where(finite, value, -np.inf)
    summaries["low_iteration"] = summaries["high_iteration"] = np.where(finite, iteration, NO_ITERATION)
    for end in ("first", "last"):
        summaries[f"{end}_iteration"], summaries[f"{end}_attempt"] = iteration, attempt
        summaries[f"{end}_position"], summaries[f"{end}_value"] = position, value
        summaries[f"{end}_wall_time"] = wall_time
    return summaries


def field_of_values(coordinates: Mapping[str, object], iteration, value, *, attempt=None, position=None,
                    wall_time=None) -> Field:
    """The field of single recorded values at `coordinates`; values at the
    same coordinates are merged."""
    summaries = summaries_of_values(iteration, value, attempt=attempt, position=position, wall_time=wall_time)
    columns = {axis: np.asarray(column) for axis, column in coordinates.items()}
    return push_forward(Field(columns, summaries), columns)


def restrict(field: Field, keep) -> Field:
    """The entries `keep` (a mask, one flag per entry) selects."""
    keep = np.asarray(keep, dtype=bool)
    return Field({axis: column[keep] for axis, column in field.coordinates.items()}, field.summaries[keep])


def push_forward(field: Field, coordinates: Mapping[str, object]) -> Field:
    """`field` with each entry at `coordinates[axis][entry]` instead, the
    entries that land on the same coordinates merged. Entries come out in
    the order of their coordinates (the first axis counting most)."""
    columns = {axis: np.asarray(column) for axis, column in coordinates.items()}
    for axis, column in columns.items():
        if len(column) != len(field):
            raise ValueError(f"axis {axis!r} has {len(column)} coordinates for {len(field)} entries")
    group, representative = _groups(list(columns.values()), len(field))
    return Field({axis: column[representative] for axis, column in columns.items()},
                 _merged(field.summaries, group, len(representative)))


def merge(field: Field, other: Field) -> Field:
    """The entries of both fields, merged where their coordinates match."""
    if set(field.axes) != set(other.axes):
        raise ValueError(f"fields over different axes cannot be merged: {field.axes} and {other.axes}")
    columns = {axis: np.concatenate([field.coordinates[axis], other.coordinates[axis]]) for axis in field.axes}
    return push_forward(Field(columns, np.concatenate([field.summaries, other.summaries])), columns)


def lift(field: Field, statistic, *, defined=None) -> Field:
    """Each entry's `statistic` (one number per entry) entered again as a
    single value, stamped as the entry's last value was. Entries where
    `defined` is false are left out (a mean of no finite value)."""
    statistic = np.asarray(statistic, dtype=np.float64)
    keep = np.ones(len(field), bool) if defined is None else np.asarray(defined, dtype=bool)
    last = field.summaries[keep]
    summaries = summaries_of_values(last["last_iteration"], statistic[keep], attempt=last["last_attempt"],
                                    position=last["last_position"], wall_time=last["last_wall_time"])
    return Field({axis: column[keep] for axis, column in field.coordinates.items()}, summaries)


# -- readouts: partial, NaN where a summary does not define them ----------------------------


def mean(summaries: np.ndarray) -> np.ndarray:
    """The mean of each summary's finite values; NaN without one."""
    count = summaries["count"]
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(count > 0, summaries["reference"] + summaries["total"] / count, np.nan)


def sample_deviation(summaries: np.ndarray) -> np.ndarray:
    """The sample standard deviation (n − 1) of each summary's finite
    values; NaN with fewer than two."""
    count = summaries["count"].astype(np.float64)
    with np.errstate(invalid="ignore", divide="ignore"):
        spread = np.maximum(summaries["squares"] - summaries["total"] ** 2 / count, 0.0) / (count - 1)
        return np.where(count > 1, np.sqrt(spread), np.nan)


# -- merging ---------------------------------------------------------------------------------


def _groups(columns: list[np.ndarray], entries: int) -> tuple[np.ndarray, np.ndarray]:
    """Which group each entry falls in (entries with equal coordinates share
    one; groups numbered in coordinate order) and one entry of each group."""
    codes = np.zeros(entries, np.int64)
    for column in columns:
        _, inverse = np.unique(column, return_inverse=True)
        inverse = inverse.reshape(-1)
        _, codes = np.unique(codes * (int(inverse.max(initial=0)) + 1) + inverse, return_inverse=True)
        codes = codes.reshape(-1)
    _, representative = np.unique(codes, return_index=True)
    return codes, representative


def _value_order(value: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Keys ordering values as NaN < −inf < numbers < +inf (used only to
    break a tie between equal stamps)."""
    rank = np.where(np.isnan(value), 0, np.where(np.isneginf(value), 1, np.where(np.isposinf(value), 3, 2)))
    return rank, np.where(rank == 2, value, 0.0)


def _merged(summaries: np.ndarray, group: np.ndarray, groups: int) -> np.ndarray:
    """The merge of the summaries of each group."""
    merged = np.zeros(groups, SUMMARY)
    if groups == 0:
        return merged
    count = summaries["count"].astype(np.float64)

    # Moments, about the reference of the group's first entry that has a finite value.
    holds = np.flatnonzero(summaries["count"] > 0)
    first_holding = np.full(groups, len(summaries), np.int64)
    np.minimum.at(first_holding, group[holds], holds)
    reference = np.zeros(groups)
    found = first_holding < len(summaries)
    reference[found] = summaries["reference"][first_holding[found]]
    moved = summaries["reference"] - reference[group]
    merged["count"] = np.bincount(group, count, groups)
    merged["reference"] = reference
    merged["total"] = np.bincount(group, summaries["total"] + count * moved, groups)
    merged["squares"] = np.bincount(group, summaries["squares"] + 2 * moved * summaries["total"]
                                    + count * moved * moved, groups)
    merged["nonfinite"] = np.bincount(group, summaries["nonfinite"], groups)

    def chosen(keys: tuple, last: bool) -> np.ndarray:
        """The entry of each group that is first (or last) by `keys`."""
        order = np.lexsort(keys + (group,))
        edge = np.searchsorted(group[order], np.arange(groups), "right" if last else "left")
        return order[edge - 1 if last else edge]

    lowest = chosen((summaries["low_iteration"], summaries["low"]), last=False)
    merged["low"], merged["low_iteration"] = summaries["low"][lowest], summaries["low_iteration"][lowest]
    highest = chosen((summaries["high_iteration"], -summaries["high"]), last=False)
    merged["high"], merged["high_iteration"] = summaries["high"][highest], summaries["high_iteration"][highest]

    for end, last in (("first", False), ("last", True)):
        rank, number = _value_order(summaries[f"{end}_value"])
        tie = (number, rank) if last else (-number, -rank)        # equal stamps: the larger value
        pick = chosen(tie + (summaries[f"{end}_position"], summaries[f"{end}_attempt"],
                             summaries[f"{end}_iteration"]), last=last)
        for part in ("iteration", "attempt", "position", "value", "wall_time"):
            merged[f"{end}_{part}"] = summaries[f"{end}_{part}"][pick]
    return merged


__all__ = ["Field", "NO_ITERATION", "SUMMARY", "field_of_values", "lift", "mean", "merge", "push_forward",
           "restrict", "sample_deviation", "summaries_of_values"]
