"""One value of the analyses against another (`presentation.analysis_against`):
an analysis paired with itself, a point per seed group and place along
training, a run's points on one path in order; coloured by a setting or by
the place along training; what has only some of the values left out."""

from __future__ import annotations

import pytest

from naavik import presentation
from naavik.presentation import PresentationError, Selection, ValuesAgainst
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


def test_one_value_against_another_a_point_per_seed_group_and_place_a_run_on_one_path(measured):
    shown = presentation.analysis_against(measured, "acc", "loss")
    scatter = shown.scatter
    assert (scatter.x_axis, scatter.y_axis, scatter.z_axis, scatter.z) == ("acc", "loss", None, None)
    assert scatter.x == pytest.approx((12.5, 22.5, 16.5, 26.5))                 # the mean over the seeds
    assert scatter.y == (20, 40, 20, 40) and scatter.recorded == 4
    assert scatter.paths == (f"{LR_SETTING}=0.1",) * 2 + (f"{LR_SETTING}=0.5",) * 2
    assert (shown.fields, shown.along, shown.notes) == (("mean", "mean"), "iteration", ())
    assert ValuesAgainst.from_json(shown.as_json()) == shown


def test_one_entry_of_a_quantity_with_an_axis_and_a_third_value(measured):
    shown = presentation.analysis_against(measured, "norm/fc1", "loss", "acc", along="share")
    assert (shown.scatter.x, shown.scatter.z_axis) == ((20, 30, 60, 70), "acc")
    assert shown.scatter.z == pytest.approx((12.5, 22.5, 16.5, 26.5)) and shown.along == "share"


def test_points_coloured_by_a_setting_or_by_their_place_along_training(measured):
    by_lr = presentation.analysis_against(measured, "acc", "loss", colour_by=LR_SETTING).scatter
    assert (by_lr.colour_by, by_lr.labels, by_lr.label_order, by_lr.shades) == (
        LR_SETTING, ("0.1", "0.1", "0.5", "0.5"), ("0.1", "0.5"), None)
    by_place = presentation.analysis_against(measured, "acc", "loss", colour_by=presentation.PLACE_ALONG_TRAINING,
                                             along="share").scatter
    assert (by_place.shades, by_place.labels) == ((0.5, 1.0, 0.5, 1.0), None)


def test_many_values_of_a_number_colour_points_by_a_scale(tmp_path):
    for index in range(presentation.analyses.MOST_COLOURS + 1):         # as many depths: one run each
        analysis(tmp_path, index, lr=0.1, seed=1, checkpoint=10, depth=index, values=[{"acc": index, "loss": 1.0}])
    scatter = presentation.analysis_against(Selection(directories=(str(tmp_path),)), "acc", "loss",
                                            colour_by="probe.depth").scatter
    assert scatter.labels is None and sorted(scatter.shades) == list(range(presentation.analyses.MOST_COLOURS + 1))


def test_what_has_only_some_of_the_values_is_left_out_and_said(measured):
    shown = presentation.analysis_against(measured, "acc", "rare")
    assert shown.scatter.x == (12.0, 22.0)                                       # only lr=0.1, seed 1
    assert "6 analyses have a value of only some of acc, rare: left out" in shown.notes


@pytest.mark.parametrize("asked, why", [
    ({"x": "acc", "y": "acc"}, "each axis shows another value; got acc, acc"),
    ({"x": "norm", "y": "acc"}, "norm has a value per layer: name one entry of it (norm/<entry>)"),
    ({"x": "norm/fc9", "y": "acc"}, "norm has no entry 'fc9' along layer"),
    ({"x": "acc", "y": "loss", "colour_by": "width"}, "points are coloured by place along training or a setting"),
    ({"x": "acc", "y": "missing/value"}, "no analysis writes 'missing/value'"),
])
def test_what_cannot_be_laid_against_each_other_is_refused_saying_why(measured, asked, why):
    with pytest.raises(PresentationError) as refused:
        presentation.analysis_against(measured, **asked)
    assert why in str(refused.value)


def test_a_single_value_whose_own_name_has_a_slash_is_read_as_itself(tmp_path):
    for index, lr in enumerate((0.1, 0.5)):
        analysis(tmp_path, index, lr=lr, seed=1, checkpoint=10, values=[{"eval/loss": lr, "acc": 1.0, "acc/top5": 2 * lr}])
    selection = Selection(directories=(str(tmp_path),))
    assert presentation.analysis_against(selection, "eval/loss", "acc").scatter.x == (0.1, 0.5)      # no quantity "eval"
    assert presentation.analysis_against(selection, "acc/top5", "acc").scatter.x == (0.2, 1.0)       # acc has no axis
