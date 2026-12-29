"""`presentation.across`: one value per session against a setting the sessions differ in. Sessions
that differ only in their seed are one line and count once each at their x."""

from __future__ import annotations

import json
import math

import pytest
import yaml

from naavik import events, presentation
from naavik.components.builtin.observability import SessionMetrics
from naavik.presentation import PresentationError, Selection
from naavik.session.session_events import SESSION_EVENTS_FILE

LR, MOMENTUM = "optimizer.optimizer.kwargs.lr", "optimizer.optimizer.kwargs.momentum"


def written(root, name, lr, seed, momentum, values, tag="acc"):
    directory = root / name / "session_20261031_120000"
    directory.mkdir(parents=True)
    config = {"session_config": {"rng_seed": seed, "sessions_dir": str(root / name), "max_iterations": 10,
                                 "components_package": "my_project.components"},
              "optimizer": {"optimizer": {"kind": "sgd", "kwargs": {"lr": lr, "momentum": momentum}}}}
    (directory / "config.yaml").write_text(yaml.safe_dump(config), encoding="utf-8")
    with events.EventWriter(events.FileStore(directory / SESSION_EVENTS_FILE)) as writer:
        for iteration, value in enumerate(values, start=1):
            writer.emit(SessionMetrics(iteration=iteration, values={tag: value}))


@pytest.fixture
def sweep(tmp_path):
    written(tmp_path, "a1", 0.1, 1, 0.0, [0.2, 0.4])
    written(tmp_path, "a2", 0.1, 2, 0.0, [0.3, 0.8])
    written(tmp_path, "b1", 0.5, 1, 0.0, [0.5, 0.9])
    written(tmp_path, "c1", 0.1, 1, 0.9, [0.1, 0.7])
    written(tmp_path, "c2", 0.5, 1, 0.9, [0.9, 0.3])
    return tmp_path


def test_each_session_counts_once_at_its_x_on_the_line_of_its_other_settings(sweep):
    selection = Selection(directories=(str(sweep),))
    shown = presentation.across(selection, "acc", LR)
    assert (shown.quantity, shown.field, shown.x, shown.notes) == ("acc", "last", LR, ())
    plain, with_momentum = shown.lines
    assert (plain.name, plain.settings) == (f"{MOMENTUM}=0.0", {MOMENTUM: 0.0})
    low, high = plain.points
    assert (low.x, low.sessions, low.mean, low.low, low.high) == (0.1, 2, pytest.approx(0.6), 0.4, 0.8)
    assert low.deviation == pytest.approx(math.sqrt(0.08))
    assert (high.x, high.sessions, high.mean, high.deviation) == (0.5, 1, 0.9, None)
    assert [(point.x, point.mean) for point in with_momentum.points] == [(0.1, 0.7), (0.5, 0.3)]
    best = presentation.across(selection, "acc", LR, field="best", best="max")
    assert [point.mean for point in best.lines[1].points] == [0.7, 0.9]
    assert [point.mean for point in presentation.across(selection, "acc", LR, field="best", best="min").lines[1].points] == [0.1, 0.3]
    mean = presentation.across(selection, "acc", LR, field="mean_last_n", last_n=2)
    assert mean.lines[0].points[1].mean == pytest.approx(0.7)
    assert presentation.Across.from_json(json.loads(json.dumps(shown.as_json()))) == shown

    ungrouped = presentation.across(Selection(directories=(str(sweep),), seed_groups=False), "acc", LR)
    assert len(ungrouped.lines) == 3                           # a seed is a setting then: a line of its own


def test_with_no_other_setting_the_line_is_named_by_the_quantity(tmp_path):
    written(tmp_path, "a", 0.1, 1, 0.0, [0.2])
    written(tmp_path, "b", 0.5, 1, 0.0, [0.6])
    (line,) = presentation.across(Selection(directories=(str(tmp_path),)), "acc", LR).lines
    assert (line.name, line.settings, [point.x for point in line.points]) == ("acc", {}, [0.1, 0.5])


def test_what_has_no_value_or_no_number_for_x_is_left_out_and_said(sweep):
    written(sweep, "other", 0.5, 3, 0.0, [1.0], tag="loss")
    written(sweep, "auto", "auto", 1, 0.0, [0.5])
    written(sweep, "broken", 0.1, 3, 0.0, [0.5, math.nan])
    shown = presentation.across(Selection(directories=(str(sweep),)), "acc", LR)
    assert sum(point.sessions for line in shown.lines for point in line.points) == 5
    said = " | ".join(shown.notes)
    assert "no number for optimizer.optimizer.kwargs.lr ('auto'), left out" in said
    assert "no last of acc: other/" in said and "last of acc is not finite, left out: broken/" in said


def test_the_mean_of_all_of_a_sessions_values_is_a_value_it_can_be_placed_by(sweep):
    """For a session whose iterations are samples, not time (an analysis going through its data)."""
    selection = Selection(directories=(str(sweep),))
    shown = presentation.across(selection, "acc", LR, field="mean")
    assert shown.field == "mean" and shown.notes == ()
    assert [(point.x, point.sessions, point.mean) for point in shown.lines[0].points] == [
        (0.1, 2, pytest.approx((0.3 + 0.55) / 2)), (0.5, 1, pytest.approx(0.7))]      # a1 0.3 and a2 0.55; b1 0.7
    assert presentation.Across.from_json(json.loads(json.dumps(shown.as_json()))) == shown
    # It is of the finite values; a session with none has no mean to place.
    written(sweep, "partly", 0.5, 3, 0.0, [0.5, math.nan])
    written(sweep, "blank", 0.5, 4, 0.0, [math.nan, math.inf])
    again = presentation.across(selection, "acc", LR, field="mean")
    at_half = again.lines[0].points[1]
    assert (at_half.sessions, at_half.mean) == (2, pytest.approx(0.6))                 # b1 0.7 and partly 0.5
    assert "mean of acc is not finite, left out: blank/" in " | ".join(again.notes)


def test_a_mean_is_of_the_finite_values_and_says_how_many_it_left_out(tmp_path):
    written(tmp_path, "a", 0.1, 1, 0.0, [0.2, math.nan, 0.6, 1.0])
    written(tmp_path, "b", 0.5, 1, 0.0, [0.5, 0.7, 0.9, math.inf])
    written(tmp_path, "c", 0.9, 1, 0.0, [math.nan, math.nan])
    selection = Selection(directories=(str(tmp_path),))
    # The last three of a: NaN, 0.6, 1.0: their mean is of the two numbers, and the NaN is said.
    last = presentation.across(selection, "acc", LR, field="mean_last_n", last_n=3)
    assert [(point.x, point.mean) for point in last.lines[0].points] == [(0.1, pytest.approx(0.8)), (0.5, pytest.approx(0.8))]
    assert last.notes == ("a/session_20261031_120000: 1 values not finite left out of its mean",
                          "b/session_20261031_120000: 1 values not finite left out of its mean",
                          "mean_last_n of acc is not finite, left out: c/session_20261031_120000")
    whole = presentation.across(selection, "acc", LR, field="mean")
    assert [point.mean for point in whole.lines[0].points] == [pytest.approx(0.6), pytest.approx(0.7)]
    # The last value itself is what it is: a session whose last value is not a number is left out.
    assert presentation.across(selection, "acc", LR).notes == (
        "last of acc is not finite, left out: b/session_20261031_120000, c/session_20261031_120000",)


def test_what_cannot_be_placed_across_is_refused_with_why(sweep):
    selection = Selection(directories=(str(sweep),))
    for asked, why in ((dict(x="depth"), "'depth' is not a setting the sessions differ in; they differ in: "),
                       (dict(x=LR, field="best"), "which way is best"),
                       (dict(x=LR, field="median"), "one of last, best, mean_last_n, mean; got 'median'"),
                       (dict(x=LR, field="mean_last_n"), "needs how many: last_n")):
        with pytest.raises(PresentationError, match=why):
            presentation.across(selection, "acc", **asked)
    with pytest.raises(PresentationError, match="no session writes the tag 'nothing'"):
        presentation.across(selection, "nothing", LR)
    with pytest.raises(ValueError, match="not an across presentation"):
        presentation.Across.from_json({"quantity": "acc"})
