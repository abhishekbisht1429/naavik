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
    presentation.recorded_value(session, "attention/l3", view="heatmap")   # a tensor or table, as drawn

A `Selection` says which sessions: those of launches, of recorded runs, or
under directories. What cannot be presented raises `PresentationError`.
"""

from naavik.presentation.analyses import ALONG, PLACE_ALONG_TRAINING, analysis_quantities, analysis_values
from naavik.presentation.batches import BATCH, batch_chart, batch_fields
from naavik.presentation.chart_rules import FORMS, SLOTS, chart_fields, check_chart
from naavik.presentation.combined import combined_value
from naavik.presentation.charts import CHANGES, DISTANCES, analysis_chart
from naavik.presentation.expressions import across, curves, curves_update
from naavik.presentation.presentations import (DEFAULT_POINTS, VIEWS, Across, AcrossLine, AcrossPoint, AnalysedCheckpoint, AnalysedRun,
                                               AnalysedWith, AnalysisCell, AnalysisChart, AnalysisQuantities, AnalysisQuantity,
                                               AnalysisSetting, AnalysisValues, Band, BandBucket, Budget, ChartCheck, ChartCoordinate,
                                               ChartField, ChartFields, ChartMeasure, ChartOffer, ChartPick, ChartPoint, ChartSeries,
                                               ChartStatistic, ComparedTable, Curves, CurvesUpdate, Difference, EntryAxis,
                                               IterationRange, Line, LineBucket, MissingLaunch, NotFetched, PresentationError, CombineNotChosen,
                                               RecordedAnalysis, RecordedSession, RecordedValue, Selection, ValueCells, ValueHistogram, ValueImage,
                                               ValueLine, ValuePicture, ValueScatter, ValuesCompared, ValueTable)
from naavik.presentation.space import (Provenance, ProvenanceNode, Quantity, SessionsProvenance, provenance,
                                       quantities)
from naavik.presentation.updates import apply_update
from naavik.presentation.values import compared_values, recorded_value

__all__ = ["ALONG", "BATCH", "CHANGES", "DEFAULT_POINTS", "DISTANCES", "FORMS", "PLACE_ALONG_TRAINING", "SLOTS", "VIEWS",
           "Across", "AcrossLine", "AcrossPoint", "AnalysedCheckpoint", "AnalysedRun", "AnalysedWith", "AnalysisCell", "AnalysisChart",
           "AnalysisQuantities", "AnalysisQuantity", "AnalysisSetting", "AnalysisValues", "Band", "BandBucket", "Budget", "ChartCheck",
           "ChartCoordinate", "ChartField", "ChartFields", "ChartMeasure", "ChartOffer", "ChartPick", "ChartPoint", "ChartSeries",
           "ChartStatistic", "ComparedTable", "Curves", "CurvesUpdate", "Difference", "EntryAxis", "IterationRange", "Line",
           "LineBucket", "MissingLaunch", "NotFetched", "PresentationError", "CombineNotChosen", "Provenance", "ProvenanceNode", "Quantity",
           "RecordedAnalysis", "RecordedSession", "RecordedValue", "Selection", "SessionsProvenance", "ValueCells", "ValueHistogram", "ValueImage",
           "ValueLine", "ValuePicture", "ValueScatter", "ValueTable", "ValuesCompared", "across", "analysis_chart", "batch_chart", "batch_fields", "analysis_quantities", "combined_value",
           "analysis_values", "apply_update", "chart_fields", "check_chart", "compared_values", "curves", "curves_update",
           "provenance", "quantities", "recorded_value"]
