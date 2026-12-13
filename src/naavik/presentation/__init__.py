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

from naavik.presentation.analyses import (ALONG, PLACE_ALONG_TRAINING, SHARE_OF_TRAINING, across_checkpoints,
                                          analysis_against, analysis_histogram, analysis_quantities,
                                          analysis_values, change_between_checkpoints, value_over_settings,
                                          value_over_training)
from naavik.presentation.chart_rules import FORMS, SLOTS, chart_fields, check_chart
from naavik.presentation.charts import CHANGES, DISTANCES, analysis_chart
from naavik.presentation.expressions import across, curves, curves_update
from naavik.presentation.presentations import (DEFAULT_POINTS, VIEWS, Across, AcrossLine, AcrossPoint, AnalysedCheckpoint, AnalysedRun,
                                               AnalysedWith, AnalysisCell, AnalysisChart, AnalysisHistogram, AnalysisQuantities, AnalysisQuantity, AnalysisSetting,
                                               AnalysisValues, Band, BandBucket, Budget, ChartCheck, ChartCoordinate, ChartField, ChartFields, ChartMeasure,
                                               ChartOffer, ChartPick, ChartPoint,
                                               ChartSeries, ChartStatistic, ComparedTable, Curves, EntryAxis,
                                               CurvesUpdate, Difference, IterationRange, Line, LineBucket,
                                               MissingLaunch, NotFetched, OverTrainingLine, PresentationError,
                                               RecordedSession, RecordedValue, Selection, ValueCells, ValueHistogram,
                                               ValueImage, ValueLine, ValueOverSettings, ValueOverTraining, ValueScatter, ValuesAgainst,
                                               ValuesCompared,
                                               ValueTable)
from naavik.presentation.space import (Provenance, ProvenanceNode, Quantity, SessionsProvenance, provenance,
                                       quantities)
from naavik.presentation.updates import apply_update
from naavik.presentation.values import compared_values, recorded_value

__all__ = ["ALONG", "AnalysisChart", "CHANGES", "ChartCheck", "ChartCoordinate", "ChartField", "ChartFields", "ChartOffer",
           "ChartPick", "FORMS", "SLOTS", "chart_fields", "check_chart", "ChartMeasure", "ChartPoint", "ChartSeries",
           "ChartStatistic", "DISTANCES", "analysis_chart", "Across", "AcrossLine", "AcrossPoint", "AnalysedCheckpoint", "AnalysedRun", "AnalysedWith", "AnalysisCell", "AnalysisHistogram", "AnalysisQuantities",
           "AnalysisQuantity", "AnalysisSetting", "AnalysisValues", "Band", "BandBucket", "Budget",
           "ComparedTable", "Curves", "CurvesUpdate", "DEFAULT_POINTS", "Difference", "EntryAxis", "IterationRange", "Line",
           "LineBucket", "MissingLaunch", "NotFetched", "OverTrainingLine", "PresentationError", "Provenance",
           "PLACE_ALONG_TRAINING", "ProvenanceNode", "Quantity", "RecordedSession", "RecordedValue", "SHARE_OF_TRAINING",
           "Selection",
           "SessionsProvenance", "VIEWS",
           "ValueCells", "ValueHistogram", "ValueImage", "ValueLine", "ValueOverSettings", "ValueOverTraining",
           "ValueScatter", "ValueTable", "ValuesAgainst",
           "ValuesCompared", "across", "across_checkpoints", "analysis_against", "analysis_histogram", "analysis_quantities", "analysis_values", "apply_update",
           "change_between_checkpoints", "compared_values", "curves", "curves_update", "provenance", "quantities",
           "recorded_value", "value_over_settings", "value_over_training"]
