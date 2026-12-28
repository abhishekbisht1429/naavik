"""Charts of one session's numbers batch by batch (`presentation.batch_chart`, `batch_fields`): the chart of
the analyses' values over other points, a point a batch, nothing combined."""

from __future__ import annotations

import json
import math

import pytest

from naavik import presentation
from naavik.components.builtin.observability import SessionMetrics
from naavik.presentation import BATCH, AnalysisChart, ChartMeasure, ChartPick, PresentationError
from naavik.quantities import SessionQuantitiesDeclared
from tests.presentation.test_space import record


@pytest.fixture
def session(tmp_path):
    """Four batches: a plain number, a family along `metric` (declared, with a weight), and a number recorded at
    two batches only."""
    declared = SessionQuantitiesDeclared(quantities={"geometry": {"family": "metric", "weight": "size"}})
    batches = [SessionMetrics(iteration=batch, values={
        "acc": acc, "size": 4.0, "geometry/dice": dice, "geometry/iou": iou, **({"probe": float(batch)} if batch % 2 == 0 else {})})
        for batch, (acc, dice, iou) in enumerate([(0.5, 0.8, 0.6), (0.7, 0.9, 0.7), (math.nan, 0.6, 0.4), (0.9, 0.7, 0.5)], start=1)]
    return record(tmp_path / "analysis", declared, *batches)


def at(series, measure: int = 0) -> dict:
    return {point.at: point.measures[measure].mean for point in series.points}


def test_what_can_be_charted_is_the_batch_each_familys_axis_and_each_number_recorded(session):
    fields = presentation.batch_fields(session)
    assert [(each.name, each.kind, each.of) for each in fields.fields] == [
        (BATCH, "coordinate", "place"), ("metric", "coordinate", "entries"),
        ("acc", "measure", "value"), ("geometry", "measure", "entries"), ("probe", "measure", "value"),
        ("size", "measure", "value")]                       # a family's members stand under it, not beside it
    family = next(each for each in fields.fields if each.name == "geometry")
    assert (family.values, family.axes, family.combine) == (("dice", "iou"), ("metric",), None)
    # The rules of a chart of the analyses decide these too: a number against the batch is lines.
    placed = {"x": ChartPick(coordinate=BATCH), "y": ChartPick(measure=ChartMeasure("acc"))}
    check = presentation.check_chart(fields, placed)
    assert (check.form, check.keep, check.measures) == ("lines", (BATCH,), (ChartMeasure("acc"),))


def test_a_number_against_the_batch_is_each_value_as_recorded(session):
    chart = presentation.batch_chart(session, [ChartMeasure("acc")], [BATCH])
    (line,) = chart.series
    assert at(line) == {(1,): 0.5, (2,): 0.7, (4,): 0.9}    # the batch that recorded no finite value is left out
    assert all(point.measures[0].analyses == 1 and point.measures[0].deviation is None for point in line.points)
    assert "1 values of acc are not finite: left out" in chart.notes
    assert (chart.along, chart.keep, chart.ranges) == (BATCH, (BATCH,), ((0.5, 0.9),))
    assert {each.name: (each.of, each.treatment) for each in chart.coordinates} == {BATCH: ("place", "kept")}
    assert AnalysisChart.from_json(json.loads(json.dumps(chart.as_json()))) == chart


def test_a_familys_entries_are_a_series_each_a_grid_or_one_named(session):
    lines = presentation.batch_chart(session, [ChartMeasure("geometry")], [BATCH])
    assert [(each.name, at(each)) for each in lines.series] == [
        ("metric=dice", {(1,): 0.8, (2,): 0.9, (3,): 0.6, (4,): 0.7}),
        ("metric=iou", {(1,): 0.6, (2,): 0.7, (3,): 0.4, (4,): 0.5})]
    grid = presentation.batch_chart(session, [ChartMeasure("geometry")], [BATCH, "metric"])
    (cells,) = grid.series
    assert at(cells)[(3, "iou")] == 0.4 and len(cells.points) == 8
    one = presentation.batch_chart(session, [ChartMeasure("geometry", entry="iou")], [BATCH])
    assert [at(each) for each in one.series] == [{(1,): 0.6, (2,): 0.7, (3,): 0.4, (4,): 0.5}]
    # Per entry with the batch not kept: held at the last batch recorded, and said.
    last = presentation.batch_chart(session, [ChartMeasure("geometry")], ["metric"])
    assert at(last.series[0]) == {("dice",): 0.7, ("iou",): 0.5}
    assert "at batch 4: the last one recorded" in last.notes
    held = presentation.batch_chart(session, [ChartMeasure("geometry")], ["metric"], held={BATCH: 2})
    assert at(held.series[0]) == {("dice",): 0.9, ("iou",): 0.7}


def test_two_numbers_against_each_other_are_a_point_per_batch_that_has_both(session):
    chart = presentation.batch_chart(session, [ChartMeasure("probe"), ChartMeasure("acc")])
    (path,) = chart.series
    assert [(point.place, point.measures[0].mean, point.measures[1].mean) for point in path.points] == [
        (2, 2.0, 0.7), (4, 4.0, 0.9)]
    assert "1 batches have a value of only some of probe, acc: left out" in chart.notes          # batch 1: acc alone
    assert {each.name: each.treatment for each in chart.coordinates} == {BATCH: "point"}


def test_a_number_counted_over_the_batches_is_a_histogram(session):
    chart = presentation.batch_chart(session, [ChartMeasure("geometry", entry="dice")], bins=3)
    (counted,) = chart.series
    assert counted.points == () and sum(counted.histogram.counts) == 4
    assert chart.ranges == ((pytest.approx(0.6), pytest.approx(0.9)),)
    assert {each.name: each.treatment for each in chart.coordinates} == {BATCH: "pooled"}


def test_what_a_batch_has_no_value_of_is_refused_with_why(session):
    with pytest.raises(PresentationError, match="recorded no number called 'loss'; it recorded: acc, geometry, probe, size"):
        presentation.batch_chart(session, [ChartMeasure("loss")], [BATCH])
    with pytest.raises(PresentationError, match="a batch's value is the one recorded; it has no 'mean'"):
        presentation.batch_chart(session, [ChartMeasure("acc", field="mean")], [BATCH])
    with pytest.raises(PresentationError, match="a change is measured between checkpoints; a session's batches have none"):
        presentation.batch_chart(session, [ChartMeasure("acc", change="previous")], [BATCH])
    with pytest.raises(PresentationError, match="geometry has no entry 'f1'; it has: dice, iou"):
        presentation.batch_chart(session, [ChartMeasure("geometry", entry="f1")], [BATCH])
    with pytest.raises(PresentationError, match="the session's batches have no coordinate 'lr'; they have: batch"):
        presentation.batch_chart(session, [ChartMeasure("acc")], ["lr"])
    with pytest.raises(PresentationError, match="batch has no value 9; it has: 1, 2, 3, 4"):
        presentation.batch_chart(session, [ChartMeasure("geometry")], ["metric"], held={BATCH: 9})
