"""Presenting what sessions record.

A session records values while it runs: `data_recorder` writes each scalar
as a `session.metrics` event. This package reads them wherever they are,
reduces them to what can be shown, and gives *presentations*: data with what
it means, for a renderer (the control room, a notebook) to draw.

    from naavik import presentation
    from naavik.reporting import discover_sessions, summarize_sessions

    summary = summarize_sessions(discover_sessions("runs"))
    shown = presentation.curves(presentation.recorded_sessions(summary), "optimizer/last_loss")
    later = presentation.apply_update(shown, presentation.curves_update(
        presentation.recorded_sessions(summary), "optimizer/last_loss", shown.cursor))

`curves` gives a scalar quantity over iterations: a line per session and a
band per seed group, within a `Budget`. `curves_update` gives what changed
since a cursor. The values are summarised and combined with the operators
of `naavik.presentation.field`.
"""

from naavik.presentation.building import apply_update, curves, curves_update, recorded_sessions
from naavik.presentation.presentations import (DEFAULT_POINTS, Band, BandBucket, Budget, Curves, CurvesUpdate,
                                               IterationRange, Line, LineBucket, RecordedSession)

__all__ = ["Band", "BandBucket", "Budget", "Curves", "CurvesUpdate", "DEFAULT_POINTS", "IterationRange", "Line",
           "LineBucket", "RecordedSession", "apply_update", "curves", "curves_update", "recorded_sessions"]
