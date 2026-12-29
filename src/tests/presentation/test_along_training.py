"""Analyses placed along training (`along`): at their checkpoint's training
iteration, or at its share of their run's training, so that runs of
different lengths line up; a run whose length was not recorded is left out
of the share and said; many shares are put into equal parts of training."""

from __future__ import annotations

import json
import math

import pytest

from naavik import presentation
from naavik.presentation import PLACE_ALONG_TRAINING as PLACE
from naavik.presentation import AnalysisChart, AnalysisValues, PresentationError, Selection
from tests.presentation.test_analyses import analysis, through


def long(root, index, total):
    """Says, as the analysis's task's source would, how long its training was."""
    record = root / "tasks" / "eval" / "probe" / f"{index:03d}" / "record.json"
    said = json.loads(record.read_text())
    said["source"]["total_iterations"] = total
    record.write_text(json.dumps(said))


@pytest.fixture
def lengths(tmp_path):
    """Two runs analysed at 10 and 20: lr=0.1 trained 20 iterations; lr=0.5 40, analysed at 40 too, its
    first checkpoint's manifest saying 20 (it was extended). `acc` is the checkpoint, `norm` a family."""
    index = 0
    for lr, checkpoints, totals in ((0.1, (10, 20), (20, 20)), (0.5, (10, 20, 40), (20, 40, 40))):
        for checkpoint, total in zip(checkpoints, totals):
            analysis(tmp_path, index, lr=lr, seed=1, checkpoint=checkpoint, declared={"norm": {"family": "layer"}},
                     values=[{"acc": checkpoint, "norm/fc1": checkpoint * lr}])
            long(tmp_path, index, total)
            index += 1
    return Selection(directories=(str(tmp_path),))


def points(chart):
    """Each series' points of a chart through training: (where along it, the mean there)."""
    return {each.name: [(point.at[0], point.measures[0].mean) for point in each.points] for each in chart.series}


def test_by_share_of_training_runs_of_different_lengths_line_up(lengths):
    by_iteration = through(lengths, "acc")
    assert by_iteration.along == "iteration"
    assert [x for line in points(by_iteration).values() for x, _ in line] == [10, 20, 10, 20, 40]
    by_share = through(lengths, "acc", along="share")
    assert by_share.along == "share" and not any("share" in note for note in by_share.notes)
    # An extended run's length is the largest its checkpoints say.
    assert sorted(points(by_share).values()) == [[(0.25, 10), (0.5, 20), (1.0, 40)], [(0.5, 10), (1.0, 20)]]


def test_every_presentation_is_placed_as_asked(lengths):
    values = presentation.analysis_values(lengths, "acc", along="share")
    assert sorted((cell.checkpoint, cell.at) for cell in values.cells) == [(10, 0.25), (10, 0.5), (20, 0.5), (20, 1.0), (40, 1.0)]
    assert values.along == "share" and AnalysisValues.from_json(values.as_json()) == values
    assert {cell.at for cell in presentation.analysis_values(lengths, "acc").cells} == {10, 20, 40}

    grid = through(lengths, "norm", "layer", along="share")
    assert grid.along == "share" and AnalysisChart.from_json(json.loads(json.dumps(grid.as_json()))) == grid
    assert sorted(points(grid).values()) == [[(0.25, 5.0), (0.5, 10.0), (1.0, 20.0)], [(0.5, 1.0), (1.0, 2.0)]]

    moved = through(lengths, "acc", change="previous", along="share")
    assert moved.along == "share" and {each.name: each.values for each in moved.coordinates}[PLACE] == (0.5, 1.0)
    assert sorted(points(moved).values()) == [[(0.5, 10), (1.0, 20)], [(1.0, 10)]]


def test_the_runs_analysed_say_how_long_they_trained(lengths):
    runs = presentation.analysis_quantities(lengths).runs
    assert sorted((run.settings["optimizer:optimizer.kwargs.lr"], run.total_iterations) for run in runs) == [(0.1, 20), (0.5, 40)]


def test_a_run_whose_length_was_not_recorded_is_left_out_of_the_share_and_said(tmp_path):
    analysis(tmp_path, 0, lr=0.1, seed=1, checkpoint=10, values=[{"acc": 1.0}])
    long(tmp_path, 0, 20)
    analysis(tmp_path, 1, lr=0.5, seed=1, checkpoint=10, values=[{"acc": 2.0}])   # planned before lengths were recorded
    selection = Selection(directories=(str(tmp_path),))
    shown = through(selection, "acc", along="share")
    assert [point.at[0] for line in shown.series for point in line.points] == [0.5]
    (note,) = (note for note in shown.notes if "share" in note)
    assert "cpu/sweep/002" in note and "left out of the share of training" in note
    assert len(through(selection, "acc").series) == 2                              # by iteration: both
    assert {run.total_iterations for run in presentation.analysis_quantities(selection).runs} == {20, None}


def test_placing_by_share_needs_a_length_and_a_known_way_to_place(tmp_path):
    analysis(tmp_path, 0, lr=0.1, seed=1, checkpoint=10, values=[{"acc": 1.0}])
    selection = Selection(directories=(str(tmp_path),))
    with pytest.raises(PresentationError, match="no analysed run says how long its training was"):
        presentation.analysis_values(selection, "acc", along="share")
    with pytest.raises(PresentationError, match="placed along training by one of iteration, share; got 'epoch'"):
        through(selection, "acc", along="epoch")


def test_many_shares_are_put_in_equal_parts_of_training_a_runs_latest_standing_for_it(tmp_path):
    for index, checkpoint in enumerate(range(1, 46)):                       # 45 shares of a run of 45
        analysis(tmp_path, index, lr=0.1, seed=1, checkpoint=checkpoint, values=[{"acc": checkpoint}])
        long(tmp_path, index, 45)
    shown = through(Selection(directories=(str(tmp_path),)), "acc", along="share")
    (line,) = points(shown).values()
    assert [x for x, _ in line] == [part / 20 for part in range(1, 21)]
    # Each part's latest checkpoint: the last whose share is at most the part's end.
    assert [mean for _, mean in line] == [math.floor(part * 45 / 20) for part in range(1, 21)]
    (note,) = (note for note in shown.notes if "equal parts" in note)
    assert note.startswith("45 places along training, put in 20 equal parts of it; where a run has more than one")


def test_many_runs_left_out_are_said_by_a_few_and_how_many_more(tmp_path):
    index = 0
    for depth in (None, 1):
        for lr in (0.1, 0.5):
            for seed in (1, 2):
                analysis(tmp_path, index, lr=lr, seed=seed, checkpoint=10, trained_depth=depth, values=[{"acc": 1.0}])
                index += 1
    long(tmp_path, 0, 20)                                         # one of eight runs says its length
    (note,) = (note for note in through(Selection(directories=(str(tmp_path),)), "acc", along="share").notes if "share" in note)
    assert " and 2 more (analysed before it was)" in note
