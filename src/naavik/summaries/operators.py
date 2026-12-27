"""The operators on summaries, as an interface.

Everything that computes with recorded values -- making their summaries,
merging summaries, reading a statistic out of them -- is one of these
operators, and nothing else in the package does arithmetic on recorded
values. So an implementation can be exchanged for another (`numpy`, `torch`)
without the code written against the interface changing, and one set of
laws (`tests/summaries`) holds every implementation to the same results.

What crosses the interface: recorded values, iterations and group numbers
come in as arrays (numpy's, the form records are read in); statistics come
out as arrays of numbers, NaN where a summary does not define one. The
summaries themselves are the implementation's own: whoever holds them asks
the operators that made them for anything of them (`parts` gives them as
plain arrays, by `layout.PARTS`, to store or to send).
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Mapping, Sequence
from typing import Any, ClassVar

import numpy as np


class SummaryOperators(ABC):
    """Makes, merges and reads summaries (`naavik.summaries.layout`). The
    summaries it gives are rows: `size` of them, one per value, run or group."""

    #: Its name, as `summary_operators` takes it.
    name: ClassVar[str]

    # -- making ------------------------------------------------------------------------------

    @abstractmethod
    def of_values(self, iteration, value, *, attempt=None, position=None, wall_time=None, weight=None) -> Any:
        """One summary per recorded value: `value[entry]` recorded at
        `iteration[entry]` (attempt 1, position 0 and no wall time unless
        given). `weight[entry]` is how much the value counts (None: 1 each);
        a weight that is not a positive finite number is a *missing* weight:
        the value is left out of the moments and counted as such."""

    @abstractmethod
    def of_runs(self, iteration, value, starts, *, attempt=None, position=None, wall_time=None, weight=None,
                reference=0.0) -> Any:
        """One summary per run of consecutive values: run r is the entries
        from `starts[r]` up to `starts[r + 1]` (the last: to the end), the
        entries being in stamp order. The same summaries as `of_values`
        merged run by run, with their moments about `reference` (a number,
        or one per run)."""

    @abstractmethod
    def reference_for(self, values) -> float | None:
        """A value to take the moments of `values` about, so they lose no
        precision: the first finite one; None without one."""

    @abstractmethod
    def of_parts(self, parts: Mapping[str, Any]) -> Any:
        """The summaries whose parts (`layout.PARTS`, one array each) are `parts`."""

    # -- structure ---------------------------------------------------------------------------

    @abstractmethod
    def check(self, summaries: Any) -> None:
        """Raise TypeError, saying what was given, unless `summaries` are
        summaries of this implementation's."""

    @abstractmethod
    def size(self, summaries: Any) -> int:
        """How many summaries there are."""

    @abstractmethod
    def taken(self, summaries: Any, entries) -> Any:
        """The summaries `entries` (indices, or a flag per summary) selects, in that order."""

    @abstractmethod
    def joined(self, several: Sequence[Any]) -> Any:
        """The summaries of each of `several`, one after the other."""

    @abstractmethod
    def merged(self, summaries: Any, group, groups: int) -> Any:
        """`groups` summaries: the merge of those whose `group[entry]` is each
        group's number. A group no entry names is a summary of nothing."""

    @abstractmethod
    def about(self, summaries: Any, reference) -> Any:
        """The same summaries with their moments about `reference` (a number, or one per entry)."""

    # -- reading -----------------------------------------------------------------------------

    @abstractmethod
    def parts(self, summaries: Any) -> Mapping[str, np.ndarray]:
        """Every part of the summaries (`layout.PARTS`) as an array."""

    @abstractmethod
    def mean(self, summaries: Any) -> np.ndarray:
        """The (weighted) mean of each summary's counted values; NaN without one."""

    @abstractmethod
    def total(self, summaries: Any) -> np.ndarray:
        """The sum of each summary's counted values, each times its weight
        (every weight 1: their plain sum); NaN without one."""

    @abstractmethod
    def sample_deviation(self, summaries: Any) -> np.ndarray:
        """The sample standard deviation of each summary's counted values
        (n − 1; with weights, their weighted spread scaled the same way);
        NaN with fewer than two."""

    # -- the values of one tensor, whole (what a view of it draws) ----------------------------

    @abstractmethod
    def finite_range(self, values) -> tuple[float, float] | None:
        """The least and the greatest finite value; None without one."""

    @abstractmethod
    def block_means(self, grid, block: int) -> np.ndarray:
        """A grid (rows × columns) pooled: the mean of the finite values of
        each block of up to `block` × `block` cells; NaN for a block with none."""

    @abstractmethod
    def histogram(self, values, bins: int, low: float, high: float) -> tuple[np.ndarray, np.ndarray, int]:
        """(the edges of `bins` equal bins from `low` to `high`, how many
        values fall in each, how many are not finite or lie outside). With
        `low == high`: one bin of width 1 about it."""

    @abstractmethod
    def pixel_levels(self, values, low: float, high: float) -> np.ndarray:
        """The values as grey levels 0-255 (whole numbers, 8 bits): `low` at
        0, `high` at 255, beyond them clipped, a value not finite at 0."""

    @abstractmethod
    def difference(self, a, b) -> np.ndarray:
        """`a − b` entry by entry (of equal shapes); not finite where either is not."""

    @abstractmethod
    def distance(self, a, b) -> float:
        """How far apart two tensors of one shape are: the root of the sum of
        the squares of `a − b` over the entries where both are finite; NaN
        when there is none."""

    @abstractmethod
    def distances(self, a, b) -> np.ndarray:
        """`distance` of each row of `a` from the same row of `b` (two arrays of
        one shape, a row per pair compared): one number per row, NaN for a row
        with no entry finite in both."""

    @abstractmethod
    def relative_distances(self, a, b) -> np.ndarray:
        """`distances` of each row of `a` from the same row of `b`, each over the
        size (L2 norm) of that row of `b`, both over the entries finite in both:
        NaN for a row with none, or where that size is 0."""

    @abstractmethod
    def difference_size(self, apart) -> Mapping[str, float]:
        """How far apart a difference says two tensors are: its `elements`,
        how many of them are `differing` (finite and not zero) and how many
        `nonfinite`, and the `greatest` and the `mean` size of the finite
        ones (0 without one)."""

    # -- grouping (the same for every implementation: it is about coordinates, not values) -----

    def groups_of(self, columns: Sequence[np.ndarray], entries: int) -> tuple[np.ndarray, np.ndarray]:
        """Which group each of `entries` entries falls in -- entries equal in
        every column share one; groups are numbered in the order of their
        columns' values, the first column counting most -- and one entry of
        each group."""
        codes = np.zeros(entries, np.int64)
        for column in columns:
            _, inverse = np.unique(column, return_inverse=True)
            inverse = inverse.reshape(-1)
            _, codes = np.unique(codes * (int(inverse.max(initial=0)) + 1) + inverse, return_inverse=True)
            codes = codes.reshape(-1)
        _, representative = np.unique(codes, return_index=True)
        return codes, representative


#: The implementations there are, by name.
SUMMARY_OPERATORS: tuple[str, ...] = ("numpy", "torch")


def summary_operators(name: str, **options: Any) -> SummaryOperators:
    """The operators implemented with `name` (one of `SUMMARY_OPERATORS`),
    made with `options` (`torch`: `device`, the device it computes on; the
    cpu when not given). The caller says which: an implementation is never
    picked for it."""
    if name == "numpy":
        from naavik.summaries.numpy_operators import NumpyOperators

        return NumpyOperators(**options)
    if name == "torch":
        from naavik.summaries.torch_operators import TorchOperators

        return TorchOperators(**options)
    raise ValueError(f"{name!r} is not an implementation of the summary operators; "
                     f"there are: {', '.join(SUMMARY_OPERATORS)}")


__all__ = ["SUMMARY_OPERATORS", "SummaryOperators", "summary_operators"]
