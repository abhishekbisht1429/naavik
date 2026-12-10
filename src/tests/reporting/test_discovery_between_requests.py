"""Discovering the same directory again, as a process that serves many
requests does: what changed between them is what it finds."""

import os
import shutil

from naavik.reporting.sessions import discover_sessions


def session(root, name, lr, *, times=None):
    directory = root / f"session_{name}"
    directory.mkdir(parents=True, exist_ok=True)
    config = directory / "config.yaml"
    config.write_text(f"optimizer:\n  lr: {lr}\n", encoding="utf-8")
    if times is not None:
        os.utime(config, ns=times)
    return directory


def found(root):
    return {record.session_id: record.config for record in discover_sessions(str(root)).sessions}


def test_a_session_changed_added_or_removed_between_discoveries_is_found_as_it_is_now(tmp_path):
    session(tmp_path, "a", 0.1, times=(1_000_000_000, 1_000_000_000))
    removed = session(tmp_path, "b", 0.2)
    first = found(tmp_path)
    assert first == {"session_a": {"optimizer": {"lr": 0.1}}, "session_b": {"optimizer": {"lr": 0.2}}}
    first["session_a"]["optimizer"]["lr"] = "changed by a caller"
    session(tmp_path, "a", 0.3, times=(2_000_000_000, 2_000_000_000))
    shutil.rmtree(removed)
    session(tmp_path, "c", 0.4)
    assert found(tmp_path) == {"session_a": {"optimizer": {"lr": 0.3}}, "session_c": {"optimizer": {"lr": 0.4}}}


def test_a_config_that_cannot_be_read_is_said_every_time(tmp_path):
    directory = session(tmp_path, "a", 0.1)
    (directory / "config.yaml").write_text("optimizer: [unclosed\n", encoding="utf-8")
    for _ in range(2):
        record, = discover_sessions(str(tmp_path)).sessions
        assert record.config is None
        assert any(problem.startswith("config.yaml cannot be read") for problem in record.problems)


def test_metrics_recorded_and_an_extension_added_between_discoveries_are_found(tmp_path):
    from naavik import events
    from naavik.components.builtin.observability import SessionMetrics
    from naavik.session.session_events import SESSION_EVENTS_FILE

    directory = session(tmp_path, "a", 0.1)
    store = events.FileStore(directory / SESSION_EVENTS_FILE)
    with events.EventWriter(store) as writer:
        writer.emit(SessionMetrics(iteration=1, values={"acc": 0.5}))
    record, = discover_sessions(str(tmp_path)).sessions
    assert [point.value for point in record.scalars["acc"]] == [0.5] and record.extensions == 0
    record.scalars["acc"].clear()                                # a caller's copy: nothing kept changes
    with events.EventWriter(store) as writer:
        writer.emit(SessionMetrics(iteration=2, values={"acc": 0.75}))
    (directory / "config_extension_1.yaml").write_text("optimizer:\n  lr: 0.2\n", encoding="utf-8")
    record, = discover_sessions(str(tmp_path)).sessions
    assert [point.value for point in record.scalars["acc"]] == [0.5, 0.75] and record.extensions == 1


def test_a_caller_that_reads_the_stores_itself_is_given_sessions_without_their_metrics(tmp_path):
    from naavik import events
    from naavik.components.builtin.observability import SessionMetrics
    from naavik.session.session_events import SESSION_EVENTS_FILE

    directory = session(tmp_path, "a", 0.1)
    with events.EventWriter(events.FileStore(directory / SESSION_EVENTS_FILE)) as writer:
        writer.emit(SessionMetrics(iteration=1, values={"acc": 0.5}))
    without, = discover_sessions(str(tmp_path), metrics_from_events=False).sessions
    assert without.scalars == {} and without.config == {"optimizer": {"lr": 0.1}}
    assert not any("event files" in problem for problem in without.problems)
    # Asked both ways, each is given as asked.
    with_them, = discover_sessions(str(tmp_path)).sessions
    assert [point.value for point in with_them.scalars["acc"]] == [0.5]
    assert discover_sessions(str(tmp_path), metrics_from_events=False).sessions[0].scalars == {}
