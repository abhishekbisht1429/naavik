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

A field says where its entries are; what a summary is and how summaries are
made, merged and read is the summary operators' (`naavik.summaries`), and
every function here asks them (`computing.operators`: the ones the
presentation computes with). So this module does no arithmetic on recorded
values, and holds for any implementation of the operators.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

import numpy as np

from naavik.presentation.computing import operators
from naavik.summaries import NO_ITERATION


@dataclass(frozen=True)
class Field:
    """Entries at coordinates: `coordinates[axis][entry]` and the summary of
    each entry (`summaries`: the operators' own, one per entry). No two
    entries share all their coordinates, and every entry summarises at least
    one value."""

    coordinates: Mapping[str, np.ndarray]
    summaries: Any

    def __post_init__(self) -> None:
        operators().check(self.summaries)
        entries = operators().size(self.summaries)
        for axis, column in self.coordinates.items():
            if len(column) != entries:
                raise ValueError(f"axis {axis!r} has {len(column)} coordinates for {entries} entries")

    def __len__(self) -> int:
        return operators().size(self.summaries)

    @property
    def axes(self) -> tuple[str, ...]:
        return tuple(self.coordinates)


def summaries_of_values(iteration, value, *, attempt=None, position=None, wall_time=None, weight=None):
    """One summary per recorded value: `value[entry]` recorded at
    `iteration[entry]` (attempt 1, position 0, no wall time and weight 1
    unless given)."""
    return operators().of_values(iteration, value, attempt=attempt, position=position, wall_time=wall_time,
                                 weight=weight)


def field_of_values(coordinates: Mapping[str, object], iteration, value, *, attempt=None, position=None,
                    wall_time=None, weight=None) -> Field:
    """The field of single recorded values at `coordinates`; values at the
    same coordinates are merged."""
    summaries = summaries_of_values(iteration, value, attempt=attempt, position=position, wall_time=wall_time,
                                    weight=weight)
    columns = {axis: np.asarray(column) for axis, column in coordinates.items()}
    return push_forward(Field(columns, summaries), columns)


def restrict(field: Field, keep) -> Field:
    """The entries `keep` (a mask, one flag per entry) selects."""
    keep = np.asarray(keep, dtype=bool)
    return Field({axis: column[keep] for axis, column in field.coordinates.items()},
                 operators().taken(field.summaries, keep))


def push_forward(field: Field, coordinates: Mapping[str, object]) -> Field:
    """`field` with each entry at `coordinates[axis][entry]` instead, the
    entries that land on the same coordinates merged. Entries come out in
    the order of their coordinates (the first axis counting most)."""
    columns = {axis: np.asarray(column) for axis, column in coordinates.items()}
    for axis, column in columns.items():
        if len(column) != len(field):
            raise ValueError(f"axis {axis!r} has {len(column)} coordinates for {len(field)} entries")
    group, representative = operators().groups_of(list(columns.values()), len(field))
    return Field({axis: column[representative] for axis, column in columns.items()},
                 operators().merged(field.summaries, group, len(representative)))


def merge(field: Field, other: Field) -> Field:
    """The entries of both fields, merged where their coordinates match."""
    if set(field.axes) != set(other.axes):
        raise ValueError(f"fields over different axes cannot be merged: {field.axes} and {other.axes}")
    columns = {axis: np.concatenate([field.coordinates[axis], other.coordinates[axis]]) for axis in field.axes}
    return push_forward(Field(columns, operators().joined([field.summaries, other.summaries])), columns)


def gather(field: Field, sources, coordinates: Mapping[str, object]) -> Field:
    """A pull-back: an entry at each of `coordinates[axis][n]` holding the
    summary of `field`'s entry `sources[n]`. Unlike a restriction it may use
    one entry at several coordinates, so it is for fields of single values
    (a later merge would count an entry once per use)."""
    sources = np.asarray(sources, dtype=np.int64)
    columns = {axis: np.asarray(column) for axis, column in coordinates.items()}
    return Field(columns, operators().taken(field.summaries, sources))


def lift(field: Field, statistic, *, defined=None) -> Field:
    """Each entry's `statistic` (one number per entry) entered again as a
    single value, stamped as the entry's last value was. Entries where
    `defined` is false are left out (a mean of no finite value)."""
    statistic = np.asarray(statistic, dtype=np.float64)
    keep = np.ones(len(field), bool) if defined is None else np.asarray(defined, dtype=bool)
    last = operators().parts(operators().taken(field.summaries, keep))
    summaries = summaries_of_values(last["last_iteration"], statistic[keep], attempt=last["last_attempt"],
                                    position=last["last_position"], wall_time=last["last_wall_time"])
    return Field({axis: column[keep] for axis, column in field.coordinates.items()}, summaries)


def joined(several):
    """The summaries of each of `several`, one after the other (none: no summaries)."""
    return operators().joined(list(several))


# -- readouts: partial, NaN where a summary does not define them ----------------------------


def parts(summaries) -> Mapping[str, np.ndarray]:
    """Every part of the summaries (`naavik.summaries.PARTS`) as an array."""
    return operators().parts(summaries)


def mean(summaries) -> np.ndarray:
    """The mean of each summary's counted values; NaN without one."""
    return operators().mean(summaries)


def total(summaries) -> np.ndarray:
    """The sum of each summary's counted values (each times its weight); NaN without one."""
    return operators().total(summaries)


def sample_deviation(summaries) -> np.ndarray:
    """The sample standard deviation (n − 1) of each summary's counted
    values; NaN with fewer than two."""
    return operators().sample_deviation(summaries)


__all__ = ["Field", "NO_ITERATION", "field_of_values", "gather", "joined", "lift", "mean", "merge", "parts",
           "push_forward",
           "restrict", "sample_deviation", "summaries_of_values", "total"]
