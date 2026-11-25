"""A run's record is its launch events: an ordinary event store any reader of
`naavik.events` reads; runs recorded before it are still read."""

from __future__ import annotations

import json
import os
import socket

import pytest

from naavik import events
from naavik.launcher.remote.runtime import process_start_time
from naavik.runs.ids import new_run_id
from naavik.runs.registry import RunWriter, launch_event_store, list_runs, read_run


def record(**changes):
    data = {"run_id": new_run_id(), "host": socket.gethostname(), "pid": os.getpid(),
            "process_start_time": process_start_time(os.getpid()),
            "launch": {"operation": "config"}}
    data.update(changes)
    return data


def test_a_run_is_an_event_log_that_closes_with_the_launch_status(tmp_path):
    writer = RunWriter.create(tmp_path, record(note="x"))
    writer.event("session", index=0, type="training", session_dir="/s", config_sha256="abc")
    writer.event("finished", status="failed", error="boom", last_iteration=[4])

    snapshot = events.EventReader(launch_event_store(writer.directory)).snapshot()
    assert snapshot.closed == "failed"
    assert snapshot.get("launch.started").data["record"]["note"] == "x"
    assert snapshot.get("launch.session").data["session_dir"] == "/s"
    assert snapshot.get("launch.finished").data["error"] == "boom"


def test_a_run_reads_back_from_its_launch_log(tmp_path):
    writer = RunWriter.create(tmp_path, record(note="x"))
    writer.event("session", index=0, session_dir="/s", config_sha256="abc")
    run = read_run(writer.directory)
    assert run.record["note"] == "x" and run.session_dirs == ["/s"]
    assert run.state == "running" and run.finished is None

    writer.event("finished", status="ok", last_iteration=[3])
    run = read_run(writer.directory)
    assert run.state == "done" and run.finished["last_iteration"] == [3]
    assert run.finished["at"] and [e["event"] for e in run.events] == ["session", "finished"]


def test_a_finished_run_takes_no_more_events_and_unknown_events_are_refused(tmp_path):
    writer = RunWriter.create(tmp_path, record())
    with pytest.raises(ValueError, match="not a launch event"):
        writer.event("sesion", index=0)
    writer.event("finished", status="ok")
    with pytest.raises(RuntimeError, match="not open"):
        writer.event("session", index=0)


def test_a_run_recorded_before_the_launch_log_is_still_read(tmp_path):
    run_id = new_run_id()
    directory = tmp_path / run_id
    directory.mkdir()
    (directory / "run.json").write_text(json.dumps(record(run_id=run_id, note="old")))
    (directory / "events.jsonl").write_text(
        json.dumps({"event": "session", "at": "t", "index": 0, "session_dir": "/old"}) + "\n"
        + json.dumps({"event": "finished", "at": "t", "status": "ok"}) + "\n")

    (run,) = list_runs(tmp_path)[0]
    assert run.record["note"] == "old" and run.session_dirs == ["/old"] and run.state == "done"


def test_a_folder_with_no_launch_record_is_reported(tmp_path):
    (tmp_path / new_run_id()).mkdir()
    runs, problems = list_runs(tmp_path)
    assert runs == [] and len(problems) == 1


def test_a_corrupt_line_of_a_launch_log_is_a_problem_not_hidden(tmp_path):
    writer = RunWriter.create(tmp_path, record())
    with open(writer.directory / "events.jsonl", "a") as handle:
        handle.write("not json\n")
    assert any("corrupt" in problem for problem in read_run(writer.directory).problems)
