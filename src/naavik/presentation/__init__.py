"""Presenting what sessions record.

A session records values while it runs. This package reads them wherever
they are, reduces them to what can be shown, and gives *presentations*: data
with what it means, for a renderer (the control room, a notebook) to draw.
Everything a user of it needs is here; what is inside (how sessions are
found, how events are read, how values are combined) is its own.

    from naavik import presentation

    selection = presentation.Selection(launches=("sweep-20261203-101500-ab12cd3",))
    presentation.quantities(selection)                     # what they recorded
    shown = presentation.curves(selection, "optimizer/last_loss")
    later = presentation.apply_update(shown, presentation.curves_update(
        selection, "optimizer/last_loss", shown.cursor))
    presentation.across(selection, "acc", "optimizer.optimizer.kwargs.lr", field="best", best="max")
    presentation.provenance(selection)                     # campaign, mission file, launch, experiment

A `Selection` says which sessions: those of launches, of recorded runs, or
under directories. What cannot be presented raises `PresentationError`.
"""

from naavik.presentation.building import across, apply_update, curves, curves_update
from naavik.presentation.presentations import (DEFAULT_POINTS, Across, AcrossLine, AcrossPoint, Band, BandBucket,
                                               Budget, Curves, CurvesUpdate, IterationRange, Line, LineBucket,
                                               MissingLaunch, NotFetched, PresentationError, RecordedSession,
                                               Selection)
from naavik.presentation.space import (Provenance, ProvenanceNode, Quantity, SessionsProvenance, provenance,
                                       quantities)

__all__ = ["Across", "AcrossLine", "AcrossPoint", "Band", "BandBucket", "Budget", "Curves", "CurvesUpdate",
           "DEFAULT_POINTS", "IterationRange", "Line", "LineBucket", "MissingLaunch", "NotFetched",
           "PresentationError", "Provenance", "ProvenanceNode", "Quantity", "RecordedSession", "Selection",
           "SessionsProvenance", "across", "apply_update", "curves", "curves_update", "provenance", "quantities"]
