"""Summaries of recorded values, and the operators that make and merge them.

A *summary* is what is kept of the values merged into one place: how many
there were and their weight, their moments, their extremes, the first and
the last (`layout`). Merging two summaries is associative and commutative,
so values may be summarised where they are made and the summaries merged
anywhere later, in any order, with the same result.

The operators are an interface, `SummaryOperators`, with more than one
implementation: `numpy` (`NumpyOperators`) and `torch` (`TorchOperators`,
which computes on a device of the session's). Which one is used is said
where the operators are asked for (`summary_operators`), never chosen
silently. Whoever records (a session reducing what it computes) and whoever
presents (`naavik.presentation`) both compute through this interface, and
neither imports the other.
"""

from naavik.summaries.layout import NO_ITERATION, PARTS
from naavik.summaries.operators import SUMMARY_OPERATORS, SummaryOperators, summary_operators

__all__ = ["NO_ITERATION", "PARTS", "SUMMARY_OPERATORS", "SummaryOperators", "summary_operators"]
