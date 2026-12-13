"""One value of the analyses over two of the settings they differ in (`presentation.analysis_chart` with both
kept): a point per pair of their values at one place along training, the mean of the analyses there each
counting once; another setting held at a value or averaged over, seeds always averaged."""

from __future__ import annotations

import json

import pytest

from naavik import presentation
from naavik.presentation import PLACE_ALONG_TRAINING as PLACE
from naavik.presentation import AnalysisChart, ChartMeasure, PresentationError, Selection
from tests.presentation.test_analyses import LR_SETTING, SWEEP, analysis

#: The training's depth, which the analysis has a setting of its own of (`probe.depth`).
TRAINED_DEPTH = "training probe.depth"


def acc(checkpoint, trained, depth, lr, seed):
    return checkpoint * 100 + trained * 10 + depth + lr + seed / 10


@pytest.fixture
def swept(tmp_path):
    """Each of lr, seed and the training's depth (1, 2) analysed with depth 1 and 2 at checkpoints 10 and
    20; `norm` a family of one layer at twice `acc`. Not analysed: lr=0.5 trained at depth 2 with depth 2 at 20."""
    index = 0
    for checkpoint in (10, 20):
        for lr, seed in SWEEP:
            for trained in (1, 2):
                for depth in (1, 2):
                    if (checkpoint, lr, trained, depth) == (20, 0.5, 2, 2):
                        continue
                    value = acc(checkpoint, trained, depth, lr, seed)
                    analysis(tmp_path, index, lr=lr, seed=seed, checkpoint=checkpoint, depth=depth, trained_depth=trained,
                             declared={"norm": {"family": "layer"}}, values=[{"acc": value, "norm/fc1": 2 * value}])
                    index += 1
    return Selection(directories=(str(tmp_path),))


def over(selection, quantity="acc", keep=(LR_SETTING, "probe.depth"), **asked):
    measure = {name: asked.pop(name) for name in ("entry",) if name in asked}
    return presentation.analysis_chart(selection, [ChartMeasure(quantity, **measure)], list(keep), **asked)


def grid(shown):
    """{(the first kept setting's value, the second's): (the mean there, how many analyses it averages)}."""
    (series,) = shown.series
    return {point.at: (point.measures[0].mean, point.measures[0].analyses) for point in series.points}


def test_two_settings_laid_out_at_the_last_place_along_training_the_others_averaged(swept):
    shown = over(swept, averaged=[TRAINED_DEPTH])
    treated = {each.name: (each.treatment, each.held, each.values) for each in shown.coordinates}
    assert treated[PLACE] == ("held", 20, (10, 20)) and shown.along == "iteration"
    assert (treated[LR_SETTING][2], treated["probe.depth"][2], treated[TRAINED_DEPTH][0]) == ((0.1, 0.5), (1, 2), "averaged")
    mean = lambda lr, depth, trained=(1, 2): sum(acc(20, t, depth, lr, s) for t in trained for s in (1, 2)) / (2 * len(trained))  # noqa: E731
    assert grid(shown) == {(0.1, 1): (pytest.approx(mean(0.1, 1)), 4), (0.1, 2): (pytest.approx(mean(0.1, 2)), 4),
                           (0.5, 1): (pytest.approx(mean(0.5, 1)), 4), (0.5, 2): (pytest.approx(mean(0.5, 2, trained=(1,))), 2)}
    assert "each point averages over training probe.depth and any seed, each analysis counting once" in shown.notes
    # The cell analysed only where the training's depth is 1 is the lowest.
    assert shown.ranges == ((pytest.approx(mean(0.5, 2, trained=(1,))), pytest.approx(mean(0.1, 2))),)
    assert AnalysisChart.from_json(json.loads(json.dumps(shown.as_json()))) == shown


def test_a_setting_held_at_a_value_however_its_number_is_written(swept):
    shown = over(swept, held={TRAINED_DEPTH: 2.0, PLACE: 20})
    cells = grid(shown)
    assert [cells[(0.1, 1)][0], cells[(0.1, 2)][0]] == [pytest.approx(acc(20, 2, 1, 0.1, 1.5)), pytest.approx(acc(20, 2, 2, 0.1, 1.5))]
    assert (0.5, 2) not in cells and [count for _, count in cells.values()] == [2, 2, 2]      # no analysis there
    assert {each.name: (each.treatment, each.held) for each in shown.coordinates}[TRAINED_DEPTH] == ("held", 2.0)
    assert "each point is the mean over the analyses that differ only in a seed, each counting once" in shown.notes


def test_another_place_along_training_and_one_entry_of_a_quantity_with_an_axis(swept):
    earlier = over(swept, "norm", (TRAINED_DEPTH, LR_SETTING), entry="fc1", held={PLACE: 10, "probe.depth": 1})
    assert earlier.measures[0].name == "norm/fc1"
    assert grid(earlier)[(1, 0.1)][0] == pytest.approx(2 * acc(10, 1, 1, 0.1, 1.5))


@pytest.mark.parametrize("asked, why", [
    ({"keep": ("width", "probe.depth")}, "the analyses have no coordinate 'width'; they have: "),
    ({"keep": (LR_SETTING, LR_SETTING)}, "a chart keeps at most 2 different coordinates on its axes"),
    ({"held": {LR_SETTING: 0.1}}, "is kept on an axis: it is not also held or averaged over"),
    ({"held": {PLACE: 15}}, "place along training has no value 15; it has: 10, 20"),
    ({"held": {TRAINED_DEPTH: 3}}, "training probe.depth has no value 3; it has: 1, 2"),
    ({"averaged": [PLACE]}, "place along training is never averaged over"),
])
def test_what_cannot_be_laid_out_over_two_settings_is_refused_saying_why(swept, asked, why):
    with pytest.raises(PresentationError) as refused:
        over(swept, **asked)
    assert why in str(refused.value)


def test_a_quantity_with_an_axis_over_two_settings_is_a_series_per_entry_or_one_entry(swept):
    whole = over(swept, "norm", averaged=[TRAINED_DEPTH])
    assert [each.name for each in whole.series] == ["layer=fc1"]
    assert grid(over(swept, "norm", averaged=[TRAINED_DEPTH], entry="fc1")) == grid(whole)
