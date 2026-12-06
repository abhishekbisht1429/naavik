"""A session's metrics read from its events (`metrics_recorder`), alone or
beside TensorBoard files: tags named as `tensorboard_summaries` names them,
a resume's points replacing the earlier ones, nothing taken silently."""

from __future__ import annotations

import math

import yaml

from naavik import events
from naavik.components.builtin.observability import SessionMetrics
from naavik.reporting import discover_sessions, summarize_sessions
from naavik.session.session_events import SESSION_EVENTS_FILE
from tests.reporting.helpers import SESSION, config, write_session


def _session_dir(root):
    session_dir = root / SESSION
    session_dir.mkdir(parents=True, exist_ok=True)
    (session_dir / "config.yaml").write_text(yaml.safe_dump(config()), encoding="utf-8")
    return session_dir


def _record(session_dir, *recorded: SessionMetrics):
    """One launch of the session (one writer) emitting `recorded`."""
    with events.EventWriter(events.FileStore(session_dir / SESSION_EVENTS_FILE)) as writer:
        for metrics in recorded:
            writer.emit(metrics)


def _metrics(iteration, loss, **more):
    return SessionMetrics(iteration=iteration, max_iterations=30, lrs=(0.1, 0.01), grad_norm=2.0, loss=loss,
                          completed_steps=iteration, **more)


def _only_session(root):
    discovery = discover_sessions(root)
    assert len(discovery.sessions) == 1
    return discovery.sessions[0]


def test_a_session_recording_only_events_is_reported_by_the_tensorboard_tags(tmp_path):
    session_dir = _session_dir(tmp_path)
    _record(session_dir, _metrics(1, 3.0, values={"val/acc": 0.5}), _metrics(10, 2.0, values={"val/acc": 0.7}))

    session = _only_session(tmp_path)
    assert sorted(session.scalars) == ["optimizer/completed_steps", "optimizer/grad_norm", "optimizer/last_loss",
                                       "optimizer/lr/group_0", "optimizer/lr/group_1", "val/acc"]
    assert [(point.step, point.value) for point in session.scalars["optimizer/last_loss"]] == [(1, 3.0), (10, 2.0)]
    assert [point.value for point in session.scalars["val/acc"]] == [0.5, 0.7]
    assert session.problems == []
    assert [attempt.path for attempt in session.attempts] == [SESSION_EVENTS_FILE]

    summary = summarize_sessions(discover_sessions(tmp_path), ["val/acc:max"])
    assert summary.sessions[0].metrics["val/acc"].best == 0.7


def test_a_resume_records_again_the_steps_after_its_checkpoint_and_its_values_are_kept(tmp_path):
    session_dir = _session_dir(tmp_path)
    _record(session_dir, _metrics(1, 3.0), _metrics(10, 2.0), _metrics(20, 1.5))
    _record(session_dir, _metrics(20, 1.4), _metrics(30, 1.0))           # resumed from iteration 10

    session = _only_session(tmp_path)
    assert [(point.step, point.value) for point in session.scalars["optimizer/last_loss"]] == [
        (1, 3.0), (10, 2.0), (20, 1.4), (30, 1.0)]
    assert session.rewritten["optimizer/last_loss"] == 1
    assert len(session.attempts) == 2


def test_a_value_recorded_twice_at_one_step_by_one_launch_is_said(tmp_path):
    session_dir = _session_dir(tmp_path)
    _record(session_dir, _metrics(1, 3.0), _metrics(1, 2.5))

    session = _only_session(tmp_path)
    assert session.scalars["optimizer/last_loss"][-1].value == 2.5
    assert any("optimizer/last_loss is recorded twice at step 1" in problem for problem in session.problems)


def test_values_that_are_not_finite_are_kept_and_said(tmp_path):
    session_dir = _session_dir(tmp_path)
    _record(session_dir, _metrics(1, math.nan, values={"x": math.inf}), _metrics(2, 1.0, values={"x": -math.inf}))

    session = _only_session(tmp_path)
    assert math.isnan(session.scalars["optimizer/last_loss"][0].value)
    assert [point.value for point in session.scalars["x"]] == [math.inf, -math.inf]
    assert "x: 2 non-finite value(s) (nan/inf)" in session.problems


def test_beside_tensorboard_files_their_tags_are_kept_and_only_the_events_new_tags_are_added_and_said(tmp_path):
    write_session(tmp_path, {"optimizer/last_loss": [(1, 3.0), (2, 2.5), (3, 2.0)]}, config())
    _record(tmp_path / SESSION, _metrics(1, 9.0, values={"val/acc": 0.5}), _metrics(3, 9.0, values={"val/acc": 0.6}))

    session = _only_session(tmp_path)
    assert [point.value for point in session.scalars["optimizer/last_loss"]] == [3.0, 2.5, 2.0]   # the files'
    assert [point.value for point in session.scalars["val/acc"]] == [0.5, 0.6]
    [said] = [problem for problem in session.problems if problem.startswith(f"from its {SESSION_EVENTS_FILE}")]
    assert "val/acc" in said and "optimizer/last_loss" not in said


def test_a_damaged_event_is_left_out_and_said(tmp_path):
    session_dir = _session_dir(tmp_path)
    _record(session_dir, _metrics(1, 3.0), _metrics(2, 2.0))
    lines = (session_dir / SESSION_EVENTS_FILE).read_bytes().split(b"\n")
    lines[2] = lines[2][:10]                  # the second metrics event (after writer.opened), cut
    (session_dir / SESSION_EVENTS_FILE).write_bytes(b"\n".join(lines))

    session = _only_session(tmp_path)
    assert [point.step for point in session.scalars["optimizer/last_loss"]] == [1]
    assert any(problem.startswith(f"{SESSION_EVENTS_FILE}: skipping the corrupt event") for problem in session.problems)


def test_a_session_with_neither_events_nor_tensorboard_files_has_no_metrics(tmp_path):
    _session_dir(tmp_path)
    session = _only_session(tmp_path)
    assert session.scalars == {}
    assert "no TensorBoard event files" in session.problems


def test_a_session_read_again_has_the_metrics_recorded_since(tmp_path):
    session_dir = _session_dir(tmp_path)
    _record(session_dir, _metrics(1, 3.0))
    assert [point.step for point in _only_session(tmp_path).scalars["optimizer/last_loss"]] == [1]

    _record(session_dir, _metrics(2, 2.0), _metrics(3, 1.0))          # a resume, appended
    session = _only_session(tmp_path)
    assert [(point.step, point.value) for point in session.scalars["optimizer/last_loss"]] == [
        (1, 3.0), (2, 2.0), (3, 1.0)]
    assert session.problems == []


def test_a_replaced_event_file_is_read_again_from_its_start(tmp_path):
    session_dir = _session_dir(tmp_path)
    _record(session_dir, _metrics(1, 3.0), _metrics(2, 2.0))
    _only_session(tmp_path)

    other = tmp_path / "other"
    other.mkdir()
    _record(other, _metrics(5, 0.5))
    (other / SESSION_EVENTS_FILE).replace(session_dir / SESSION_EVENTS_FILE)   # e.g. fetched again
    assert [(point.step, point.value) for point in _only_session(tmp_path).scalars["optimizer/last_loss"]] == [(5, 0.5)]


def test_a_damaged_event_is_still_said_when_the_session_is_read_again(tmp_path):
    session_dir = _session_dir(tmp_path)
    _record(session_dir, _metrics(1, 3.0), _metrics(2, 2.0))
    lines = (session_dir / SESSION_EVENTS_FILE).read_bytes().split(b"\n")
    lines[2] = lines[2][:10]
    (session_dir / SESSION_EVENTS_FILE).write_bytes(b"\n".join(lines))
    _only_session(tmp_path)

    session = _only_session(tmp_path)
    assert [point.step for point in session.scalars["optimizer/last_loss"]] == [1]
    assert sum(problem.startswith(f"{SESSION_EVENTS_FILE}: skipping the corrupt event")
               for problem in session.problems) == 1
