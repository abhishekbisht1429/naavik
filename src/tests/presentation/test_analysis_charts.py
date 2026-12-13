"""Charts of the analyses' values (`presentation.analysis_chart`, spec §12): measures joined on what they
share, pushed forward onto (series, the coordinates kept), every other coordinate held, averaged, a series
or a path's points; each analysis counting once."""

from __future__ import annotations

import json
import math

import numpy as np
import pytest

from naavik import presentation
from naavik.presentation import PLACE_ALONG_TRAINING as PLACE
from naavik.presentation import AnalysisChart, ChartMeasure, PresentationError, Selection
from tests.presentation.test_analyses import LR_SETTING, SWEEP, WEIGHED, analysis, analysed, per_layer  # noqa: F401

LR = "optimizer:optimizer.kwargs.lr"


def means(series, measure: int = 0) -> list:
    return [point.measures[measure].mean for point in series.points]


def test_a_value_through_training_is_a_line_per_seed_group_each_analysis_once(analysed):
    chart = presentation.analysis_chart(Selection(directories=(str(analysed),)), [ChartMeasure("acc")], [PLACE])
    assert (chart.measures, chart.keep) == ((ChartMeasure("acc", "mean"),), (PLACE,))
    assert [each.name for each in chart.series] == [f"{LR}=0.1", f"{LR}=0.5"]
    first = chart.series[0]
    assert [point.at for point in first.points] == [(10.0,), (20.0,)]
    # lr 0.1 at 10: seed 1's mean 0.52 and seed 2's 0.62 (levels 0.3, 0.4: weighed batches), each once.
    (at_10, _) = first.points
    statistic = at_10.measures[0]
    assert (statistic.analyses, statistic.mean, statistic.low, statistic.high) == (
        2, pytest.approx(0.57), pytest.approx(0.52), pytest.approx(0.62))
    assert statistic.deviation == pytest.approx(math.sqrt(2 * 0.05 ** 2))
    treatment = {each.name: each.treatment for each in chart.coordinates}
    assert treatment == {PLACE: "kept", LR: "series"}
    assert "each point is the mean over the analyses that differ only in a seed, each counting once" in chart.notes
    assert AnalysisChart.from_json(json.loads(json.dumps(chart.as_json()))) == chart


def test_seeds_kept_apart_when_the_selection_does_not_group_them(analysed):
    chart = presentation.analysis_chart(Selection(directories=(str(analysed),), seed_groups=False),
                                        [ChartMeasure("acc")], [PLACE])
    assert len(chart.series) == 4 and all(point.measures[0].analyses == 1 for each in chart.series for point in each.points)


def test_a_quantitys_entries_are_coordinates_a_grid_or_a_line_each(per_layer):
    selection = Selection(directories=(str(per_layer),))
    grid = presentation.analysis_chart(selection, [ChartMeasure("norm")], [PLACE, "layer"])
    (line,) = grid.series
    # Each cell: the mean over the two seeds' analyses of each one's mean. fc1: 3 and 4, 4 and 5, 5 and 6.
    assert {point.at: point.measures[0].mean for point in line.points} == {
        (10.0, "fc1"): 3.5, (10.0, "fc2"): 5.0, (20.0, "fc1"): 4.5, (20.0, "fc2"): 7.0,
        (30.0, "fc1"): 5.5, (30.0, "fc2"): 9.0}
    assert grid.ranges == ((3.5, 9.0),)
    lines = presentation.analysis_chart(selection, [ChartMeasure("norm")], [PLACE])
    assert [(each.name, each.settings, means(each)) for each in lines.series] == [
        ("layer=fc1", {"layer": "fc1"}, [3.5, 4.5, 5.5]), ("layer=fc2", {"layer": "fc2"}, [5.0, 7.0, 9.0])]
    one = presentation.analysis_chart(selection, [ChartMeasure("norm", entry="fc2")], [PLACE])
    assert [means(each) for each in one.series] == [[5.0, 7.0, 9.0]]
    at_one_point = presentation.analysis_chart(selection, [ChartMeasure("norm")], ["layer"])
    assert [point.at for point in at_one_point.series[0].points] == [("fc1",), ("fc2",)]
    assert means(at_one_point.series[0]) == [5.5, 9.0]                              # held at the last place, 30
    assert "at 30 along training: the last place any analysis is at" in at_one_point.notes
    assert presentation.analysis_chart(selection, [ChartMeasure("attention", field="max")], [PLACE, "head"]).series[0].points[0].at == (10.0, "cls")


def test_a_tensors_two_axes_are_two_coordinates(tmp_path):
    declared = {"attention": {"axes": ["sample", "head", "layer"], "sample_axis": "sample", "labels": {"head": ["cls", "sep"]}}}
    analysis(tmp_path, 0, lr=0.1, seed=1, checkpoint=10, declared=declared,
             tensors={"attention": [np.arange(12, dtype=float).reshape(2, 2, 3)]})
    chart = presentation.analysis_chart(Selection(directories=(str(tmp_path),)), [ChartMeasure("attention")], ["head", "layer"])
    (series,) = chart.series
    # Samples [0..5] and [6..11]: the mean of each (head, layer) over the two.
    assert {point.at: point.measures[0].mean for point in series.points} == {
        ("cls", "0"): 3.0, ("cls", "1"): 4.0, ("cls", "2"): 5.0, ("sep", "0"): 6.0, ("sep", "1"): 7.0, ("sep", "2"): 8.0}
    of = {each.name: (each.of, each.values) for each in chart.coordinates}
    assert of["head"] == ("entries", ("cls", "sep")) and of["layer"] == ("entries", ("0", "1", "2"))


def test_a_change_from_the_checkpoint_before_or_the_last_is_a_distance_over_every_entry(per_layer):
    selection = Selection(directories=(str(per_layer),))
    previous = presentation.analysis_chart(selection, [ChartMeasure("norm", change="previous")], [PLACE])
    (line,) = previous.series
    # Each seed's norms move by (1, 2) between checkpoints: an L2 distance of sqrt(5); nothing before 10.
    assert [point.at for point in line.points] == [(20.0,), (30.0,)]
    assert means(line) == [pytest.approx(math.sqrt(5)), pytest.approx(math.sqrt(5))]
    final = presentation.analysis_chart(selection, [ChartMeasure("norm", change="final")], [PLACE])
    assert means(final.series[0]) == [pytest.approx(math.sqrt(20)), pytest.approx(math.sqrt(5)), 0.0]
    relative = presentation.analysis_chart(selection, [ChartMeasure("norm", change="previous", distance="relative")], [PLACE])
    # Seed 1 at 20 against 10: its norms there (3, 4); seed 2: (4, 6). Each sqrt(5) over that size, then averaged.
    expected = (math.sqrt(5) / 5 + math.sqrt(5) / math.sqrt(52)) / 2
    assert means(relative.series[0])[0] == pytest.approx(expected)
    assert previous.measures[0].name == "norm: change from the previous checkpoint"


def test_a_value_over_a_setting_at_one_place_along_training(analysed):
    selection = Selection(directories=(str(analysed),))
    chart = presentation.analysis_chart(selection, [ChartMeasure("plain")], [LR], held={PLACE: 10})
    (series,) = chart.series
    # plain: the mean of level, level + 0.2, level + 0.7 = level + 0.3; level = lr + seed / 10 + 0.1.
    assert [point.at for point in series.points] == [(0.1,), (0.5,)]
    assert means(series) == [pytest.approx(0.65), pytest.approx(1.05)]
    assert {each.name: (each.treatment, each.held) for each in chart.coordinates}[PLACE] == ("held", 10)
    last = presentation.analysis_chart(selection, [ChartMeasure("plain")], [LR])
    assert means(last.series[0]) == [pytest.approx(0.75), pytest.approx(1.15)]


def test_a_setting_averaged_over_merges_its_series(analysed):
    selection = Selection(directories=(str(analysed),))
    chart = presentation.analysis_chart(selection, [ChartMeasure("plain")], [PLACE], averaged=[LR])
    (series,) = chart.series
    assert [point.measures[0].analyses for point in series.points] == [4, 4]
    assert means(series) == [pytest.approx(0.85), pytest.approx(0.95)]
    assert any(note.startswith(f"each point averages over {LR}") for note in chart.notes)
    held = presentation.analysis_chart(selection, [ChartMeasure("plain")], [PLACE], held={LR: 0.5})
    whole = presentation.analysis_chart(selection, [ChartMeasure("plain")], [PLACE])
    assert held.series[0].points == whole.series[1].points                      # held is restricted first (law C5)


def test_values_against_each_other_are_a_path_per_series_in_order_along_training(analysed):
    selection = Selection(directories=(str(analysed),))
    chart = presentation.analysis_chart(selection, [ChartMeasure("acc"), ChartMeasure("plain")])
    assert {each.name: each.treatment for each in chart.coordinates}[PLACE] == "point"
    first = chart.series[0]
    assert [(point.at, point.place) for point in first.points] == [((), 10.0), ((), 20.0)]
    assert [point.measures[1].mean for point in first.points] == [pytest.approx(0.65), pytest.approx(0.75)]
    # Training as an axis with two values: a 3-D path, the same points placed by training.
    path = presentation.analysis_chart(selection, [ChartMeasure("acc"), ChartMeasure("plain")], [PLACE])
    assert [point.at for point in path.series[0].points] == [(10.0,), (20.0,)]
    assert [point.measures for point in path.series[0].points] == [point.measures for point in first.points]


def test_a_histogram_counts_each_analysis_once_per_series(analysed):
    selection = Selection(directories=(str(analysed),))
    pooled = presentation.analysis_chart(selection, [ChartMeasure("plain")], bins=4, averaged=[LR])
    (series,) = pooled.series
    assert series.points == () and sum(series.histogram.counts) == 8
    assert {each.name: each.treatment for each in pooled.coordinates} == {PLACE: "pooled", LR: "pooled"}
    by_lr = presentation.analysis_chart(selection, [ChartMeasure("plain")], bins=4)
    assert [sum(each.histogram.counts) for each in by_lr.series] == [4, 4]
    assert by_lr.series[0].histogram.edges == by_lr.series[1].histogram.edges      # one range for every series


def test_measures_join_where_each_has_a_value_and_say_what_is_left_out(tmp_path):
    for index, (lr, seed) in enumerate(SWEEP):
        values = [{"acc": 0.5, "loss": 1.0}] if index else [{"acc": 0.5}]
        analysis(tmp_path, index, lr=lr, seed=seed, checkpoint=10, values=values)
    chart = presentation.analysis_chart(Selection(directories=(str(tmp_path),)), [ChartMeasure("acc"), ChartMeasure("loss")])
    assert sum(point.measures[0].analyses for each in chart.series for point in each.points) == 3
    assert "1 analysed checkpoints have a value of only some of acc, loss: left out" in chart.notes


@pytest.mark.parametrize(("ask", "said"), [
    (dict(measures=[ChartMeasure("acc")] * 2), "each measure of a chart is another value"),
    (dict(measures=[ChartMeasure(name) for name in ("acc", "plain", "n", "acc2")]), "a chart measures 1 to 3 values"),
    (dict(measures=[ChartMeasure("acc")], keep=[PLACE, LR, "x"]), "a chart keeps at most 2"),
    (dict(measures=[ChartMeasure("acc")], averaged=[PLACE]), "is never averaged over: it mixes stages of training"),
    (dict(measures=[ChartMeasure("acc")], keep=["depth"]), "the analyses have no coordinate 'depth'"),
    (dict(measures=[ChartMeasure("acc")], held={LR: 0.3}), "has no value 0.3; it has: 0.1, 0.5"),
    (dict(measures=[ChartMeasure("acc")], keep=[PLACE], bins=5), "a histogram counts one measure, with nothing kept"),
    (dict(measures=[ChartMeasure("acc", change="later")]), "a change is measured from one of previous, final"),
    (dict(measures=[ChartMeasure("acc")], keep=[PLACE], averaged=[PLACE]), "is kept on an axis"),
])
def test_what_makes_no_chart_is_refused_with_why(analysed, ask, said):
    with pytest.raises(PresentationError, match=said):
        presentation.analysis_chart(Selection(directories=(str(analysed),)), **ask)


def test_measures_that_keep_entries_join_only_along_the_same_axes(per_layer):
    with pytest.raises(PresentationError, match="measures that keep their entries join only along the same axes"):
        presentation.analysis_chart(Selection(directories=(str(per_layer),)), [ChartMeasure("norm"), ChartMeasure("attention")])
    both = presentation.analysis_chart(Selection(directories=(str(per_layer),)),
                                       [ChartMeasure("norm"), ChartMeasure("attention", entry="cls")], ["layer"])
    assert [point.at for point in both.series[0].points] == [("fc1",), ("fc2",)]   # one value broadcast over the entries
