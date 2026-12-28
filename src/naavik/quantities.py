"""What a session says of the quantities it records: how each is to be read.

A recorded quantity is numbers at iterations. What those numbers *are* is
not in them: whether the session's iterations are the steps of one process
or samples in no order; what a value's axes are called; which axis holds
the samples; what a value weighs; which quantities are one family; how the
records of an analysis's batches are combined into its result. Whoever
records says so where the quantity is recorded (`data_recorder`'s entries),
the declarations travel with the session's records in one
`session.quantities_declared` event, and whoever presents reads them there.
Nothing is inferred from a name, a shape or a number.

This module is neutral ground between recording and presenting, as
`naavik.data_files` is.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from naavik import events

#: What a session's iterations are to a quantity. `progress`: the ordered
#: steps of one process (training; an analysis fitting a probe), so its
#: first and last value, its best and the iteration it was reached at mean
#: something. `sample`: passes over data in an order that means nothing (an
#: analysis going through a test set), so only what does not depend on the
#: order does: a count, a mean, a spread, an extreme.
ROLES = ("progress", "sample")

#: How a quantity's records, one per batch of an analysis, are combined into
#: the analysis's result. `mean` (weighed by its `weight` when it has one),
#: `sum`, `min`, `max` and `last` give one value per entry of the quantity;
#: `concat` keeps every value (numbers: all of them; a tensor: joined along
#: its sample axis; a table: every row). A quantity with none is not
#: combined: it is its records, as recorded. Nothing chooses one for it.
COMBINES = ("mean", "sum", "min", "max", "last", "concat")
#: The strategies that give one value per entry (what a chart across
#: checkpoints places).
REDUCING_COMBINES = ("mean", "sum", "min", "max", "last")
#: What a choice says in place of a strategy: the quantity is not combined, whatever its session declared.
NOT_COMBINED = "none"


def _names(what: str, names: Any) -> tuple[str, ...]:
    if isinstance(names, str) or not isinstance(names, (list, tuple)) or not names:
        raise ValueError(f"{what} is a list of names; got {names!r}")
    for name in names:
        if not isinstance(name, str) or not name:
            raise ValueError(f"{what} holds non-empty names; got {name!r}")
    twice = sorted({name for name in names if list(names).count(name) > 1})
    if twice:
        raise ValueError(f"{what} names each once; {', '.join(twice)} is there twice")
    return tuple(names)


@dataclass(frozen=True)
class QuantityDeclaration:
    """How one recorded quantity is to be read. What is left None is not
    declared: the quantity is read by the defaults (its session type's role,
    a weight of 1, axes called `axis 0`, `axis 1`, ..., no samples within a
    value, no family, not combined)."""

    #: One of `ROLES`; None: `progress` in a training session, `sample` in an analysis.
    role: str | None = None
    #: The scalar quantity that holds each record's weight: how many samples
    #: the value stands for (a batch's size, for a batch's mean).
    weight: str | None = None
    #: The name of the key axis of a family: the quantity is recorded as one
    #: member per key (`<name>/<key>`: a dict's entries), read as one quantity
    #: with this axis.
    family: str | None = None
    #: The names of a tensor's axes, in order, one per dimension.
    axes: tuple[str, ...] | None = None
    #: The labels along an axis, by its name: one per index.
    labels: Mapping[str, tuple[str, ...]] = field(default_factory=dict)
    #: The axis (one of `axes`) that holds the samples a value was computed
    #: for: its length may differ from record to record.
    sample_axis: str | None = None
    #: One of `COMBINES`: how an analysis's records of it, one per batch, are
    #: combined into its result. None: not said here (see `combined_by`).
    combine: str | None = None

    def __post_init__(self) -> None:
        if self.role is not None and self.role not in ROLES:
            raise ValueError(f"role is one of {', '.join(ROLES)}; got {self.role!r}")
        if self.combine is not None and self.combine not in COMBINES:
            raise ValueError(f"combine is one of {', '.join(COMBINES)}; got {self.combine!r}")
        if self.weight is not None and self.combine not in (None, "mean"):
            raise ValueError(f"a weight is what a mean weighs each value by: with combine {self.combine!r} it has "
                             "no use; leave it out, or combine by mean")
        for what, name in (("weight", self.weight), ("family", self.family), ("sample_axis", self.sample_axis)):
            if name is not None and (not isinstance(name, str) or not name):
                raise ValueError(f"{what} is a non-empty name; got {name!r}")
        if self.family is not None and "/" in self.family:
            raise ValueError(f"family names an axis, not a path; got {self.family!r}")
        if self.axes is not None:
            object.__setattr__(self, "axes", _names("axes", self.axes))
            if self.family in self.axes:
                raise ValueError(f"the family's axis {self.family!r} is not one of the value's own axes: name them apart")
        if not isinstance(self.labels, Mapping):
            raise ValueError(f"labels maps an axis to its labels; got {self.labels!r}")
        labels = {axis: _names(f"labels.{axis}", of_axis) for axis, of_axis in self.labels.items()}
        object.__setattr__(self, "labels", labels)
        unknown = sorted(set(labels) - set(self.axes or ()))
        if unknown:
            raise ValueError(f"labels are of the value's axes ({', '.join(self.axes or ()) or 'none declared'}); "
                             f"got labels of {', '.join(unknown)}")
        if self.sample_axis is not None:
            if self.sample_axis not in (self.axes or ()):
                raise ValueError(f"sample_axis is one of the value's axes ({', '.join(self.axes or ()) or 'none declared'}); "
                                 f"got {self.sample_axis!r}")
            if self.sample_axis in labels:
                raise ValueError(f"the sample axis {self.sample_axis!r} has no labels: its length differs from "
                                 "record to record")
            if self.weight is not None:
                raise ValueError("a quantity has a sample axis or a weight, not both: with its samples in the "
                                 "value, each counts once")

    @property
    def declares(self) -> bool:
        """Whether anything is declared."""
        return self != QuantityDeclaration()

    @property
    def combined_by(self) -> str | None:
        """The strategy the declaration gives: its `combine`; without one,
        what its other words already say -- a `weight` is a mean's, and a
        quantity whose iterations are `progress` has its last value as its
        result. None: it says none, and the quantity is not combined."""
        if self.combine is not None:
            return self.combine
        if self.weight is not None:
            return "mean"
        return "last" if self.role == "progress" else None

    def as_json(self) -> dict[str, Any]:
        """What is declared, as plain data (what is not is left out)."""
        said: dict[str, Any] = {}
        for name in ("role", "weight", "family", "sample_axis", "combine"):
            if getattr(self, name) is not None:
                said[name] = getattr(self, name)
        if self.axes is not None:
            said["axes"] = list(self.axes)
        if self.labels:
            said["labels"] = {axis: list(of_axis) for axis, of_axis in self.labels.items()}
        return said

    @classmethod
    def from_json(cls, raw: Any) -> QuantityDeclaration:
        if not isinstance(raw, Mapping):
            raise ValueError(f"a quantity's declaration is a mapping; got {raw!r}")
        unknown = sorted(set(raw) - {"role", "weight", "family", "axes", "labels", "sample_axis", "combine"}, key=str)
        if unknown:
            raise ValueError(f"a quantity declares role, weight, family, axes, labels, sample_axis and combine; got {unknown}")
        return cls(role=raw.get("role"), weight=raw.get("weight"), family=raw.get("family"),
                   axes=None if raw.get("axes") is None else tuple(raw["axes"]),
                   labels=raw.get("labels") or {}, sample_axis=raw.get("sample_axis"), combine=raw.get("combine"))


@dataclass(frozen=True)
class CombineChoice:
    """How a quantity is combined over an analysis's batches, as chosen
    where its results are shown: it stands in place of what the session
    declared. `combine`: one of `COMBINES`, or `NOT_COMBINED`. `weight`: the
    scalar a `mean` weighs each value by (None: every value alike, whatever
    was declared). `sample_axis`: the axis of a tensor that holds its
    samples (None: the one declared, if any)."""

    combine: str
    weight: str | None = None
    sample_axis: str | None = None

    def __post_init__(self) -> None:
        allowed = (*COMBINES, NOT_COMBINED)
        if self.combine not in allowed:
            raise ValueError(f"combine is one of {', '.join(allowed)}; got {self.combine!r}")
        for what, name in (("weight", self.weight), ("sample_axis", self.sample_axis)):
            if name is not None and (not isinstance(name, str) or not name):
                raise ValueError(f"{what} is a non-empty name; got {name!r}")
        if self.weight is not None and self.combine != "mean":
            raise ValueError(f"a weight is what a mean weighs each value by: with combine {self.combine!r} it has no use")
        if self.weight is not None and self.sample_axis is not None:
            raise ValueError("a quantity has a sample axis or a weight, not both: with its samples in the value, "
                             "each counts once")

    @property
    def strategy(self) -> str | None:
        """The strategy chosen; None: not combined."""
        return None if self.combine == NOT_COMBINED else self.combine

    def as_json(self) -> dict[str, Any]:
        return {"combine": self.combine, "weight": self.weight, "sample_axis": self.sample_axis}


@events.event_type("session.quantities_declared")
@dataclass(frozen=True)
class SessionQuantitiesDeclared:
    """What a recorder declares of the quantities it records, said when the
    session starts (again when it resumes: the latest stands)."""

    #: Each declared quantity's declaration (`QuantityDeclaration.as_json`), by its name.
    quantities: Mapping[str, Mapping[str, Any]]

    def declarations(self) -> dict[str, QuantityDeclaration]:
        """The declarations, read: ValueError for one that is not one."""
        return {name: QuantityDeclaration.from_json(declared) for name, declared in self.quantities.items()}


__all__ = ["COMBINES", "CombineChoice", "NOT_COMBINED", "QuantityDeclaration", "REDUCING_COMBINES", "ROLES",
           "SessionQuantitiesDeclared"]
