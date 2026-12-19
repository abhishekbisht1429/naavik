"""Which summary operators the presentation computes with: said here, once.

Everything in `naavik.presentation` that makes, merges or reads summaries
asks `operators()`; no module picks an implementation of its own.
"""

from __future__ import annotations

from naavik.summaries import SummaryOperators, summary_operators

#: The implementation presentations are computed with (`naavik.summaries.SUMMARY_OPERATORS`).
OPERATORS = "numpy"

_chosen: dict[str, SummaryOperators] = {}


def operators() -> SummaryOperators:
    """The summary operators every presentation is computed with."""
    if OPERATORS not in _chosen:
        _chosen[OPERATORS] = summary_operators(OPERATORS)
    return _chosen[OPERATORS]


__all__ = ["OPERATORS", "operators"]
