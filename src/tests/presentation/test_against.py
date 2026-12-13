"""Values of the analyses against each other (`presentation.analysis_chart` of 2-3 measures, nothing kept): an
analysis paired with itself, a point per seed group and place along training, a run's points on one path in
order (each a place, by which a client may colour them); what has only some of the values left out."""

from __future__ import annotations

import json

import pytest

from naavik import presentation
from naavik.presentation import AnalysisChart, ChartMeasure, PresentationError, Selection
from tests.presentation.test_along_training import long
from tests.presentation.test_analyses import LR_SETTING, SWEEP, analysis


@pytest.fixture
def measured(tmp_path):
    """The sweep analysed at 10 and 20 (each run trained 20): `acc` = checkpoint + 10 lr + seed, `loss` twice
    the checkpoint, `norm` a family whose fc1 is 100 lr + the checkpoint; `rare` only by lr=0.1, seed 1."""
    index = 0
    for checkpoint in (10, 20):
        for lr, seed in SWEEP:
            values = {"acc": checkpoint + 10 * lr + seed, "loss": 2 * checkpoint, "norm/fc1": 100 * lr + checkpoint,
                      **({"rare": 1.0} if (lr, seed) == (0.1, 1) else {})}
            analysis(tmp_path, index, lr=lr, seed=seed, checkpoint=checkpoint, declared={"norm": {"family": "layer"}},
                     values=[values])
            long(tmp_path, index, 20)
            index += 1
    return Selection(directories=(str(tmp_path),))


def against(selection, *measures, **asked):
    return presentation.analysis_chart(selection, [each if isinstance(each, ChartMeasure) else ChartMeasure(each) for each in measures], **asked)


def paths(chart):
    """Each series: (its name, [(its place, each measure's mean) of each point, in order])."""
    return [(each.name, [(point.place, *(statistic.mean for statistic in point.measures)) for point in each.points]) for each in chart.series]


def test_one_value_against_another_a_point_per_seed_group_and_place_a_run_on_one_path(measured):
    shown = against(measured, "acc", "loss")
    # The mean over the seeds: lr 0.1 at 10 is 10 + 1 + 1.5.
    assert paths(shown) == [(f"{LR_SETTING}=0.1", [(10.0, pytest.approx(12.5), 20), (20.0, pytest.approx(22.5), 40)]),
                            (f"{LR_SETTING}=0.5", [(10.0, pytest.approx(16.5), 20), (20.0, pytest.approx(26.5), 40)])]
    assert ([each.field for each in shown.measures], shown.keep, shown.along) == (["mean", "mean"], (), "iteration")
    assert {each.name: each.treatment for each in shown.coordinates}[presentation.PLACE_ALONG_TRAINING] == "point"
    assert AnalysisChart.from_json(json.loads(json.dumps(shown.as_json()))) == shown


def test_one_entry_of_a_quantity_with_an_axis_and_a_third_value(measured):
    shown = against(measured, ChartMeasure("norm", entry="fc1"), "loss", "acc", along="share")
    (low, high) = paths(shown)
    assert [point[1] for point in low[1] + high[1]] == [20, 30, 60, 70] and shown.measures[2].name == "acc"
    assert [point[3] for point in low[1] + high[1]] == pytest.approx([12.5, 22.5, 16.5, 26.5]) and shown.along == "share"


def test_each_point_says_its_series_settings_and_place_along_training_a_client_colours_by(measured):
    shown = against(measured, "acc", "loss", along="share")
    assert [each.settings for each in shown.series] == [{LR_SETTING: 0.1}, {LR_SETTING: 0.5}]
    assert [point.place for each in shown.series for point in each.points] == [0.5, 1.0, 0.5, 1.0]


def test_what_has_only_some_of_the_values_is_left_out_and_said(measured):
    shown = against(measured, "acc", "rare")
    assert paths(shown) == [(f"{LR_SETTING}=0.1", [(10.0, 12.0, 1.0), (20.0, 22.0, 1.0)])]      # only lr=0.1, seed 1
    assert "6 analysed checkpoints have a value of only some of acc, rare: left out" in shown.notes


@pytest.mark.parametrize("measures, why", [
    (("acc", "acc"), "each measure of a chart is another value; got acc, acc"),
    ((ChartMeasure("norm", entry="fc9"), "acc"), "norm has no entry 'fc9'"),
    (("acc", "missing/value"), "no analysis writes 'missing/value'"),
    (("acc", "loss", "rare", "norm"), "a chart measures 1 to 3 values; got 4"),
])
def test_what_cannot_be_laid_against_each_other_is_refused_saying_why(measured, measures, why):
    with pytest.raises(PresentationError) as refused:
        against(measured, *measures)
    assert why in str(refused.value)


def test_a_single_value_whose_own_name_has_a_slash_is_read_as_itself(tmp_path):
    for index, lr in enumerate((0.1, 0.5)):
        analysis(tmp_path, index, lr=lr, seed=1, checkpoint=10, values=[{"eval/loss": lr, "acc": 1.0, "acc/top5": 2 * lr}])
    selection = Selection(directories=(str(tmp_path),))
    assert [point[1] for _, points in paths(against(selection, "eval/loss", "acc")) for point in points] == [0.1, 0.5]   # no quantity "eval"
    assert [point[1] for _, points in paths(against(selection, "acc/top5", "acc")) for point in points] == [0.2, 1.0]    # acc has no axis
