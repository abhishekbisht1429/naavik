"""Curves of sessions that have TensorBoard files: presented as reports show them (those files'
points for a tag they have), read on from the events for a tag only the events have."""

from __future__ import annotations

import pytest

pytest.importorskip("tensorboard")

from naavik import events, presentation  # noqa: E402
from naavik.components.builtin.observability import SessionMetrics  # noqa: E402
from naavik.reporting import discover_sessions, summarize_sessions  # noqa: E402
from naavik.reporting.curves import session_curves  # noqa: E402
from naavik.session.session_events import SESSION_EVENTS_FILE  # noqa: E402
from tests.reporting.helpers import config, losses, write_attempt, write_session  # noqa: E402


def compared(root):
    return summarize_sessions(discover_sessions(str(root)), ["loss"]), presentation.Selection(directories=(str(root),))


def record(session_dir, values, tag="acc"):
    with events.EventWriter(events.FileStore(session_dir / SESSION_EVENTS_FILE)) as writer:
        for iteration, value in values:
            writer.emit(SessionMetrics(iteration=iteration, values={tag: value}))


def test_a_tag_of_tensorboard_files_is_presented_as_reports_show_it(tmp_path):
    for name, seed, values in (("a1", 1, (4.0, 2.0, 1.0)), ("a2", 2, (6.0, 4.0))):
        write_session(tmp_path / name, losses(*values), config(seed=seed, sessions_dir=str(tmp_path / name)))
    summary, sessions = compared(tmp_path)
    shown = presentation.curves(sessions, "loss")
    theirs = session_curves(summary, ["loss"])
    lines = {line.session_id: line for line in shown.lines}
    for curve in theirs.sessions:
        assert [(bucket.start, bucket.last_value) for bucket in lines[curve.session_id].buckets] == \
            [(point.step, point.value) for point in curve.points]
    (band,), (their_band,) = shown.bands, theirs.bands
    assert [(bucket.start, bucket.seeds, bucket.missing, bucket.mean) for bucket in band.buckets] == \
        [(point.step, point.stats.n, point.stats.missing, point.stats.mean) for point in their_band.points]

    nothing = presentation.curves_update(sessions, "loss", shown.cursor)          # nothing written since
    assert (nothing.reset, nothing.lines) == (False, ())
    session_dir = next((tmp_path / "a1").glob("session_*"))
    write_attempt(session_dir, losses(0.5, start=4), wall_time=2000.0)            # a resume writes more
    _, sessions = compared(tmp_path)
    grown = presentation.curves_update(sessions, "loss", shown.cursor)
    assert grown.reset and [bucket.start for bucket in grown.curves.lines[0].buckets] == [1, 2, 3, 4]


def test_beside_tensorboard_files_a_tag_only_the_events_have_is_read_on_from_them(tmp_path):
    session_dir = write_session(tmp_path / "a", losses(4.0, 2.0), config(sessions_dir=str(tmp_path / "a")))
    record(session_dir, [(1, 0.1), (2, 0.2)])
    record(session_dir, [(1, 9.0), (2, 8.0)], tag="loss")                       # the files' points win, as in reports
    _, sessions = compared(tmp_path)
    assert [bucket.mean for bucket in presentation.curves(sessions, "loss").lines[0].buckets] == [4.0, 2.0]
    shown = presentation.curves(sessions, "acc")
    record(session_dir, [(3, 0.3)])
    _, sessions = compared(tmp_path)
    update = presentation.curves_update(sessions, "acc", shown.cursor)
    assert not update.reset and [bucket.start for bucket in update.lines[0].buckets] == [3]
    assert presentation.apply_update(shown, update) == presentation.curves(sessions, "acc")
    assert presentation.curves(sessions, "nothing").notes == ("nothing is written by no session",)
