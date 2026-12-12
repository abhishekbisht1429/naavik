"""One value of the analyses over two of the settings they differ in
(`presentation.value_over_settings`): a cell per pair of their values at one
place along training, the mean of the analyses there each counting once;
another setting held at a value or averaged over, seeds always averaged."""

from __future__ import annotations

import pytest

from naavik import presentation
from naavik.presentation import PresentationError, Selection, ValueOverSettings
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


def grid(shown):
    cells = shown.cells
    return [list(cells.values[row * cells.columns:(row + 1) * cells.columns]) for row in range(cells.rows)]


def test_two_settings_laid_out_at_the_last_place_along_training_the_others_averaged(swept):
    shown = presentation.value_over_settings(swept, "acc", rows=LR_SETTING, columns="probe.depth")
    assert (shown.at, shown.points, shown.along) == (20, (10, 20), "iteration")
    assert (shown.cells.row_axis, shown.cells.column_axis) == (LR_SETTING, "probe.depth")
    assert (shown.cells.row_labels, shown.cells.column_labels) == (("0.1", "0.5"), ("1", "2"))
    mean = lambda lr, depth, trained=(1, 2): sum(acc(20, t, depth, lr, s) for t in trained for s in (1, 2)) / (2 * len(trained))  # noqa: E731
    assert grid(shown) == [[pytest.approx(mean(0.1, 1)), pytest.approx(mean(0.1, 2))],
                           [pytest.approx(mean(0.5, 1)), pytest.approx(mean(0.5, 2, trained=(1,)))]]
    assert shown.analyses == (4, 4, 4, 2) and shown.averaged == (TRAINED_DEPTH,)
    assert shown.notes == ("each cell averages over training probe.depth and any seed, each analysis counting once",)
    # The cell analysed only where the training's depth is 1 is the lowest.
    assert (shown.cells.low, shown.cells.high) == (pytest.approx(mean(0.5, 2, trained=(1,))), pytest.approx(mean(0.1, 2)))
    assert ValueOverSettings.from_json(shown.as_json()) == shown


def test_a_setting_held_at_a_value_however_its_number_is_written(swept):
    shown = presentation.value_over_settings(swept, "acc", rows=LR_SETTING, columns="probe.depth",
                                             fixed={TRAINED_DEPTH: 2.0}, at=20)
    assert grid(shown)[0] == [pytest.approx(acc(20, 2, 1, 0.1, 1.5)), pytest.approx(acc(20, 2, 2, 0.1, 1.5))]
    assert grid(shown)[1][1] is None and shown.analyses == (2, 2, 2, 0)
    assert shown.averaged == () and shown.fixed == {TRAINED_DEPTH: 2.0}
    assert shown.notes == ("each cell is the mean over the analyses that differ only in a seed, each counting once",
                           "1 of 4 cells have no analysis at 20")


def test_another_place_along_training_and_one_entry_of_a_quantity_with_an_axis(swept):
    earlier = presentation.value_over_settings(swept, "norm", entry="fc1", rows=TRAINED_DEPTH, columns=LR_SETTING,
                                               at=10, fixed={"probe.depth": 1})
    assert earlier.entry == "fc1" and earlier.cells.row_labels == ("1", "2")
    assert grid(earlier)[0][0] == pytest.approx(2 * acc(10, 1, 1, 0.1, 1.5))


@pytest.mark.parametrize("asked, why", [
    ({"rows": "width", "columns": "probe.depth"}, "the analyses do not differ in 'width'; they differ in: "),
    ({"rows": LR_SETTING, "columns": LR_SETTING}, "lay another setting across the columns"),
    ({"rows": LR_SETTING, "columns": "probe.depth", "fixed": {LR_SETTING: 0.1}}, "is not also held at one value"),
    ({"rows": LR_SETTING, "columns": "probe.depth", "at": 15}, "no analysis of acc is at 15 along training (iteration); "
                                                               "they are at: 10, 20"),
    ({"rows": LR_SETTING, "columns": "probe.depth", "fixed": {TRAINED_DEPTH: 3}},
     "no analysis has a value of acc at 20 along training (iteration) with training probe.depth=3"),
])
def test_what_cannot_be_laid_out_over_two_settings_is_refused_saying_why(swept, asked, why):
    with pytest.raises(PresentationError) as refused:
        presentation.value_over_settings(swept, "acc", **asked)
    assert why in str(refused.value)


def test_a_quantity_with_an_axis_is_laid_out_one_entry_at_a_time(swept):
    with pytest.raises(PresentationError, match="norm has a value per layer: name the one entry"):
        presentation.value_over_settings(swept, "norm", rows=LR_SETTING, columns="probe.depth")
    with pytest.raises(PresentationError, match="no entries to choose from"):
        presentation.value_over_settings(swept, "acc", rows=LR_SETTING, columns="probe.depth", entry="fc1")
