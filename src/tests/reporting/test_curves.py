"""A summary's metric curves as data: each session's points of a tag, each
seed group's band, long curves reduced keeping their extremes."""

from __future__ import annotations

import math

import pytest

from naavik.reporting import ReportError, discover_sessions, summarize_sessions
from naavik.reporting.curves import session_curves

from .helpers import config, losses, write_attempt, write_session


def sessions(root, runs):
    """`runs`: {name: (lr, seed, {tag: [(step, value)]})}."""
    for name, (lr, seed, scalars) in runs.items():
        write_session(root / name, scalars, config(lr=lr, seed=seed, sessions_dir=str(root / name)))
    return root


def curves_of(root, tags=("loss",), **options):
    summary = summarize_sessions(discover_sessions(str(root)), ["loss"],
                                 group_by_seed=options.pop("group_by_seed", True))
    return summary, session_curves(summary, tags, **options)


def test_each_session_has_its_curve_and_each_seed_group_its_band(tmp_path):
    root = sessions(tmp_path, {
        "a1": (0.5, 1, losses(4.0, 2.0, 1.0)), "a2": (0.5, 2, losses(6.0, 4.0)),
        "b1": (0.1, 1, losses(5.0, 3.0, 2.0)),
    })
    summary, curves = curves_of(root)
    by_id = {curve.session_id.split("/")[0]: curve for curve in curves.sessions}
    assert [(point.step, point.value) for point in by_id["a1"].points] == [(1, 4.0), (2, 2.0), (3, 1.0)]
    assert all(curve.reduced_from is None and curve.nonfinite == 0 for curve in curves.sessions)
    group_a = next(group.name for group in summary.groups if by_id["a1"].session_id in group.members)
    (band,) = [band for band in curves.bands if band.group == group_a]
    assert [(p.step, p.stats.mean, p.stats.n, p.stats.missing) for p in band.points] == \
        [(1, 5.0, 2, 0), (2, 3.0, 2, 0), (3, 1.0, 1, 1)]
    assert band.points[0].stats.std == pytest.approx(math.sqrt(2.0))
    assert band.points[2].stats.std is None and curves.problems == []


def test_a_resumed_step_has_its_later_value(tmp_path):
    session = write_session(tmp_path / "r", losses(4.0, 3.0, 2.0), config(sessions_dir=str(tmp_path / "r")))
    write_attempt(session.parent / session.name, losses(2.5, 1.5, start=3), wall_time=2000.0)
    _, curves = curves_of(tmp_path, group_by_seed=False)
    (curve,) = curves.sessions
    assert [(point.step, point.value) for point in curve.points] == [(1, 4.0), (2, 3.0), (3, 2.5), (4, 1.5)]
    assert curves.bands == []


def test_a_value_that_is_not_finite_is_left_out_and_counted(tmp_path):
    root = sessions(tmp_path, {"a1": (0.5, 1, losses(4.0, math.nan, 1.0)), "a2": (0.5, 2, losses(2.0, 2.0, 3.0))})
    _, curves = curves_of(root)
    a1 = next(curve for curve in curves.sessions if curve.session_id.startswith("a1/"))
    assert [point.step for point in a1.points] == [1, 3] and a1.nonfinite == 1
    (band,) = curves.bands
    middle = band.points[1].stats
    assert (middle.mean, middle.n, middle.nonfinite) == (2.0, 1, 1)


def test_a_long_curve_is_reduced_keeping_its_ends_and_extremes(tmp_path):
    values = [1.0] * 1000
    values[517], values[800] = 50.0, -50.0
    root = sessions(tmp_path, {"a1": (0.5, 1, losses(*values)), "a2": (0.5, 2, losses(*values))})
    _, curves = curves_of(root, max_points=40)
    curve = curves.sessions[0]
    steps = [point.step for point in curve.points]
    assert curve.reduced_from == 1000 and len(steps) <= 40 and steps == sorted(steps)
    assert steps[0] == 1 and steps[-1] == 1000 and {518, 801} <= set(steps)
    (band,) = curves.bands
    assert band.reduced_from == 1000 and len(band.points) <= 40
    assert {518, 801} <= {point.step for point in band.points}


def test_a_tag_a_session_did_not_write_is_a_problem(tmp_path):
    root = sessions(tmp_path, {"a1": (0.5, 1, {"loss": [(1, 1.0)], "acc": [(1, 0.5)]}),
                               "b1": (0.1, 1, losses(2.0))})
    _, curves = curves_of(root, tags=("acc", "nothing"))
    assert [curve.session_id.split("/")[0] for curve in curves.sessions] == ["a1"]
    (missing, nowhere) = curves.problems
    assert missing.startswith("b1/") and missing.endswith(": acc is not written by this session")
    assert nowhere == "nothing is written by no session"


@pytest.mark.parametrize("tags, options, message", [
    ((), {}, "name the tag"),
    (("loss",), {"max_points": 3}, "at least 4"),
    (("loss",), {"max_points": True}, "at least 4"),
])
def test_curves_it_cannot_give_are_refused(tmp_path, tags, options, message):
    root = sessions(tmp_path, {"a1": (0.5, 1, losses(1.0))})
    with pytest.raises(ReportError, match=message):
        curves_of(root, tags=tags, **options)


def test_a_band_reduced_over_steps_without_a_finite_value_keeps_their_ends(tmp_path):
    # 100 steps in at most 2 buckets: steps 1-64 and 65-128 (a bucket is a range of steps, of a width
    # that is a power of two). Nothing in the first is finite.
    values = [math.nan] * 64 + [float(step) for step in range(36)]
    root = sessions(tmp_path, {"a1": (0.5, 1, losses(*values)), "a2": (0.5, 2, losses(*values))})
    _, curves = curves_of(root, max_points=8)
    (band,) = curves.bands
    first_bucket = [point for point in band.points if point.step <= 64]
    assert [point.step for point in first_bucket] == [1, 64]
    assert all(point.stats.mean is None and point.stats.nonfinite == 2 for point in first_bucket)
    assert [point.step for point in band.points if point.step > 64] == [65, 100]      # its first and lowest, last and highest


def test_a_curve_is_reduced_by_ranges_of_steps_whatever_was_recorded_in_them(tmp_path):
    # Dense at first (steps 1-200), then one point every 100 steps up to 1000: 208 points.
    dense = [(step, 1.0) for step in range(1, 201)]
    sparse = [(step, 2.0) for step in range(300, 1001, 100)]
    spike = [(step, 50.0 if step == 150 else value) for step, value in dense]
    root = sessions(tmp_path, {"a1": (0.5, 1, {"loss": spike + sparse})})
    _, curves = curves_of(root, max_points=16, group_by_seed=False)
    (curve,) = curves.sessions
    steps = [point.step for point in curve.points]
    # At most 4 buckets of 256 steps: 1-256, 257-512, 513-768, 769-1024. Each keeps its ends and extremes.
    assert curve.reduced_from == 208 and steps == [1, 150, 200, 300, 500, 600, 700, 800, 1000]
    assert max(point.value for point in curve.points) == 50.0                         # the spike stays where it was
